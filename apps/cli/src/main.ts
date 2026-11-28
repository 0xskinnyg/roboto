import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Command, CommanderError } from "commander";
import { UserError, init } from "./commands.js";
import { status } from "./status.js";
import { LEAVE, watchCommand } from "./watch.js";
import type { AgentRunner } from "@roboto/core";
import { doctor, realExec, type Exec } from "./doctor.js";
import { pause, realSleep, resume, runCommand } from "./run.js";
import { appendInbox } from "./inbox.js";
import { resetModel, setModel, showModels } from "./models.js";
import type { ExecFn, Fetch } from "./channels.js";
import { stepCommand } from "./step.js";
import { logsCommand } from "./logs.js";
import { banner, color, crowd, wantsColor } from "./spiders.js";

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
    .command("run")
    .description("Develop the repository from its backlog, one reviewed task at a time, until stopped")
    .argument("[dir]", "the repository (a dedicated clone, on the base branch, with a clean tree)", ".")
    .option("--once", "do one run and exit")
    .option("--fake", "use the demo agent: it edits and commits for real, but nothing is sent to Anthropic")
    .option("--watch", "show the live spider view while it runs (in a terminal), instead of a log")
    .action(async (dir: string, o: { once?: boolean; fake?: boolean; watch?: boolean }) => {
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
      const watching = Boolean(o.watch) && Boolean(io.stdout.isTTY) && spiders;
      const log: string[] = [];
      const runOut = watching ? { line: (s = "") => void log.push(s) } : out;
      const go = () => runCommand({ dir, once: Boolean(o.once), fake: Boolean(o.fake), now: io.now, sleep: io.sleep, runner: io.runner, agentsDir: io.agentsDir, signal: abort.signal, env: io.env, fetch: io.fetch, notifyExec: io.notifyExec, pidAlive: io.pidAlive }, runOut);
      try {
        if (!watching) {
          const code = await go();
          if (code) process.exitCode = code;
          return;
        }
        // The orchestrator and the picture in one process: the picture ends when the run does.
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

  program
    .command("spiders")
    .description("Meet the spiders")
    .action(() => show(c.magenta(crowd())));

  program.action(() => {
    if (spiders) {
      out.line(c.magenta(banner()));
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
  run(process.argv.slice(2), { stdout: process.stdout, stderr: process.stderr, env: process.env, now: () => new Date(), columns: () => process.stdout.columns || 80 }).then(
    (code) => process.exit(code),
    (e) => {
      process.stderr.write(`roboto: unexpected error: ${(e as Error).stack ?? e}\n`);
      process.exit(2);
    },
  );
}
