import { closeSync, mkdirSync, openSync } from "node:fs";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { STATE_DIR, UserError } from "./commands.js";
import { instanceView, type PidAlive } from "./instance.js";

export const RUN_LOG = "run.log";

/** Starts `roboto run <dir>` (or, for Roboto itself, `roboto start <dir>`, which supervises it) as its own process, so closing or interrupting this terminal does not end it. Its output goes to `.roboto/run.log`. */
export function detachRun({ dir, fake, entry, supervise, spawnFn = spawn, onError }: { dir: string; fake: boolean; entry?: string; supervise?: boolean; spawnFn?: typeof spawn; onError?: (message: string) => void }): void {
  const root = resolve(dir);
  const report = onError ?? ((m: string) => void process.stderr.write(`${m}\n`));
  mkdirSync(join(root, STATE_DIR), { recursive: true });
  const log = openSync(join(root, STATE_DIR, RUN_LOG), "a");
  try {
    const child = spawnFn(process.execPath, [...process.execArgv, entry ?? process.argv[1]!, "--no-spiders", supervise ? "start" : "run", root, "--foreground", ...(fake ? ["--fake"] : [])], { cwd: root, detached: true, stdio: ["ignore", log, log] });
    // Without a listener, a failed start would be an uncaught exception.
    child.on("error", (e) => report(`Could not start Roboto in ${root}: ${e.message}`));
    child.unref();
  } catch (e) {
    throw new UserError(`Could not start Roboto in ${root}: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    closeSync(log);
  }
}

/** Waits until a Roboto holds the workspace, or says no after `ms`. */
export async function waitForInstance(dir: string, now: () => Date, alive: PidAlive, ms: number, sleep: (ms: number) => Promise<void>): Promise<boolean> {
  for (let waited = 0; waited <= ms; waited += 200) {
    if (instanceView(dir, now(), alive).running) return true;
    await sleep(200);
  }
  return false;
}
