import { existsSync, mkdirSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { STATE_DIR, UserError, type Out } from "./commands.js";
import { instanceView, realPidAlive, type PidAlive } from "./instance.js";
import { writeFileAtomic } from "./store.js";

export const STOP_FILE = "STOP";

/** roboto stop: ends the Roboto of this workspace. By default after the task it is on; with `now`, at once. */
export function stopCommand(dir: string, o: { now: boolean }, at: Date, out: Out, alive: PidAlive = realPidAlive, kill: (pid: number, sig: NodeJS.Signals) => void = process.kill): void {
  const root = resolve(dir);
  const v = instanceView(root, at, alive);
  if (!v.running) {
    out.line("Roboto is not running here.");
    return;
  }
  if (o.now) {
    // pid 0 or -1 would signal a whole process group or every process the user owns.
    if (!Number.isInteger(v.pid) || v.pid < 1) {
      out.line(`not stopping: the lock holds an invalid process id (${v.pid}).`);
      return;
    }
    try {
      kill(v.pid, "SIGTERM");
    } catch (e) {
      const code = (e as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ESRCH") {
        out.line(`Roboto (pid ${v.pid}) was already gone.`);
        return;
      }
      if (code === "EPERM") throw new UserError(`cannot stop Roboto (pid ${v.pid}): the process belongs to another user.`);
      throw e;
    }
    out.line(`stopping Roboto (pid ${v.pid}) now. The task it was on is left for the next run.`);
    return;
  }
  mkdirSync(join(root, STATE_DIR), { recursive: true });
  writeFileAtomic(join(root, STATE_DIR, STOP_FILE), `stop ${at.toISOString()}\n`);
  out.line(`Roboto (pid ${v.pid}) stops after the task it is on, or right away if it is resting. \`roboto stop --now\` does not wait.`);
}

export function clearStop(dir: string): boolean {
  const f = join(resolve(dir), STATE_DIR, STOP_FILE);
  if (!existsSync(f)) return false;
  unlinkSync(f);
  return true;
}
