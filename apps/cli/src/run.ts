import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  dayKey,
  ensureMayRestart,
  runOnce,
  secondsUntilReset,
  STOPS,
  type AgentRunner,
  type BacklogPort,
  type PipelineConfig,
  type PipelineDeps,
  type RunOutcome,
} from "@roboto/core";
import { loadConfig, excludeFromGit, STATE_DIR, type Out } from "./commands.js";
import { ShellChecks } from "./checks.js";
import { DemoAgent } from "./demo-agent.js";
import { GitCli } from "./git.js";
import { realRunner } from "./runner.js";
import { loadAgent, bundledAgentsDir, show } from "./step.js";
import { FileStore } from "./store.js";

export const PAUSE_FILE = "PAUSE";

export function pause(dir: string, out: Out): void {
  const root = resolve(dir);
  mkdirSync(join(root, STATE_DIR), { recursive: true });
  writeFileSync(join(root, STATE_DIR, PAUSE_FILE), `paused ${new Date().toISOString()}\n`);
  out.line("paused: a running `roboto run` stops starting new runs after the current one. `roboto resume` lifts it.");
}

export function resume(dir: string, out: Out): void {
  const file = join(resolve(dir), STATE_DIR, PAUSE_FILE);
  if (existsSync(file)) {
    unlinkSync(file);
    out.line("resumed.");
  } else out.line("it was not paused.");
}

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
}

export const realSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    if (signal.aborted) return done();
    const t = setTimeout(done, ms);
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

/** roboto run: develop the repository from its backlog, one task at a time, until stopped. Returns the exit code. */
export async function runCommand(opts: RunOptions, out: Out): Promise<number> {
  const dir = resolve(opts.dir);
  const cfg = loadConfig(dir);
  excludeFromGit(dir);
  const store = new FileStore(dir);
  const agentDirs = [opts.agentsDir ?? join(dir, STATE_DIR, "agents"), bundledAgentsDir()];
  const specs = { dispatcher: loadAgent("dispatcher", agentDirs, cfg.roles), executor: loadAgent("executor", agentDirs, cfg.roles), observer: loadAgent("observer", agentDirs, cfg.roles) };
  const runner = opts.runner ?? (opts.fake ? new DemoAgent() : await realRunner(cfg));
  const sleep = opts.sleep ?? realSleep;

  const backlogFile = join(dir, cfg.backlog);
  const backlog: BacklogPort = {
    path: cfg.backlog,
    read: () => (existsSync(backlogFile) ? readFileSync(backlogFile, "utf8") : ""),
    write: (t) => writeFileSync(backlogFile, t),
  };
  const config: PipelineConfig = {
    baseBranch: cfg.base_branch,
    maxReviewRounds: cfg.max_review_rounds,
    stallRuns: cfg.stall_runs,
    dailyUsd: cfg.budget.daily_usd,
    pushAfterMerge: cfg.push_after_merge,
    setup: cfg.checks.setup,
    checks: cfg.checks.commands,
    protectedGlobs: cfg.guard.protected,
  };
  const deps: PipelineDeps = {
    config,
    specs,
    runner,
    git: new GitCli(dir, join(dir, STATE_DIR, "worktrees")),
    checks: new ShellChecks(),
    backlog,
    spentToday: () => store.spentOn(dayKey(opts.now())),
    recentRuns: () => store.recentRuns(cfg.stall_runs).map((r) => ({ taskKey: r.taskKey, merged: r.merged })),
    record: ({ role, stepId, result, provider, model }) =>
      store.appendLedger({ at: opts.now().toISOString(), stepId, role, ...(provider ? { provider } : {}), ...(model ? { model } : {}), outcome: result.outcome, costUsd: result.costUsd, ...(result.estimated ? { estimated: true } : {}) }),
    emit: (e) => {
      store.appendEvent(e);
      show(e, out);
    },
    now: opts.now,
    newId: () => randomUUID(),
    log: (line) => out.line(`  … ${line}`),
    signal: opts.signal,
  };

  out.line(`roboto run ${dir}${opts.fake ? " (demo agent: nothing is sent to Anthropic)" : ""}`);
  out.line(`  one step about every ${cfg.step_delay_seconds}s, daily budget $${cfg.budget.daily_usd.toFixed(2)}, ${cfg.push_after_merge ? "pushes after every merge" : "no push"}. Ctrl-C stops after the current step.`);

  const restarts: Date[] = [];
  for (;;) {
    if (opts.signal.aborted) {
      out.line("stopped.");
      return 0;
    }
    if (existsSync(join(dir, STATE_DIR, PAUSE_FILE))) {
      out.line("paused (roboto resume to continue).");
      if (opts.once) return 0;
      await sleep(cfg.tick_seconds * 1000, opts.signal);
      continue;
    }

    const outcome = await runOnce(deps);
    out.line(describe(outcome));
    store.appendRun({
      at: opts.now().toISOString(),
      taskKey: outcome.kind === "merged" ? outcome.task : outcome.kind === "stopped" ? (outcome.task ?? "") : "",
      merged: outcome.kind === "merged",
      kind: outcome.kind,
      code: outcome.kind === "stopped" ? outcome.code : undefined,
    });
    if (opts.once) return outcome.kind === "stopped" ? 1 : 0;

    if (outcome.kind === "merged") await sleep(cfg.step_delay_seconds * 1000, opts.signal);
    else if (outcome.kind === "idle") await sleep(cfg.tick_seconds * 1000, opts.signal);
    else if (outcome.code === "budget_day") {
      const wait = secondsUntilReset(opts.now()) + 60;
      out.line(`  waiting ${Math.round(wait / 60)} min for the budget to reset at 00:00 UTC.`);
      await sleep(wait * 1000, opts.signal);
    } else if (outcome.code === "human" && outcome.task) {
      // The task is marked [!] in the backlog; the next run picks another one.
      await sleep(cfg.step_delay_seconds * 1000, opts.signal);
    } else if (STOPS[outcome.code].autoRestart && ensureMayRestart(outcome.code, restarts, opts.now())) {
      restarts.push(opts.now());
      out.line(`  ${outcome.code} is recoverable: trying again after the usual wait (restart ${restarts.length}).`);
      await sleep(cfg.step_delay_seconds * 1000, opts.signal);
    } else {
      out.line("  Roboto stops here. Fix the cause, then run `roboto run` again.");
      return 1;
    }
  }
}
