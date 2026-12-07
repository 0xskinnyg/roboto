import { execFileSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Command, CommanderError } from "commander";
import { UserError, down, init, ps, requireConfigFile, up } from "./commands.js";
import { status } from "./status.js";
import { LEAVE, watchCommand } from "./watch.js";
import { shouldSupervise, type AgentRunner } from "@roboto/core";
import { doctor, realExec, type Exec } from "./doctor.js";
import { repoCreate } from "./repo.js";
import { pause, realSleep, resume, runCommand } from "./run.js";
import { appendInbox } from "./inbox.js";
import { decideCommand } from "./decisions.js";
import { serve } from "./mcp-serve.js";
import { resetModel, setModel, showModels } from "./models.js";
import type { ExecFn, Fetch } from "./channels.js";
import { stepCommand } from "./step.js";
import { logsCommand } from "./logs.js";
import { report } from "./report.js";
import { setConfig, showConfig } from "./config-cmd.js";
import { bundledAgentsDir } from "./step.js";
import { defaultSelf, ensureDev, isSelfDir, readSelf, realSh, robotoHome, writeSelf, type Sh } from "./self.js";
import { commandLink, entryOf, promote, rollback } from "./promote.js";
import { supervise } from "./supervise.js";
import { aheadOfOrigin, git as runGit } from "./git.js";
import { readMemory } from "./dream.js";
import { discordRemove, discordSetup, discordStatus, type Prompter } from "./discord-setup.js";
import { terminalPrompter } from "./prompt.js";
import { withSecrets } from "./secrets.js";
import { jiraRemove, jiraSetup, jiraStatus, jiraSync, startBacklogWorker } from "./jira.js";
import { stopCommand } from "./stop.js";
import { RUN_LOG, detachRun, waitForInstance } from "./detach.js";
import { instanceView, realPidAlive } from "./instance.js";
import { color, crowd, wantsColor, wordmark } from "./spiders.js";
import { spiderPicture } from "./watch-view.js";
import { runPromptScreen, type PromptStdin } from "./prompt-loop.js";

const readTail = (file: string, chars: number): string => (existsSync(file) ? readFileSync(file, "utf8").slice(-chars).trim() : "");
import { timedFetch } from "./timed-fetch.js";

export const VERSION = "0.0.1";

export interface Env {
  stdout: { write(s: string): unknown; isTTY?: boolean };
  stderr: { write(s: string): unknown };
  env: NodeJS.ProcessEnv;
  now: () => Date;
  /** Runs programs; defaults to the real machine. Tests pass a fake. */
  exec?: Exec;
  nodeVersion?: string;
  home?: string;
  /** Replaces the SDK runner (tests). */
  runner?: AgentRunner;
  agentsDir?: string;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Discord and other HTTP; defaults to the real network. Tests pass a fake. */
  fetch?: Fetch;
  notifyExec?: ExecFn;
  /** Whether a process id is alive; defaults to the real machine. */
  pidAlive?: (pid: number) => boolean;
  /** Starts `roboto run` in the background; defaults to a real detached process. Tests pass a fake. */
  detach?: (args: { dir: string; fake: boolean; entry?: string; supervise?: boolean }) => void;
  /** Sends a signal to a process; defaults to the real one. Tests pass a fake. */
  kill?: (pid: number, sig: NodeJS.Signals) => void;
  /** Questions to a person; defaults to the terminal. Tests pass a script. */
  prompt?: Prompter;
  /** A random number in [0,1); defaults to crypto. */
  random?: () => number;
  /** Runs build and git commands for self-update; defaults to the real machine. Tests pass a fake. */
  sh?: Sh;
  /** The folder commands start from; defaults to the process's. Tests set it. */
  cwd?: () => string;
  /** The terminal input; defaults to the process's. Tests pass a fake. */
  stdin?: PromptStdin & { isTTY?: boolean };
  /** The terminal height, for `watch`. */
  rows?: () => number;
  /** The terminal width, for `watch`. */
  columns?: () => number;
}

/** Runs the CLI; returns the exit code. Everything it touches comes in through `io`, so tests can drive it. */
/** The git email, as a default for the Jira question. Never an AI tool's address. */
function gitEmail(): string | undefined {
  try {
    const e = execFileSync("git", ["config", "user.email"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return e && !/noreply|anthropic/i.test(e) ? e : undefined;
  } catch {
    return undefined;
  }
}

export async function run(argv: readonly string[], io: Env): Promise<number> {
  const c = color(wantsColor(io.env, Boolean(io.stdout.isTTY)));
  const out = { line: (s = "") => void io.stdout.write(s + "\n") };
  const program = new Command();

  /**
   * Roboto running on its own clone is easy to lose: the checkout a person works in is a different folder. When a command
   * that takes a folder gets none, this folder has no Roboto running, and Roboto's own clone does, it uses the clone.
   */
  const sameRepo = (a: string, b: string) => {
    const norm = (u: string) => u.trim().replace(/\.git$/, "").replace(/\/+$/, "").replace(/^git@github\.com:/, "https://github.com/").toLowerCase();
    return a.trim() !== "" && norm(a) === norm(b);
  };
  const NEEDS_DIR = new Set(["status", "logs", "watch", "stop", "pause", "resume", "report", "ask", "config", "jira", "discord"]);
  const redirectToSelf = (action: Command) => {
    const top = action.parent === program ? action : action.parent?.parent === program ? action.parent : null;
    if (!top || !NEEDS_DIR.has(top.name())) return;
    const asOption = top.options.some((o) => o.long === "--dir");
    if (asOption ? top.getOptionValueSource("dir") !== "default" : action.args.length !== 0) return;
    const self = readSelf(robotoHome(io.env));
    if (!self) return;
    const here = resolve(io.cwd?.() ?? ".");
    const alive = io.pidAlive ?? realPidAlive;
    if (here === self.dev || instanceView(here, io.now(), alive).running) return;
    // A checkout of Roboto's own repository (your workspace copy) is not where Roboto works: its clone is. Commands there go to the
    // clone, so setup, status and logs never depend on which of the two folders you happen to be in. Any other Roboto project
    // (its own roboto.toml, another repository) always acts on itself.
    const hereOrigin = runGit(["remote", "get-url", "origin"], here).stdout;
    const same = sameRepo(hereOrigin, self.origin);
    if (existsSync(join(here, "roboto.toml")) && !same) return;
    if (hereOrigin.trim() && !same) return; // a checkout of another repository
    const running = instanceView(self.dev, io.now(), alive).running;
    if (!running && !same) return;
    out.line(same
      ? `(This is a checkout of Roboto's own repository. Roboto works in its clone, ${self.dev}${running ? ", which is running" : ""}. Using that. Give a folder to use another.)`
      : `(Roboto's own clone is ${self.dev}${running ? ", and it is running" : ""}. Showing that. Give a folder to look somewhere else.)`);
    if (asOption) top.setOptionValue("dir", self.dev);
    else action.processedArgs[0] = self.dev;
  };

  let spiders = true;
  const show = (s: string) => out.line(spiders ? s : s.replace(/[^\S\n]*$/gm, ""));

  /** The picture is as wide and tall as the terminal lets it be. */
  const sceneCols = () => Math.min(Math.max(30, (io.columns?.() ?? 80) - 1), 140);
  const sceneRows = (reserved: number) => Math.max(8, Math.min(30, (io.rows?.() || 40) - reserved));

  program
    .name("roboto")
    .description("Multi-agent orchestrator that develops software in small, reviewed steps.")
    .version(VERSION, "-v, --version")
    .option("--no-spiders", "plain output, no ascii art")
    .configureOutput({ writeOut: (s) => void io.stdout.write(s), writeErr: (s) => void io.stderr.write(s) })
    .exitOverride()
    .hook("preAction", (cmd, action) => {
      spiders = cmd.optsWithGlobals().spiders !== false;
      redirectToSelf(action);
    });

  program
    .command("init")
    .description("Set up Roboto in a git repository (writes roboto.toml)")
    .argument("[dir]", "the repository", ".")
    .action((dir: string) => init(dir, out));

  program
    .command("up")
    .description("Start several projects at once, each as its own background instance")
    .argument("<dirs...>", "the project folders")
    .action((dirs: string[]) => {
      const home = robotoHome(io.env);
      const detach = io.detach ?? detachRun;
      const ok = up(dirs, { home, alive: io.pidAlive ?? realPidAlive, detach: (dir) => {
        requireConfigFile(dir);
        const runner = isSelfDir(home, dir) ? readSelf(home)?.runner : undefined;
        detach({ dir, fake: false, ...(runner ? { entry: entryOf(runner), supervise: true } : {}) });
      } }, out);
      if (!ok) process.exitCode = 1;
    });

  program
    .command("down")
    .description("Stop the running instance of a project, or every instance with --all")
    .argument("[dir]", "the project folder", ".")
    .option("--all", "stop every instance on this machine")
    .action((dir: string, o: { all?: boolean }) => {
      const ok = down(dir, Boolean(o.all), { home: robotoHome(io.env), alive: io.pidAlive ?? realPidAlive, kill: io.kill ?? process.kill }, out);
      if (!ok) process.exitCode = 1;
    });

  program
    .command("ps")
    .description("List the Roboto instances running on this machine")
    .action(() => ps(robotoHome(io.env), io.pidAlive ?? realPidAlive, out));

  program
    .command("status")
    .description("Show a repository's Roboto config, budget and runs")
    .argument("[dir]", "the repository", ".")
    .action((dir: string) => status(dir, io.now(), out, { paint: c, alive: io.pidAlive }));

  program
    .command("step")
    .description("Run one agent on a repository once, and record its events and cost")
    .argument("[dir]", "the repository", ".")
    .requiredOption("-p, --prompt <text>", "what to ask the agent")
    .option("-a, --agent <name>", "which agent: dispatcher, executor or observer", "dispatcher")
    .option("--fake", "use a scripted fake agent that costs nothing")
    .action(async (dir: string, o: { prompt: string; agent: string; fake?: boolean }) => {
      const abort = new AbortController();
      const onSig = () => abort.abort();
      process.once("SIGINT", onSig);
      try {
        const code = await stepCommand(
          { dir, agent: o.agent, prompt: o.prompt, fake: Boolean(o.fake), runner: io.runner, agentsDir: io.agentsDir, now: io.now, signal: abort.signal },
          out,
        );
        if (code) process.exitCode = code;
      } finally {
        process.removeListener("SIGINT", onSig);
      }
    });

  program
    .command("logs")
    .description("Print the last events Roboto recorded, in the format `roboto step` prints")
    .argument("[dir]", "the repository", ".")
    .option("-n, --count <count>", "how many events", "30")
    .option("-f, --follow", "keep printing new events until Ctrl-C")
    .action(async (dir: string, o: { count: string; follow?: boolean }) => {
      const count = Number(o.count);
      if (!Number.isInteger(count) || count < 0) throw new UserError(`-n must be a whole number, not "${o.count}"`);
      const abort = new AbortController();
      const onSig = () => abort.abort();
      process.once("SIGINT", onSig);
      process.once("SIGTERM", onSig);
      try {
        await logsCommand({ dir, count, follow: o.follow, signal: abort.signal, sleep: io.sleep }, out);
      } finally {
        process.removeListener("SIGINT", onSig);
        process.removeListener("SIGTERM", onSig);
      }
    });

  program
    .command("report")
    .description("Print what Roboto did on a day: merges, stops, steps and cost by role, and the budget")
    .argument("[dir]", "the repository", ".")
    .option("--day <YYYY-MM-DD>", "the day, UTC (default: today)")
    .action((dir: string, o: { day?: string }) => report(dir, io.now(), o.day, out));

  const registerRun = (name: "run" | "start") =>
  program
    .command(name)
    .description(name === "start"
      ? "Start Roboto. With no folder it works on Roboto itself: it updates its own code and memory and keeps running. With a folder it develops that repository"
      : "Run Roboto on a repository: it develops it from its backlog, one reviewed task at a time. In a terminal it runs in the background and this window only watches, so Ctrl-C never stops it")
    .argument("[dir]", "the repository (a dedicated clone, on the base branch, with a clean tree)", name === "run" ? "." : undefined)
    .option("--once", "do one run and exit")
    .option("--fake", "use the demo agent: it edits and commits for real, but nothing is sent to Anthropic")
    .option("--foreground", "stay in this terminal and print a log (for servers, systemd and containers); Ctrl-C then stops it after the current step")
    .option("--watch", "show the live view in the same terminal for a single run (--once); otherwise the default")
    .action(async (dirArg: string | undefined, o: { once?: boolean; fake?: boolean; watch?: boolean; foreground?: boolean }) => {
      let dir = dirArg ?? ".";
      const home = robotoHome(io.env);
      const sh = io.sh ?? realSh;
      const alive0 = io.pidAlive ?? realPidAlive;
      let selfRunner: string | null = null;
      // Inside a folder that is another Roboto project, "start" with no folder means that project, not Roboto itself.
      const cwd = resolve(io.cwd?.() ?? ".");
      const known = readSelf(home);
      const cwdOrigin = runGit(["remote", "get-url", "origin"], cwd).stdout.trim();
      const selfOrigin = known?.origin ?? runGit(["remote", "get-url", "origin"], resolve(bundledAgentsDir(), "..")).stdout;
      const inOtherProject = name === "start" && dirArg === undefined && existsSync(join(cwd, "roboto.toml")) && cwd !== known?.dev && (cwdOrigin ? !sameRepo(cwdOrigin, selfOrigin) : true);
      if (inOtherProject) dir = cwd;
      if (dirArg === undefined && name === "start" && !inOtherProject) {
        // Roboto on Roboto: its own clone, its own runner, kept up to date and running.
        const found = readSelf(home);
        const origin = runGit(["remote", "get-url", "origin"], resolve(bundledAgentsDir(), "..")).stdout;
        const cfg = found ?? defaultSelf(home, io.env, origin);
        const here = resolve(bundledAgentsDir(), "..");
        const ahead = aheadOfOrigin(here);
        if (ahead > 0) {
          out.line(`Careful: this checkout has ${ahead} commit${ahead > 1 ? "s" : ""} that GitHub does not have. Roboto's own clone comes from GitHub, so it will run WITHOUT them.`);
          out.line(`  Push first:  git -C ${here} push origin main   (then \`roboto self promote\` and restart).`);
        }
        if (!instanceView(cfg.dev, io.now(), alive0).running) out.line(ensureDev(cfg, sh));
        writeSelf(home, cfg);
        if (!existsSync(entryOf(cfg.runner))) {
          out.line("Building Roboto's runner for the first time. This takes a minute.");
          const r = promote({ bin: commandLink(io.env), dev: cfg.dev, runner: cfg.runner, sh, now: io.now, log: (l) => out.line(l) });
          if (!r.ok) throw new UserError(`could not build the runner (${r.step}): ${r.message}`);
        }
        dir = cfg.dev;
        selfRunner = cfg.runner;
      } else if (isSelfDir(home, dir)) {
        selfRunner = readSelf(home)!.runner;
      }
      const abort = new AbortController();
      let interrupts = 0;
      const onSig = () => {
        // The first Ctrl-C stops after the current step; a second one stops now.
        if (++interrupts > 1 && o.watch) {
          io.stdout.write(LEAVE);
          process.exit(130);
        }
        abort.abort();
      };
      process.once("SIGINT", onSig);
      process.once("SIGTERM", onSig);
      // In a terminal, Roboto runs as its own background process and this window only watches it.
      const attached = Boolean(io.stdout.isTTY) && !o.once && !o.foreground;
      const watching = Boolean(o.watch) && Boolean(io.stdout.isTTY) && spiders;
      const log: string[] = [];
      const runOut = watching ? { line: (s = "") => void log.push(s) } : out;
      const afterCodeMerge = selfRunner && !o.fake
        ? async (): Promise<"restart" | "continue"> => {
            const r = promote({ bin: commandLink(io.env), dev: resolve(dir), runner: selfRunner!, sh, now: io.now, log: (l) => runOut.line(l) });
            if (!r.ok) throw new Error(`${r.step}: ${r.message}`);
            // Only a supervisor can start Roboto again; without one the new version waits for the next start.
            return io.env.ROBOTO_SUPERVISED === "1" ? "restart" : "continue";
          }
        : undefined;
      const go = async () => {
        // The Jira worker is best-effort and separate from the run: it never stops it, and it ends with it.
        const worker = o.fake ? null : startBacklogWorker({ dir, home, env: io.env, now: io.now, fetch: io.fetch as never, log: (l) => runOut.line(l) });
        try {
          return await runIt();
        } finally {
          worker?.stop();
        }
      };
      const runIt = () => runCommand({ dir, once: Boolean(o.once), fake: Boolean(o.fake), now: io.now, sleep: io.sleep, runner: io.runner, agentsDir: io.agentsDir, signal: abort.signal, env: withSecrets(io.env, home), fetch: io.fetch, notifyExec: io.notifyExec, pidAlive: io.pidAlive, home, afterCodeMerge }, runOut);
      try {
        if (selfRunner && shouldSupervise({ command: name, self: true, once: Boolean(o.once), fake: Boolean(o.fake), watching, attached, foreground: Boolean(o.foreground), alreadySupervised: (io.env.ROBOTO_SUPERVISED ?? process.env.ROBOTO_SUPERVISED) === "1" })) {
          // Foreground self mode (services, containers): keep it running here, with rollback.
          process.env.ROBOTO_SUPERVISED = "1";
          const code = await supervise({ dir: resolve(dir), runner: selfRunner, fake: false, sleep: io.sleep ?? realSleep, clock: () => Date.now(), now: io.now, signal: abort.signal, log: (l) => out.line(`[supervisor] ${l}`) });
          if (code) process.exitCode = code;
          return;
        }
        if (!watching && !attached) {
          const code = await go();
          if (code) process.exitCode = code;
          return;
        }
        if (attached) {
          // Roboto runs as its own process; this terminal only looks at it, so Ctrl-C cannot pause or stop it.
          const alive = io.pidAlive ?? realPidAlive;
          if (instanceView(dir, io.now(), alive).running) out.line("Roboto is already running here; showing it.");
          else {
            (io.detach ?? detachRun)({ dir, fake: Boolean(o.fake), ...(selfRunner && !o.fake ? { entry: entryOf(selfRunner), supervise: true } : {}) });
            const wait = (ms: number) => (io.sleep ?? realSleep)(ms, abort.signal);
            if (!(await waitForInstance(dir, io.now, alive, 15_000, wait))) {
              out.line("Roboto did not start. What it said:");
              out.line(readTail(join(resolve(dir), ".roboto", RUN_LOG), 1500) || "(nothing; look at .roboto/run.log)");
              process.exitCode = 1;
              return;
            }
          }
          await watchCommand({
            dir,
            now: io.now,
            signal: abort.signal,
            sleep: io.sleep ?? realSleep,
            write: (s) => void io.stdout.write(s),
            paint: c,
            animate: spiders,
            width: () => io.columns?.() ?? 80,
            rows: () => io.rows?.() ?? 0,
            pidAlive: io.pidAlive,
            footer: () => "Ctrl-C leaves; Roboto keeps running. `roboto stop` stops it, `roboto pause` pauses it.",
          });
          const v = instanceView(dir, io.now(), alive);
          out.line(v.running ? `Roboto keeps running (pid ${v.pid}). roboto watch: look again · roboto stop: stop it · roboto pause: pause it · roboto config: change settings.` : "Roboto has stopped.");
          return;
        }
        // One run, with the picture in the same process: the picture ends when the run does.
        const done = new AbortController();
        const running = go().finally(() => done.abort());
        const picture = watchCommand({
          dir,
          now: io.now,
          signal: done.signal,
          sleep: io.sleep ?? realSleep,
          write: (s) => void io.stdout.write(s),
          paint: c,
          animate: true,
          width: () => io.columns?.() ?? 80,
            rows: () => io.rows?.() ?? 0,
          pidAlive: io.pidAlive,
          footer: () => (abort.signal.aborted ? "stopping after this step. Ctrl-C again to quit now." : "Ctrl-C stops after this step."),
        }).catch(() => {}); // a picture that cannot be drawn must not stop the work
        const code = await running.catch((e: unknown) => {
          log.push(`roboto: ${e instanceof Error ? e.message : String(e)}`);
          return 1;
        });
        await picture;
        // The screen is given back; what the run said stays in the terminal.
        for (const line of log.slice(-25)) out.line(line);
        if (code) process.exitCode = code;
      } finally {
        process.removeListener("SIGINT", onSig);
        process.removeListener("SIGTERM", onSig);
      }
    });
  registerRun("run");
  registerRun("start");

  const selfCmd = program.command("self").description("Roboto working on its own code: where it lives, switching to a new build, going back");
  selfCmd
    .command("status")
    .description("Where Roboto's own clone and runner are, and what it remembers")
    .action(() => {
      const cfg = readSelf(robotoHome(io.env));
      if (!cfg) return out.line("Not set up yet. `roboto start` (with no folder) sets it up.");
      const promoted = join(cfg.runner, "promoted.json");
      out.line(`origin   ${cfg.origin}`);
      out.line(`clone    ${cfg.dev}`);
      out.line(`runner   ${cfg.runner}${existsSync(entryOf(cfg.runner)) ? "" : " (not built)"}`);
      if (existsSync(promoted)) out.line(`version  ${readFileSync(promoted, "utf8").trim()}`);
      out.line(`previous ${existsSync(`${cfg.runner}.prev`) ? "kept, `roboto self rollback` goes back" : "none"}`);
      const m = readMemory(cfg.dev);
      out.line(`memory   ${m ? `${m.length} bytes in ${join(cfg.dev, ".roboto", "memory.md")}` : "empty"}`);
    });
  selfCmd
    .command("promote")
    .description("Build the clone's current code and switch the runner to it (the running Roboto picks it up at its next start)")
    .action(() => {
      const cfg = readSelf(robotoHome(io.env));
      if (!cfg) throw new UserError("Not set up yet. `roboto start` (with no folder) sets it up.");
      const r = promote({ bin: commandLink(io.env), dev: cfg.dev, runner: cfg.runner, sh: io.sh ?? realSh, now: io.now, log: (l) => out.line(l) });
      if (!r.ok) throw new UserError(`the new build was not used (${r.step}): ${r.message}`);
      out.line(`switched to ${r.version}.`);
    });
  selfCmd
    .command("update")
    .description("One command after you push: stop Roboto, sync its clone with GitHub, rebuild the runner, start it again")
    .action(async () => {
      const cfg = readSelf(robotoHome(io.env));
      if (!cfg) throw new UserError("Not set up yet. `roboto start` (with no folder) sets it up.");
      const alive = io.pidAlive ?? realPidAlive;
      const wait = (ms: number) => (io.sleep ?? realSleep)(ms, new AbortController().signal);
      if (instanceView(cfg.dev, io.now(), alive).running) {
        stopCommand(cfg.dev, { now: true }, io.now(), out, alive, io.kill);
        for (let i = 0; i < 60 && instanceView(cfg.dev, io.now(), alive).running; i++) await wait(500);
        if (instanceView(cfg.dev, io.now(), alive).running) throw new UserError("Roboto did not stop in 30 seconds. Nothing was changed. Try `roboto stop --now` again.");
      }
      out.line(ensureDev(cfg, io.sh ?? realSh));
      const r = promote({ bin: commandLink(io.env), dev: cfg.dev, runner: cfg.runner, sh: io.sh ?? realSh, now: io.now, log: (l) => out.line(l) });
      out.line(r.ok ? `runner is now version ${r.version}.` : `the new build was not used (${r.step}): ${r.message}. Starting the old runner again.`);
      await run(["--no-spiders", "start"], io);
    });
  selfCmd
    .command("rollback")
    .description("Go back to the previous runner")
    .action(() => {
      const cfg = readSelf(robotoHome(io.env));
      if (!cfg) throw new UserError("Not set up yet.");
      out.line(rollback(cfg.runner, io.now) ? "went back to the previous runner." : "there is no previous runner to go back to.");
    });

  const discord = program.command("discord").description("Talk to Roboto from Discord: guided setup, status, and removal");
  discord
    .command("setup")
    .description("Connect a Discord bot in a few steps: checks the token, finds your channel, pairs you as the owner with a code, and keeps the token in a private file")
    .argument("[dir]", "the repository", ".")
    .option("--token-env <name>", "read the token from this environment variable instead of asking")
    .option("--channel <id>", "use this channel instead of choosing one")
    .option("--new-token", "enter a token even if one is already saved on this machine")
    .action(async (dir: string, o: { tokenEnv?: string; channel?: string; newToken?: boolean }) => {
      const token = o.tokenEnv ? io.env[o.tokenEnv] : undefined;
      if (o.tokenEnv && !token) throw new UserError(`${o.tokenEnv} is not set.`);
      await discordSetup({
        dir, home: robotoHome(io.env), env: io.env, out,
        fetch: io.fetch ?? timedFetch(),
        sleep: (ms) => (io.sleep ?? realSleep)(ms, new AbortController().signal),
        random: io.random ?? (() => randomInt(0, 1_000_000) / 1_000_000),
        prompt: io.prompt ?? terminalPrompter(process.stdin, (s) => void io.stdout.write(s)),
        token, channel: o.channel, newToken: o.newToken,
      });
    });
  discord.command("status").argument("[dir]", "the repository", ".").description("Is it set up, is the token found, how many owners").action((dir: string) => discordStatus(dir, robotoHome(io.env), io.env, out));
  discord.command("remove").argument("[dir]", "the repository", ".").description("Turn commands off and forget the token").action((dir: string) => discordRemove(dir, robotoHome(io.env), out));

  const jira = program.command("jira").description("Keep one Jira ticket per backlog task. Set it up once; the worker then starts and stops with Roboto");
  jira
    .command("setup")
    .description("Connect Jira: asks for the site, your email, the project key and an API token, checks them, and keeps the token in a private file")
    .argument("[dir]", "the repository", ".")
    .option("--site <site>", "the Atlassian site, for example mycompany.atlassian.net")
    .option("--email <email>", "the email of your Atlassian account")
    .option("--project <key>", "the Jira project key")
    .option("--token-env <name>", "read the token from this environment variable instead of asking")
    .option("--new-token", "enter a token even if one is already saved on this machine")
    .action(async (dir: string, o: { site?: string; email?: string; project?: string; tokenEnv?: string; newToken?: boolean }) => {
      const token = o.tokenEnv ? io.env[o.tokenEnv] : undefined;
      if (o.tokenEnv && !token) throw new UserError(`${o.tokenEnv} is not set.`);
      await jiraSetup({
        dir, home: robotoHome(io.env), out,
        prompt: io.prompt ?? terminalPrompter(process.stdin, (s) => void io.stdout.write(s)),
        site: o.site, email: o.email, project: o.project, token, newToken: o.newToken, fetch: io.fetch as never, defaultEmail: gitEmail(),
      });
    });
  jira.command("status").argument("[dir]", "the repository", ".").description("Is it set up, is the token found, how many tickets").action((dir: string) => jiraStatus(dir, robotoHome(io.env), io.env, out, io.fetch as never));
  jira.command("sync").argument("[dir]", "the repository", ".").description("Once, now: a ticket for every task that has none, and the rest brought level (the worker does this by itself while Roboto runs)").action(async (dir: string) => {
    if (!(await jiraSync(dir, robotoHome(io.env), io.env, io.now(), out, io.fetch as never))) process.exitCode = 1;
  });
  jira.command("remove").argument("[dir]", "the repository", ".").description("Turn the worker off and forget the token").action((dir: string) => jiraRemove(dir, robotoHome(io.env), out));

  const models = program.command("models").description("See and change which model runs each role (dispatcher, executor, observer)");
  models.option("-d, --dir <dir>", "the repository", ".").action((o: { dir: string }) => showModels(o.dir, io.env, out));
  models
    .command("set")
    .description("Change a role's model: roboto models set executor codex/gpt-example --effort high")
    .argument("<role>", "dispatcher, executor, observer, or all")
    .argument("<model>", "sonnet, opus, haiku, claude/<name>, codex/<name>, or a gpt-* name")
    .option("--provider <provider>", "claude or codex, when the name does not say")
    .option("--effort <level>", "low, medium, high, xhigh or max")
    .action((role: string, model: string, o: { provider?: string; effort?: string }, cmd: Command) => setModel(cmd.optsWithGlobals().dir as string, role, model, o, io.env, out));
  models
    .command("reset")
    .description("Go back to the agent file's model for a role (or all)")
    .argument("<role>", "dispatcher, executor, observer, or all")
    .action((role: string, _o: unknown, cmd: Command) => resetModel(cmd.optsWithGlobals().dir as string, role, io.env, out));

  program
    .command("watch")
    .description("Watch Roboto work, live: an animated spider and what it is doing right now")
    .argument("[dir]", "the repository", ".")
    .option("--once", "show one frame and exit")
    .option("--plain", "no animation: one line for each thing that happens")
    .action(async (dir: string, o: { once?: boolean; plain?: boolean }) => {
      const abort = new AbortController();
      const onSig = () => abort.abort();
      process.once("SIGINT", onSig);
      process.once("SIGTERM", onSig);
      try {
        await watchCommand({
          dir,
          now: io.now,
          signal: abort.signal,
          sleep: io.sleep ?? realSleep,
          write: (s) => void io.stdout.write(s),
          paint: c,
          once: o.once,
          animate: Boolean(io.stdout.isTTY) && spiders && !o.plain,
          width: () => io.columns?.() ?? 80,
            rows: () => io.rows?.() ?? 0,
          pidAlive: io.pidAlive,
        });
      } finally {
        process.removeListener("SIGINT", onSig);
        process.removeListener("SIGTERM", onSig);
      }
    });

  program
    .command("ask")
    .description("Tell Roboto what to do: it becomes a task at the top of the backlog before the next run")
    .argument("<text...>", "what you want done")
    .option("-d, --dir <dir>", "the repository", ".")
    .action((text: string[], o: { dir: string }) => {
      const dir = resolve(o.dir);
      requireConfigFile(dir);
      const task = text.join(" ").trim();
      if (task === "") throw new UserError("Say what to do: `roboto ask <text>`");
      appendInbox(dir, task);
      out.line("queued. A running `roboto run` adds it to the backlog before its next run.");
    });

  const config = program.command("config").description("See and change settings while Roboto runs (a running Roboto reads them at once)");
  config.option("-d, --dir <dir>", "the repository", ".").action((o: { dir: string }) => showConfig(o.dir, out));
  config
    .command("set")
    .description("Change a setting, e.g. roboto config set step_delay_seconds 0")
    .argument("<name>", "for example step_delay_seconds, tick_seconds, budget.daily_usd")
    .argument("<value>", "a number, true/false, or a time such as 30m, 2h, now")
    .action((name: string, value: string, _o: unknown, cmd: Command) => setConfig(cmd.optsWithGlobals().dir as string, name, value, io.now(), out, io.pidAlive));

  program
    .command("stop")
    .description("Stop Roboto after the task it is on (--now: at once). Ctrl-C in `run --watch` only leaves the view")
    .argument("[dir]", "the repository", ".")
    .option("--now", "do not wait for the current task")
    .action((dir: string, o: { now?: boolean }) => stopCommand(dir, { now: Boolean(o.now) }, io.now(), out, io.pidAlive, io.kill));

  program
    .command("mcp")
    .description("Let an MCP client talk to Roboto: `roboto mcp serve [dir]` speaks MCP over stdio (off unless [mcp_serve] enabled = true)")
    .command("serve")
    .argument("[dir]", "the repository", ".")
    .action(async (dir: string) => {
      await serve({ dir: resolve(dir), now: io.now, who: io.env.USER ?? "owner" }, (io.stdin ?? process.stdin) as NodeJS.ReadableStream, io.stdout);
    });

  program
    .command("decide")
    .description("Answer a question Roboto asked: roboto decide [dir] lists them; roboto decide <id> <number|\"text\"> answers one")
    .argument("[first]", "the repository, or a decision id when an answer follows")
    .argument("[answer]", "a choice number, or a message to Roboto")
    .action((first: string | undefined, answer: string | undefined) => {
      const asId = answer !== undefined;
      decideCommand(asId ? (io.cwd?.() ?? ".") : (first ?? "."), asId ? first : undefined, answer, io.env.USER ?? "owner", io.now(), out);
    });

  program.command("pause").description("Stop starting new runs").argument("[dir]", "the repository", ".").action((dir: string) => pause(dir, out));
  program.command("resume").description("Lift a pause").argument("[dir]", "the repository", ".").action((dir: string) => resume(dir, out));

  program
    .command("doctor")
    .description("Check this machine can run Roboto on its own: git identity, push access, credentials")
    .argument("[dir]", "the repository", ".")
    .action((dir: string) => {
      const checks = doctor({ dir, env: io.env, exec: io.exec ?? realExec, nodeVersion: io.nodeVersion ?? process.version, home: io.home });
      for (const k of checks) {
        const mark = k.ok ? c.green("✓") : k.required ? c.red("✗") : c.yellow("!");
        out.line(`${mark} ${k.label.padEnd(20)} ${k.detail}`);
        if (!k.ok && k.fix) out.line(c.dim(`    fix: ${k.fix}`));
      }
      const bad = checks.filter((k) => k.required && !k.ok).length;
      out.line();
      out.line(bad ? c.red(`${bad} required check${bad > 1 ? "s" : ""} failed. Roboto cannot run on its own here yet.`) : c.green("Ready: Roboto can commit and push on its own from this machine."));
      if (bad) process.exitCode = 1;
    });

  const repo = program.command("repo").description("GitHub repository helpers");
  repo
    .command("create")
    .description("Create a GitHub repository with gh, add it as origin and push the current branch (private unless --public)")
    .argument("<owner/name>", "for example acme/widgets")
    .option("--public", "make the repository public")
    .option("-d, --dir <dir>", "the repository", ".")
    .action((slug: string, o: { public?: boolean; dir: string }) => {
      const url = repoCreate(o.dir, slug, { public: o.public }, io.exec ?? realExec);
      out.line(`created ${slug} and pushed to origin.${url ? ` ${url}` : ""}`);
    });

  program
    .command("spiders")
    .description("Meet the spiders")
    .action(() => {
      if (!spiders) return show(c.magenta(crowd()));
      for (const l of spiderPicture("celebrating", 4, sceneCols(), sceneRows(10), c, false)) out.line(l);
    });

  program.action(async () => {
    const stdin = io.stdin ?? process.stdin;
    if (io.stdout.isTTY && stdin.isTTY) {
      const dir = resolve(io.cwd?.() ?? ".");
      const capture = (say: (l: string) => void) => ({ line: (s = "") => say(s) });
      const alive = io.pidAlive ?? realPidAlive;
      const shown = await runPromptScreen({
        stdin,
        stdout: io.stdout,
        isTTY: true,
        columns: () => io.columns?.() ?? 80,
        animate: spiders,
        every: (fn, ms) => {
          const t = setInterval(fn, ms);
          return () => clearInterval(t);
        },
        handlers: {
          status: () => {
            const v = instanceView(dir, io.now(), alive);
            return v.running ? `Roboto is running${v.paused ? " (paused)" : ""} · ${dir}` : `Roboto is not running${v.paused ? " (paused)" : ""} · ${dir}`;
          },
          ask: (text, say) => {
            appendInbox(dir, text);
            say("queued. A running `roboto run` adds it to the backlog before its next run.");
          },
          command: (name, say) => {
            const o = capture(say);
            if (name === "status") status(dir, io.now(), o, { paint: c, alive: io.pidAlive });
            else if (name === "tasks") {
              const lines: string[] = [];
              status(dir, io.now(), { line: (s = "") => void lines.push(s) }, { alive: io.pidAlive });
              for (const l of lines.filter((l) => l.startsWith("backlog"))) say(l);
            } else if (name === "pause") pause(dir, o);
            else if (name === "resume") resume(dir, o);
            else stopCommand(dir, { now: false }, io.now(), o, io.pidAlive, io.kill);
          },
        },
      });
      if (shown) return;
    }
    if (spiders) {
      const [top, bottom] = wordmark();
      out.line(c.bold(top));
      out.line(c.bold(bottom) + c.dim("   multi-agent dev orchestrator"));
      for (const l of spiderPicture("dispatching", 0, sceneCols(), sceneRows(8), c, false)) out.line(l);
      out.line();
    }
    out.line(`roboto ${VERSION}. Next: roboto init <repo>, then roboto status. Try roboto --help.`);
  });

  try {
    process.exitCode = undefined;
    await program.parseAsync(argv as string[], { from: "user" });
    return process.exitCode ?? 0;
  } catch (e) {
    if (e instanceof CommanderError) return e.exitCode;
    if (e instanceof UserError) {
      io.stderr.write(c.red(`roboto: ${e.message}`) + "\n");
      return 1;
    }
    throw e;
  }
}

/** Is this file the one node was started with (under any name, through a symlink or not)? Tests import it instead and must not start the CLI. */
function invokedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  run(process.argv.slice(2), { stdout: process.stdout, stderr: process.stderr, env: process.env, now: () => new Date(), columns: () => process.stdout.columns || 80, rows: () => process.stdout.rows || 0 }).then(
    (code) => process.exit(code),
    (e) => {
      process.stderr.write(`roboto: unexpected error: ${(e as Error).stack ?? e}\n`);
      process.exit(2);
    },
  );
}
