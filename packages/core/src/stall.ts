export interface RunSummary {
  taskKey: string;
  merged: boolean;
}

/**
 * Stalled when the last `limit` runs all ended without a merge.
 * `runs` are newest first.
 */
export function isStalled(runs: readonly RunSummary[], limit: number): boolean {
  if (limit < 1 || runs.length < limit) return false;
  const last = runs.slice(0, limit);
  return last.every((r) => !r.merged);
}
