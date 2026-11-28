import { closeSync, existsSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { join, resolve } from "node:path";
import { LOCK_HEARTBEAT_SECONDS, lockState, parseLock, renderLock, type LockInfo, type LockState } from "@roboto/core";
import { STATE_DIR, UserError } from "./commands.js";
import { PAUSE_FILE } from "./pause.js";

export const LOCK_FILE = "instance.lock";
export type PidAlive = (pid: number) => boolean;

export const realPidAlive: PidAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM"; // exists, but not ours to signal
  }
};

const lockPath = (dir: string) => join(resolve(dir), STATE_DIR, LOCK_FILE);

export function readLock(dir: string, now: Date, alive: PidAlive = realPidAlive): LockState {
  const file = lockPath(dir);
  return lockState(existsSync(file) ? parseLock(readFileSync(file, "utf8")) : null, now, alive);
}

export interface Held {
  /** Refresh the heartbeat. Called on a timer, and by tests. */
  beat(now: Date): void;
  release(): void;
}

/**
 * Becomes this workspace's one live instance, or throws saying who is. A lock left by a crash is taken over.
 * Creating the file is atomic, so two starts at the same moment cannot both win.
 */
export function acquireLock(dir: string, now: Date, pid: number, alive: PidAlive = realPidAlive): Held {
  const file = lockPath(dir);
  mkdirSync(join(resolve(dir), STATE_DIR), { recursive: true });
  const mine: LockInfo = { pid, startedAt: now.toISOString(), heartbeatAt: now.toISOString() };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, "wx");
      writeSync(fd, renderLock(mine));
      closeSync(fd);
      return {
        beat: (at) => writeFileSync(file, renderLock({ ...mine, heartbeatAt: at.toISOString() })),
        release: () => {
          const now = existsSync(file) ? parseLock(readFileSync(file, "utf8")) : null;
          if (now?.pid === pid) unlinkSync(file); // never remove a lock someone else took over
        },
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const s = readLock(dir, now, alive);
      if (s.state === "held") throw new UserError(`already running in this workspace (pid ${s.info.pid}, since ${s.info.startedAt}). Use \`roboto status\`, or \`roboto pause\`.`);
      try {
        unlinkSync(file); // free or stale: clear it and try again
      } catch {
        /* someone else cleared it first */
      }
    }
  }
  throw new UserError("could not take the workspace lock; another Roboto is starting. Try again.");
}

export const heartbeatEveryMs = LOCK_HEARTBEAT_SECONDS * 1000;

export type InstanceView = { running: false; paused: boolean } | { running: true; paused: boolean; pid: number; since: string };

/** What `roboto status` and `!status` say about this workspace's instance. */
export function instanceView(dir: string, now: Date, alive: PidAlive = realPidAlive): InstanceView {
  const paused = existsSync(join(resolve(dir), STATE_DIR, PAUSE_FILE));
  const s = readLock(dir, now, alive);
  return s.state === "held" ? { running: true, paused, pid: s.info.pid, since: s.info.startedAt } : { running: false, paused };
}
