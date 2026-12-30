import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  dayKey,
  machineSpentToday,
  ensureMayRestart,
  stallWindow,
  RESTART_EXIT,
  needsPromotion,
  runOnce,
  secondsUntilReset,
  STOPS,
  type AgentRunner,
  type BacklogPort,
  type PipelineConfig,
  type PipelineDeps,
  type RunOutcome,
  usageLimitText,
  mergeInbox,
  messageFor,
  shouldSend,
} from "@roboto/core";
import { loadConfig, excludeFromGit, STATE_DIR, type Out } from "./commands.js";
import { buildNotifier, realExec, type ExecFn, type Fetch } from "./channels.js";
import { timedFetch } from "./timed-fetch.js";
import { controlLoop } from "./control.js";
import { commitInbox, takeInbox } from "./inbox.js";
import { acquireLock, heartbeatEveryMs, readInstances, realPidAlive, registerInstance, unregisterInstance, type PidAlive } from "./instance.js";
import { PAUSE_FILE } from "./pause.js";
import { ShellChecks } from "./checks.js";
import { DemoAgent } from "./demo-agent.js";
import { GitCli, changedFiles, headSha } from "./git.js";
import { maybeDream, noteMerge, withMemory } from "./dream.js";
import { realRunner } from "./runner.js";
import { loadAgent, bundledAgentsDir, show } from "./step.js";
import { FileStore, sweepTmp, writeFileAtomic } from "./store.js";

export { PAUSE_FILE, pause, resume } from "./pause.js";
import { WAKE_FILE } from "./config-cmd.js";
import { STOP_FILE, clearStop } from "./stop.js";

export interface RunOptions {
  dir: string;
  /** One run, then exit. */
  once: boolean;
  fake: boolean;
  now: () => Date;
  /** Waits `ms`; resolves early if aborted. Replaced in tests. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  runner?: AgentRunner;
  agentsDir?: string;
  signal: AbortSignal;
  /** For secrets named in roboto.toml. Defaults to the process environment. */
  env?: NodeJS.ProcessEnv;
  fetch?: Fetch;
  notifyExec?: ExecFn;
  /** Replaced in tests. */
  pid?: number;
  pidAlive?: PidAlive;
  /** Where `roboto ps` entries live (Roboto's home). Without it the run is not listed. */
  home?: string;
  /**
   * Roboto working on its own repository: called after a merge that changed code Roboto runs, with the files.
   * Returns "restart" when a new version was switched in, so this process should exit and be started again.
   */
  afterCodeMerge?: (files: string[]) => Promise<"restart" | "continue">;
}

/** The longest delay one timer can hold; Node turns anything longer into 1 ms. */
const MAX_TIMER_MS = 2_147_483_647;

export const realSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    if (signal.aborted) return done();
    let t: NodeJS.Timeout;
    const wait = (left: number) => {
      const piece = Math.min(left, MAX_TIMER_MS);
      t = setTimeout(() => (left > piece ? wait(left - piece) : done()), piece);
    };
    wait(ms);
    signal.addEventListener("abort", () => (clearTimeout(t), done()), { once: true });
  });

function describe(o: RunOutcome): string {
  switch (o.kind) {
    case "idle":
      return `idle: ${o.reason}`;
    case "merged":
      return `✓ merged ${o.task} (${o.rounds} round${o.rounds > 1 ? "s" : ""}, $${o.costUsd.toFixed(4)}, ${o.sha})${o.pushed ? ", pushed" : o.pushError ? `, NOT pushed: ${o.pushError}` : ""}`;
    case "stopped":
      return `✗ stopped (${o.code})${o.task ? ` on ${o.task}` : ""}: ${o.message} [$${o.costUsd.toFixed(4)}]`;
  }
}

/** The project's README, whatever its name or case. */
function readReadme(dir: string): string {
  for (const name of ["README.md", "readme.md", "README", "README.txt", "README.rst"]) {
    const f = join(dir, name);
    if (existsSync(f)) return readFileSync(f, "utf8");
  }
  return "";
}

/** The pipeline's settings as roboto.toml gives them: used at the start and on every reload, so the two cannot differ. */
function pipelineConfig(cfg: ReturnType<typeof loadConfig>, dir: string): PipelineConfig {
  return {
    baseBranch: cfg.base_branch,
    maxReviewRounds: cfg.max_review_rounds,
    stallRuns: cfg.stall_runs,
    improve: cfg.improve,
    improveEveryMs: Math.round(cfg.improve_pause_minutes * 60_000),
    improveTotalTasks: cfg.improve_total_tasks,
    maxPlanTasks: cfg.improve ? cfg.improve_tasks : undefined,
    dailyUsd: cfg.budget.daily_usd,
    globalDailyUsd: cfg.budget.global_daily_usd,
    pushAfterMerge: cfg.push_after_merge,
    setup: cfg.checks.setup,
    checks: cfg.checks.commands,
    protectedGlobs: cfg.guard.protected,
    stepTimeoutMs: Math.round(cfg.step_timeout_minutes * 60_000),
    cwd: dir,
  };
}

/** roboto run: develop the repository from its backlog, one task at a time, until stopped. Returns the exit code. */
const IDLE_FLOOR_SECONDS = 5;
const LIMIT_WAIT_SECONDS = 15 * 60; // the usage window is hours long: look again every quarter of an hour

export async function runCommand(opts: RunOptions, out: Out): Promise<number> {
  const dir = resolve(opts.dir);
  let cfg = loadConfig(dir);
  excludeFromGit(dir);
  clearStop(dir); // a stop asked for before this start is not for this run
  rmWake(dir);
  // A crash inside writeFileAtomic leaves a `*.<pid>.<n>.tmp` file; only old ones go, so a live writer is safe.
  for (const d of [dir, join(dir, STATE_DIR), join(dir, STATE_DIR, "decisions"), join(dir, STATE_DIR, "notes")]) sweepTmp(d, opts.now().getTime());
  const store = new FileStore(dir);
  const startedAt = opts.now().toISOString();
  /**
   * Runs before this moment do not count towards a stall. It is the start, and moves forward each time Roboto has waited out a stall
   * or a person has sent something (a task, a wake-up): without that a stall could never end inside a running Roboto, because a
   * stalled Roboto makes no new runs to push the old failures out of the window.
   */
  let stallFrom = startedAt;
  const agentDirs = [opts.agentsDir ?? join(dir, STATE_DIR, "agents"), bundledAgentsDir()];
  const loadSpecs = () => ({ dispatcher: loadAgent("dispatcher", agentDirs, cfg.roles), executor: loadAgent("executor", agentDirs, cfg.roles), observer: loadAgent("observer", agentDirs, cfg.roles), planner: loadAgent("planner", agentDirs, cfg.roles) });
  const specs = loadSpecs();
  const baseRunner = opts.runner ?? (opts.fake ? new DemoAgent() : await realRunner(cfg));
  const runner = withMemory(baseRunner, dir);
  const sleep = opts.sleep ?? realSleep;
  const env = opts.env ?? process.env;
  const doFetch = opts.fetch ?? timedFetch();
  const notifyError = (e: unknown) => out.line(`  … could not reach a notification channel: ${e instanceof Error ? e.message : String(e)}`);
  const notifier = buildNotifier(cfg.notify, { env, fetch: doFetch, exec: opts.notifyExec ?? realExec, onError: notifyError });
  let currentTask = "";
  let stuck = 0; // stops in a row that Roboto could only wait out
  let lastIdle = ""; // the last idle reason that was said, so the same one is not repeated
  const project = dir.split("/").filter(Boolean).at(-1) ?? "roboto";

  const backlogFile = join(dir, cfg.backlog);
  const backlog: BacklogPort = {
    path: cfg.backlog,
    read: () => (existsSync(backlogFile) ? readFileSync(backlogFile, "utf8") : ""),
    write: (t) => writeFileAtomic(backlogFile, t),
  };
  const config = pipelineConfig(cfg, dir);
  const git = new GitCli(dir, join(dir, STATE_DIR, "worktrees"));
  const othersSpentToday = (): number => {
    if (!opts.home) return 0;
    try {
      return machineSpentToday(readInstances(opts.home), opts.now(), resolve(dir));
    } catch {
      return 0;
    }
  };
  const deps: PipelineDeps = {
    config,
    specs,
    repoContext: () => ({ ...git.context(), readme: readReadme(dir) }),
    plans: { last: () => store.lastPlan(), save: (p) => store.saveLastPlan(p), lastError: () => store.lastPlanError(), saveError: (m) => store.saveLastPlanError(m), saveRefused: (t) => store.saveRefusedPlan(t) },
    signals: () =>
      store
        .recentRuns(40)
        .filter((r) => r.kind === "stopped" && r.code)
        .slice(0, 10)
        .map((r) => `${r.taskKey || "a run"} stopped with ${r.code} at ${r.at}`),
    runner,
    git,
    checks: new ShellChecks(undefined, undefined, opts.signal),
    backlog,
    spentToday: () => store.spentOn(dayKey(opts.now())),
    othersSpentToday,
    recentRuns: () => stallWindow(store.recentRuns(200), stallFrom, cfg.stall_runs),
    record: ({ role, stepId, result, provider, model }) =>
      store.appendLedger({ at: opts.now().toISOString(), stepId, role, ...(provider ? { provider } : {}), ...(model ? { model } : {}), outcome: result.outcome, costUsd: result.costUsd, ...(result.estimated ? { estimated: true } : {}), ...(result.usage ? { usage: result.usage } : {}) }),
    emit: (e) => {
      store.appendEvent(e);
      show(e, out);
    },
    now: opts.now,
    newId: () => randomUUID(),
    log: (line) => {
      const m = /^task (\S+):/.exec(line);
      if (m) {
        currentTask = m[1]!;
        listed(); // show the new task at once, not at the next heartbeat
      }
      note(`  … ${line}`, "info", line);
    },
    signal: opts.signal,
  };

  /** Says it to the terminal, and records it for `roboto watch`. */
  const note = (line: string, kind: "info" | "result" | "wait", text = line.trim(), until?: Date) => {
    out.line(line);
    store.appendActivity({ type: "activity", at: opts.now().toISOString(), kind, text, ...(until ? { until: until.toISOString() } : {}) });
  };
  /** Reads roboto.toml again. A broken edit is reported and the settings in use stay. */
  const configFile = join(dir, "roboto.toml");
  const stamp = () => (existsSync(configFile) ? `${statSync(configFile).mtimeMs}:${statSync(configFile).size}` : "");
  let seen = stamp();
  const reload = () => {
    seen = stamp();
    rmWake(dir);
    try {
      const next = loadConfig(dir);
      const before = `${cfg.step_delay_seconds}s rest, ${Number.isFinite(cfg.budget.daily_usd) ? "$" + cfg.budget.daily_usd + "/day" : "no spending limit"}`;
      cfg = next;
      Object.assign(config, pipelineConfig(cfg, dir)); // in place: `deps` holds this object
      Object.assign(specs, loadSpecs());
      note(`  … settings reloaded (${before} → ${cfg.step_delay_seconds}s rest, ${Number.isFinite(cfg.budget.daily_usd) ? "$" + cfg.budget.daily_usd + "/day" : "no spending limit"})`, "info", "settings reloaded from roboto.toml");
    } catch (e) {
      note(`  … roboto.toml changed but is not valid, so the old settings stay: ${e instanceof Error ? e.message : String(e)}`, "info", "roboto.toml is not valid: keeping the old settings");
    }
  };
  /** The pid that took this workspace's lock from us. Once set it stays: this instance is on its way out. */
  let lostTo: number | null = null;
  /** What should end a rest now: a lost lock, or something a person did (a settings change, `roboto config set`, a stop, a pause or a resume). */
  const nudged = (pausedThen: boolean) =>
    lostTo !== null || stamp() !== seen || existsSync(join(dir, STATE_DIR, WAKE_FILE)) || existsSync(join(dir, STATE_DIR, STOP_FILE)) || existsSync(join(dir, STATE_DIR, PAUSE_FILE)) !== pausedThen;
  /** Rests, and says until when, so a watcher can show it asleep with a countdown. A change from a person ends the rest at once. */
  const nap = async (seconds: number, why: string, quiet = false) => {
    if (seconds <= 0) return; // no rest at all: nothing to show, nothing to wait for
    if (!quiet) store.appendActivity({ type: "activity", at: opts.now().toISOString(), kind: "wait", text: why, until: new Date(opts.now().getTime() + seconds * 1000).toISOString() });
    const wake = new AbortController();
    const pausedThen = existsSync(join(dir, STATE_DIR, PAUSE_FILE));
    const timer = setInterval(() => nudged(pausedThen) && wake.abort(), 500);
    try {
      await sleep(seconds * 1000, AbortSignal.any([opts.signal, wake.signal]));
    } finally {
      clearInterval(timer);
    }
    if ((!opts.signal.aborted && stamp() !== seen) || existsSync(join(dir, STATE_DIR, WAKE_FILE))) reload();
  };
  out.line(`roboto run ${dir}${opts.fake ? " (demo agent: nothing is sent to Anthropic)" : ""}`);
  out.line(`  one step about every ${cfg.step_delay_seconds}s, daily budget ${Number.isFinite(cfg.budget.daily_usd) ? "$" + cfg.budget.daily_usd.toFixed(2) : "off"}, ${cfg.push_after_merge ? "pushes after every merge" : "no push"}. Ctrl-C stops after the current step; \`roboto stop\` from another terminal does too.`);

  /** What a person sent (`roboto ask`, Discord) becomes backlog tasks, committed so the tree stays clean. */
  const applyInbox = async () => {
    const text = takeInbox(dir);
    if (!text.trim()) return commitInbox(dir);
    const merged = mergeInbox(backlog.read(), text);
    for (const key of merged.unknown) out.line(`  inbox: no task ${key} to reopen`);
    if (!merged.added.length && !merged.reopened.length) return commitInbox(dir);
    backlog.write(merged.text);
    commitInbox(dir); // only now are the lines safe in the backlog file
    stallFrom = opts.now().toISOString(); // new work from a person is a fresh chance
    const what = [merged.added.length ? `add ${merged.added.join(", ")} from the inbox` : "", merged.reopened.length ? `reopen ${merged.reopened.join(", ")}` : ""].filter(Boolean).join(" and ");
    await git.commitFiles([cfg.backlog], `chore(backlog): ${what}`);
    out.line(`  inbox: ${what}`);
  };

  // One instance per workspace: a second start says who is running instead of competing for the same repository.
  const lock = acquireLock(dir, opts.now(), opts.pid ?? process.pid, opts.pidAlive ?? realPidAlive);
  const pid = opts.pid ?? process.pid;
  const startedIso = opts.now().toISOString();
  /** Best-effort: being listed by `roboto ps` must never stop a run. */
  const listed = () => {
    if (!opts.home || lostTo !== null) return; // the entry for this path is the new holder's now
    try {
      registerInstance(opts.home, { path: dir, pid, started: startedIso, heartbeat: opts.now().toISOString(), task: currentTask, spentUsd: store.spentOn(dayKey(opts.now())) });
    } catch {
      /* ignore */
    }
  };
  const unlisted = () => {
    if (!opts.home) return;
    try {
      unregisterInstance(opts.home, dir, pid);
    } catch {
      /* ignore */
    }
  };
  listed();
  /** Set by a failed lock write, cleared by a good one, so a lasting fault is reported once. */
  let beatFailed = false;
  /** Refreshes the lock, and says once when another Roboto has taken it. True when it is lost. A failed write is not a loss: the next beat tries again. */
  const heartbeat = (): boolean => {
    if (lostTo !== null) return true;
    try {
      lostTo = lock.beat(opts.now());
      beatFailed = false;
    } catch (e) {
      if (beatFailed) return false;
      beatFailed = true;
      const text = `could not refresh the workspace lock, will keep trying: ${e instanceof Error ? e.message : String(e)}`;
      try {
        note(`  … ${text}`, "info", text); // prints first, then logs
      } catch {
        /* what stopped the lock write (a full disk) can stop the activity log too */
      }
      return false;
    }
    if (lostTo === null) return false;
    const text = `this workspace is now held by pid ${lostTo}: this instance is stopping`;
    note(`  … ${text}`, "result", text);
    return true;
  };
  const beat = setInterval(() => {
    heartbeat();
    listed();
  }, heartbeatEveryMs);
  beat.unref();
  process.once("SIGINT", unlisted);
  process.once("SIGTERM", unlisted);

  // Listening for commands is opt-in twice: a bot and a channel, and a list of people allowed to speak.
  const listen = new AbortController();
  const stopListening = () => listen.abort();
  opts.signal.addEventListener("abort", stopListening, { once: true });
  const dc = cfg.notify.discord;
  const token = dc?.bot_token_env ? env[dc.bot_token_env] : undefined;
  if (dc && token && dc.channel_id && !opts.once) {
    if (dc.allowed_user_ids.length === 0) out.line("  discord: inbound commands are off (set notify.discord.allowed_user_ids to turn them on).");
    else {
      out.line(`  discord: listening in channel ${dc.channel_id} for ${dc.allowed_user_ids.length} allowed user(s).`);
      void controlLoop({ dir, now: opts.now, fetch: doFetch, token, channelId: dc.channel_id, allowed: new Set(dc.allowed_user_ids), onError: notifyError, log: (l) => note(`  … ${l}`, "info", l) }, dc.poll_seconds, listen.signal, sleep);
    }
  }
  try {
    return await loop();
  } finally {
    clearInterval(beat);
    process.removeListener("SIGINT", unlisted);
    process.removeListener("SIGTERM", unlisted);
    unlisted();
    lock.release();
    listen.abort();
    opts.signal.removeEventListener("abort", stopListening);
  }

  async function loop(): Promise<number> {
    const restarts: Date[] = [];
    for (;;) {
      if (opts.signal.aborted) {
        out.line("stopped.");
        return 0;
      }
      if (heartbeat()) return 0; // before anything touches the repository, the stop file or the inbox
      if (clearStop(dir)) {
        out.line("stopped by `roboto stop`.");
        note("  … stopped by `roboto stop`", "result", "stopped by `roboto stop`");
        return 0;
      }
      if (stamp() !== seen) reload();
      await applyInbox();
      // Decision answers, hand edits and Jira imports change the backlog without committing; commit them here so the tree is clean for the next task.
      if (await git.commitIfDirty([cfg.backlog], "chore(backlog): changes made outside a run", cfg.base_branch)) out.line("  backlog: committed changes made outside a run");
      if (existsSync(join(dir, STATE_DIR, PAUSE_FILE))) {
        out.line("paused (roboto resume to continue).");
        if (opts.once) return 0;
        await nap(Math.max(cfg.tick_seconds, IDLE_FLOOR_SECONDS), "paused: waiting for `roboto resume`");
        continue;
      }

      const headBefore = headSha(dir);
      const ran = await runOnce(deps);
      const lost = heartbeat(); // before `listed()`; the finished task is still reported below
      // A used-up usage window is not a failure of the task: wait for it quietly (and it never counts toward a stall).
      const limit = ran.kind === "stopped" && ran.code === "sdk_error" ? usageLimitText(ran.message.slice(STOPS.sdk_error.message.length)) : null; // the notice follows the stop's own sentence
      const outcome: RunOutcome = limit ? { kind: "idle", reason: `usage limit reached (${limit}). Waiting.` } : ran;
      currentTask = ""; // the task is over (merged, stopped or idle): `roboto ps` must not keep showing it
      listed();
      // Idle again for the same reason is not news: say it once, not every few seconds.
      const idleAgain = outcome.kind === "idle" && describe(outcome) === lastIdle;
      lastIdle = outcome.kind === "idle" ? describe(outcome) : "";
      if (!idleAgain) note(describe(outcome), "result");
      const message = idleAgain ? null : messageFor(outcome, project);
      if (notifier && message && shouldSend(cfg.notify.events, message)) await notifier.send(message);
      if (!idleAgain) store.appendRun({
        at: opts.now().toISOString(),
        taskKey: outcome.kind === "merged" ? outcome.task : outcome.kind === "stopped" ? (outcome.task ?? "") : "",
        merged: outcome.kind === "merged",
        kind: outcome.kind,
        code: outcome.kind === "stopped" ? outcome.code : undefined,
      });
      if (lost) return 0; // no dream, promotion or rest: the repository is the new holder's
      if (outcome.kind === "merged") {
        noteMerge(dir);
        try {
          const d = await maybeDream({ dir, cfg, runner: baseRunner, now: opts.now, agentsDir: opts.agentsDir, signal: opts.signal, log: (l) => note(l, "info"), othersSpentToday });
          if (d.kind === "dreamed") note(`  … dreamed: memory is ${d.bytes} bytes`, "info", "memory updated");
          else if (d.kind === "rejected") note(`  … the dream was not used: ${d.reason}`, "info", "the dream was not used");
        } catch (e) {
          note(`  … dream failed: ${e instanceof Error ? e.message : String(e)}`, "info", "the dream failed");
        }
        const files = opts.afterCodeMerge && headBefore ? changedFiles(dir, headBefore) : [];
        if (opts.afterCodeMerge && cfg.self.auto_promote && needsPromotion(files)) {
          try {
            if ((await opts.afterCodeMerge(files)) === "restart") {
              note("  … a new version of Roboto is in place: restarting", "result", "restarting on a new version");
              return RESTART_EXIT;
            }
          } catch (e) {
            note(`  … could not switch to the new version: ${e instanceof Error ? e.message : String(e)}`, "info", "switching versions failed: staying on the old one");
          }
        }
      }
      if (opts.once) return outcome.kind === "stopped" ? 1 : 0;

      if (outcome.kind === "merged") await nap(cfg.step_delay_seconds, "resting before the next task");
      else if (limit) await nap(LIMIT_WAIT_SECONDS, "usage limit reached: waiting for the window to reset");
      else if (outcome.kind === "idle") {
        // tick_seconds = 0 means "keep looking", not "spin": a short silent pause so the dispatcher is not asked in a tight loop
        if (cfg.tick_seconds === 0) await nap(IDLE_FLOOR_SECONDS, "", true);
        else await nap(cfg.tick_seconds, "nothing to do: checking again soon");
      }
      else if (outcome.code === "budget_day") {
        const wait = secondsUntilReset(opts.now()) + 60;
        out.line(`  waiting ${Math.round(wait / 60)} min for the budget to reset at 00:00 UTC.`);
        await nap(wait, "daily budget spent: waiting for 00:00 UTC");
      } else if ((outcome.code === "human" || outcome.code === "guard" || outcome.code === "review_block") && outcome.task) {
        // The task is marked [!] in the backlog; the next run picks another one.
        await nap(cfg.step_delay_seconds, "a task needs a person: moving on after a rest");
      } else if (STOPS[outcome.code].autoRestart && ensureMayRestart(outcome.code, restarts, opts.now())) {
        restarts.push(opts.now());
        out.line(`  ${outcome.code} is recoverable: trying again after the usual wait (restart ${restarts.length}).`);
        await nap(cfg.step_delay_seconds, `${outcome.code} is recoverable: trying again after a rest`);
      } else if (outcome.code === "paused") {
        // The owner asked for it: nothing to recover from. An abort (`stop --now`) exits 0, or the supervisor would start Roboto again.
        return opts.signal.aborted ? 0 : 1;
      } else {
        // Anything else is waited out and tried again, never the end of the loop: the cause (a person's unfinished work, a
        // stalled streak, too many restarts) often clears by itself, and a person can fix it while Roboto waits.
        const wait = Math.min(1800, 300 * 2 ** Math.min(stuck, 4));
        stuck++;
        out.line(`  ${outcome.code}: not giving up. Looking again in ${Math.round(wait / 60)} min. Roboto keeps running; \`roboto stop\` ends it.`);
        await nap(wait, `${outcome.code}: waiting, then trying again`);
        if (outcome.code === "stall") stallFrom = opts.now().toISOString(); // the wait is over: the next runs get a fresh count
      }
      if (outcome.kind !== "stopped") stuck = 0;
    }
  }
}

const rmWake = (dir: string) => {
  try {
    unlinkSync(join(dir, STATE_DIR, WAKE_FILE));
  } catch {
    /* nothing to remove */
  }
};
