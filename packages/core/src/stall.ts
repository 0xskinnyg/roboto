export interface RunSummary {
  taskKey: string;
  merged: boolean;
}

/**
 * Stalled when the last `limit` runs all ended without a merge.
 * `runs` are newest first.
 */
export function isStalled(runs: readonly RunSummary[], limit: number): boolean {
  if (!Number.isFinite(limit) || limit < 1 || runs.length < limit) return false;
  const last = runs.slice(0, limit);
  return last.every((r) => !r.merged);
}

export interface RunRecord {
  at: string;
  taskKey: string;
  merged: boolean;
  kind: "idle" | "merged" | "stopped";
  code?: string;
}

/** Stop codes that are not an attempt at the task: an earlier stall, the owner's pause, and the wait for the daily budget. */
const NOT_AN_ATTEMPT: readonly string[] = ["stall", "paused", "budget_day"];

/**
 * The runs that count towards a stall, newest first, at most `limit` of them.
 * An idle run (nothing to do) is not a failure, an earlier stall stop, a pause and a daily-budget wait are not attempts, and runs from before this
 * start do not count: a restart is a fresh chance, otherwise a stall could never be left once it began.
 */
export function stallWindow(runsNewestFirst: readonly RunRecord[], sinceIso: string, limit: number): RunSummary[] {
  return runsNewestFirst
    .filter((r) => r.at >= sinceIso && r.kind !== "idle" && !(r.code !== undefined && NOT_AN_ATTEMPT.includes(r.code)))
    .slice(0, Number.isFinite(limit) ? Math.max(limit, 0) : 0)
    .map((r) => ({ taskKey: r.taskKey, merged: r.merged }));
}
