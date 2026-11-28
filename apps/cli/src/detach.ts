import { mkdirSync, openSync } from "node:fs";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { STATE_DIR } from "./commands.js";
import { instanceView, type PidAlive } from "./instance.js";

export const RUN_LOG = "run.log";

/** Starts `roboto run <dir>` (or, for Roboto itself, `roboto start <dir>`, which supervises it) as its own process, so closing or interrupting this terminal does not end it. Its output goes to `.roboto/run.log`. */
export function detachRun({ dir, fake, entry, supervise }: { dir: string; fake: boolean; entry?: string; supervise?: boolean }): void {
  const root = resolve(dir);
  mkdirSync(join(root, STATE_DIR), { recursive: true });
  const log = openSync(join(root, STATE_DIR, RUN_LOG), "a");
  const child = spawn(process.execPath, [...process.execArgv, entry ?? process.argv[1]!, "--no-spiders", supervise ? "start" : "run", root, "--foreground", ...(fake ? ["--fake"] : [])], { cwd: root, detached: true, stdio: ["ignore", log, log] });
  child.unref();
}

/** Waits until a Roboto holds the workspace, or says no after `ms`. */
export async function waitForInstance(dir: string, now: () => Date, alive: PidAlive, ms: number, sleep: (ms: number) => Promise<void>): Promise<boolean> {
  for (let waited = 0; waited <= ms; waited += 200) {
    if (instanceView(dir, now(), alive).running) return true;
    await sleep(200);
  }
  return false;
}
