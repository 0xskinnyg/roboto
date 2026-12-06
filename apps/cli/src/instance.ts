import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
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

let tmpCounter = 0;

/** Writes `text` to a temp file next to `file`, then renames it over `file`, so a reader never sees a half-written file. */
function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.${tmpCounter++}.tmp`;
  try {
    writeFileSync(tmp, text);
    renameSync(tmp, file);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      /* nothing to clean up */
    }
    throw e;
  }
}

/** The lock file's raw text, or null when there is none. */
function readLockText(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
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
export function acquireLock(dir: string, now: Date, pid: number, alive: PidAlive = realPidAlive, beforeUnlink?: () => void): Held {
  const file = lockPath(dir);
  mkdirSync(join(resolve(dir), STATE_DIR), { recursive: true });
  const mine: LockInfo = { pid, startedAt: now.toISOString(), heartbeatAt: now.toISOString() };
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const fd = openSync(file, "wx");
      writeSync(fd, renderLock(mine));
      closeSync(fd);
      return {
        beat: (at) => writeAtomic(file,renderLock({ ...mine, heartbeatAt: at.toISOString() })),
        release: () => {
          const now = existsSync(file) ? parseLock(readFileSync(file, "utf8")) : null;
          if (now?.pid === pid) unlinkSync(file); // never remove a lock someone else took over
        },
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const judged = readLockText(file);
      const s = lockState(judged === null ? null : parseLock(judged), now, alive);
      if (s.state === "held") throw new UserError(`already running in this workspace (pid ${s.info.pid}, since ${s.info.startedAt}). Use \`roboto status\`, or \`roboto pause\`.`);
      beforeUnlink?.();
      // Another starter may have replaced the stale lock since we judged it: only clear it if it is unchanged
      // (same pid and heartbeat). Otherwise loop, and the next try sees the fresh lock as held.
      if (readLockText(file) !== judged) continue;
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

/** What one running instance says about itself in `<home>/instances/<hash of path>.json`, for `roboto ps`. */
export interface InstanceEntry {
  path: string;
  pid: number;
  started: string;
  heartbeat: string;
  /** The task being worked on, "" when none. */
  task?: string;
  /** Today's spend in USD. */
  spentUsd?: number;
}

const instancesDir = (home: string) => join(home, "instances");
const entryFile = (home: string, path: string) => join(instancesDir(home), `${createHash("sha1").update(resolve(path)).digest("hex").slice(0, 16)}.json`);

/** Writes (or refreshes) this instance's entry. Best-effort: false when it could not, never throws. */
export function registerInstance(home: string, entry: InstanceEntry): boolean {
  try {
    mkdirSync(instancesDir(home), { recursive: true });
    writeAtomic(entryFile(home, entry.path), JSON.stringify({ ...entry, path: resolve(entry.path) }));
    return true;
  } catch {
    return false;
  }
}

/** Removes the entry, but only when it is still this pid's: a newer instance of the same path keeps its own. */
export function unregisterInstance(home: string, path: string, pid: number): void {
  try {
    const file = entryFile(home, path);
    const e = JSON.parse(readFileSync(file, "utf8")) as Partial<InstanceEntry>;
    if (e.pid === pid) unlinkSync(file);
  } catch {
    /* nothing to remove, or not readable */
  }
}

/** Why `e` is not a valid registry entry, naming the first bad field, or null when it is valid. The one definition. */
export function entryProblem(e: unknown): string | null {
  if (e === null || typeof e !== "object" || Array.isArray(e)) return "not an object";
  const o = e as Record<string, unknown>;
  if (typeof o.path !== "string") return 'missing or invalid "path"';
  if (typeof o.pid !== "number" || !Number.isInteger(o.pid) || o.pid <= 0) return 'missing or invalid "pid"';
  if (typeof o.started !== "string") return 'missing or invalid "started"';
  if (typeof o.heartbeat !== "string") return 'missing or invalid "heartbeat"';
  return null;
}

/**
 * Every entry in the registry, read-only: damaged ones are skipped and nothing is removed. Best-effort, [] on failure.
 * Each skipped file is reported through `onSkip(file name, reason)`, so callers can say the count may be low.
 */
export function readInstances(home: string, onSkip?: (file: string, reason: string) => void): InstanceEntry[] {
  let names: string[];
  try {
    names = readdirSync(instancesDir(home)).filter((n) => n.endsWith(".json"));
  } catch {
    return [];
  }
  const all: InstanceEntry[] = [];
  for (const name of names.sort()) {
    try {
      const e: unknown = JSON.parse(readFileSync(join(instancesDir(home), name), "utf8"));
      const problem = entryProblem(e);
      if (problem === null) all.push(e as InstanceEntry);
      else onSkip?.(name, problem);
    } catch (err) {
      onSkip?.(name, err instanceof Error ? err.message : String(err));
    }
  }
  return all;
}

/** The live instances. Entries of dead processes and damaged files are dropped, and their files removed. */
export function listInstances(home: string, alive: PidAlive): InstanceEntry[] {
  let names: string[];
  try {
    names = readdirSync(instancesDir(home)).filter((n) => n.endsWith(".json"));
  } catch {
    return [];
  }
  const live: InstanceEntry[] = [];
  for (const name of names.sort()) {
    const file = join(instancesDir(home), name);
    let e: unknown = null;
    try {
      e = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      e = null;
    }
    if (entryProblem(e) === null && alive((e as InstanceEntry).pid)) live.push(e as InstanceEntry);
    else
      try {
        unlinkSync(file);
      } catch {
        /* already gone */
      }
  }
  return live;
}
