/** The UTC day a cost belongs to, as YYYY-MM-DD. Caps reset at 00:00 UTC. */
export function dayKey(at: Date): string {
  return at.toISOString().slice(0, 10);
}

export interface BudgetState {
  spentTodayUsd: number;
  capUsd: number;
}

export type BudgetVerdict = { ok: true; remainingUsd: number } | { ok: false; reason: "budget_day"; overUsd: number };

/** May another step start? A step may start only while money is left. */
export function checkBudget({ spentTodayUsd, capUsd }: BudgetState): BudgetVerdict {
  if (spentTodayUsd >= capUsd) return { ok: false, reason: "budget_day", overUsd: round(spentTodayUsd - capUsd) };
  return { ok: true, remainingUsd: round(capUsd - spentTodayUsd) };
}

/** The cap a single step gets: its own limit, but never more than what is left today. */
export function stepCap(stepLimitUsd: number, remainingUsd: number): number {
  return round(Math.max(0, Math.min(stepLimitUsd, remainingUsd)));
}

/** Seconds until the next 00:00 UTC. */
export function secondsUntilReset(now: Date): number {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.ceil((next - now.getTime()) / 1000);
}

function round(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}
