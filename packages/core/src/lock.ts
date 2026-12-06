/** The lock that makes one orchestrator per workspace. Pure rules; the CLI reads and writes the file. */
export interface LockInfo {
  pid: number;
  startedAt: string;
  heartbeatAt: string;
}

export const LOCK_HEARTBEAT_SECONDS = 30;
/** A lock not refreshed for this long is dead, even if its process id is alive (reused, or hung). */
export const LOCK_STALE_SECONDS = 120;

export type LockState =
  | { state: "free" }
  | { state: "held"; info: LockInfo }
  | { state: "stale"; info: LockInfo; why: string };

export function lockState(info: LockInfo | null, now: Date, pidAlive: (pid: number) => boolean): LockState {
  if (!info) return { state: "free" };
  if (!pidAlive(info.pid)) return { state: "stale", info, why: `process ${info.pid} is gone` };
  const age = (now.getTime() - Date.parse(info.heartbeatAt)) / 1000;
  // A heartbeat far ahead of `now` (clock jump, hand-edited file) must not keep the lock alive.
  if (age < -LOCK_STALE_SECONDS) return { state: "stale", info, why: `heartbeat is ${Math.round(-age)}s in the future` };
  if (!(age <= LOCK_STALE_SECONDS)) return { state: "stale", info, why: `no heartbeat for ${Math.round(age)}s` };
  return { state: "held", info };
}

/** A lock file's content, or null when it is empty or damaged (which counts as no lock). */
export function parseLock(text: string): LockInfo | null {
  try {
    const v = JSON.parse(text) as Partial<LockInfo>;
    if (Number.isInteger(v.pid) && v.pid! > 0 && typeof v.startedAt === "string" && typeof v.heartbeatAt === "string") return v as LockInfo;
  } catch {
    /* fall through */
  }
  return null;
}

export const renderLock = (info: LockInfo) => JSON.stringify(info) + "\n";
