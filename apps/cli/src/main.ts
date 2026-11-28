import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Command, CommanderError } from "commander";
import { UserError, init } from "./commands.js";
import { status } from "./status.js";
import { LEAVE, watchCommand } from "./watch.js";
import type { AgentRunner } from "@roboto/core";
import { doctor, realExec, type Exec } from "./doctor.js";
import { repoCreate } from "./repo.js";
import { pause, realSleep, resume, runCommand } from "./run.js";
import { appendInbox } from "./inbox.js";
import { resetModel, setModel, showModels } from "./models.js";
import type { ExecFn, Fetch } from "./channels.js";
import { stepCommand } from "./step.js";
import { logsCommand } from "./logs.js";
import { report } from "./report.js";
import { setConfig, showConfig } from "./config-cmd.js";
import { stopCommand } from "./stop.js";
import { RUN_LOG, detachRun, waitForInstance } from "./detach.js";
import { instanceView, realPidAlive } from "./instance.js";
import { color, crowd, wantsColor, wordmark } from "./spiders.js";
import { spiderPicture } from "./watch-view.js";

const readTail = (file: string, chars: number): string => (existsSync(file) ? readFileSync(file, "utf8").slice(-chars).trim() : "");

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
  detach?: (args: { dir: string; fake: boolean }) => void;
  /** The terminal height, for `watch`. */
  rows?: () => number;
  /** The terminal width, for `watch`. */
  columns?: () => number;
}

/** Runs the CLI; returns the exit code. Everything it touches comes in through `io`, so tests can drive it. */
export async function run(argv: readonly string[], io: Env): Promise<number> {
  const c = color(wantsColor(io.env, Boolean(io.stdout.isTTY)));
  const out = { line: (s = "") => void io.stdout.write(s + "\n") };
  const program = new Command();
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
    .hook("preAction", (cmd) => {
      spiders = cmd.optsWithGlobals().spiders !== false;
    });

  program
    .command("init")
    .description("Set up Roboto in a git repository (writes roboto.toml)")
    .argument("[dir]", "the repository", ".")
    .action((dir: string) => init(dir, out));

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

  program
    .command("run")
    .alias("start")
    .description("Start Roboto: it develops the repository from its backlog, one reviewed task at a time. In a terminal it runs in the background and this window only watches, so Ctrl-C never stops it")
    .argument("[dir]", "the repository (a dedicated clone, on the base branch, with a clean tree)", ".")
    .option("--once", "do one run and exit")
    .option("--fake", "use the demo agent: it edits and commits for real, but nothing is sent to Anthropic")
    .option("--foreground", "stay in this terminal and print a log (for servers, systemd and containers); Ctrl-C then stops it after the current step")
    .option("--watch", "show the live view in the same terminal for a single run (--once); otherwise the default")
    .action(async (dir: string, o: { once?: boolean; fake?: boolean; watch?: boolean; foreground?: boolean }) => {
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
      const go = () => runCommand({ dir, once: Boolean(o.once), fake: Boolean(o.fake), now: io.now, sleep: io.sleep, runner: io.runner, agentsDir: io.agentsDir, signal: abort.signal, env: io.env, fetch: io.fetch, notifyExec: io.notifyExec, pidAlive: io.pidAlive }, runOut);
      try {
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
            (io.detach ?? detachRun)({ dir, fake: Boolean(o.fake) });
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
      appendInbox(o.dir, text.join(" "));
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
    .action((dir: string, o: { now?: boolean }) => stopCommand(dir, { now: Boolean(o.now) }, io.now(), out, io.pidAlive));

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

  program.action(() => {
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
