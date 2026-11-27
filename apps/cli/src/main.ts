import { Command, CommanderError } from "commander";
import { UserError, init, status } from "./commands.js";
import { banner, color, crowd, wantsColor } from "./spiders.js";

export const VERSION = "0.0.1";

export interface Env {
  stdout: { write(s: string): unknown; isTTY?: boolean };
  stderr: { write(s: string): unknown };
  env: NodeJS.ProcessEnv;
  now: () => Date;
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
    .action((dir: string) => status(dir, io.now(), out));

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
    await program.parseAsync(argv as string[], { from: "user" });
    return 0;
  } catch (e) {
    if (e instanceof CommanderError) return e.exitCode;
    if (e instanceof UserError) {
      io.stderr.write(c.red(`roboto: ${e.message}`) + "\n");
      return 1;
    }
    throw e;
  }
}

const invokedDirectly = process.argv[1] && /roboto(\.mjs|\.ts)?$|main\.ts$/.test(process.argv[1]);
if (invokedDirectly) {
  run(process.argv.slice(2), { stdout: process.stdout, stderr: process.stderr, env: process.env, now: () => new Date() }).then(
    (code) => process.exit(code),
    (e) => {
      process.stderr.write(`roboto: unexpected error: ${(e as Error).stack ?? e}\n`);
      process.exit(2);
    },
  );
}
