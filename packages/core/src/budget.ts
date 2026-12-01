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
export function checkBudget({ spentTodayUsd: spent, capUsd }: BudgetState): BudgetVerdict {
  // A damaged number must stop the step, never let it run uncapped. +Infinity as a cap is the one valid "no cap".
  if (!Number.isFinite(spent) || Number.isNaN(capUsd) || capUsd === -Infinity) return damaged();
  const spentTodayUsd = Math.max(0, spent);
  if (spentTodayUsd >= capUsd) return { ok: false, reason: "budget_day", overUsd: round(spentTodayUsd - capUsd) };
  return { ok: true, remainingUsd: round(capUsd - spentTodayUsd) };
}

/** The cap a single step gets: its own limit, but never more than what is left today. */
export function stepCap(stepLimitUsd: number, remainingUsd: number): number {
  if (Number.isNaN(stepLimitUsd) || Number.isNaN(remainingUsd)) return 0;
  return round(Math.max(0, Math.min(stepLimitUsd, remainingUsd)));
}

/** Seconds until the next 00:00 UTC. */
export function secondsUntilReset(now: Date): number {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.ceil((next - now.getTime()) / 1000);
}

/** What one instance on this machine says it has spent: its workspace path, its last heartbeat and today's spend. */
export interface MachineSpendEntry {
  path: string;
  heartbeat: string;
  spentUsd?: number;
}

/**
 * Today's (UTC) spend across the instances on this machine. An entry counts only when its last heartbeat is today,
 * since its spend is as of then. `exceptPath` leaves the caller out: it knows its own spend better than its file does.
 */
export function machineSpentToday(entries: readonly MachineSpendEntry[], now: Date, exceptPath?: string): number {
  const today = dayKey(now);
  let total = 0;
  for (const e of entries) {
    if (e.path === exceptPath) continue;
    const at = new Date(e.heartbeat);
    if (Number.isNaN(at.getTime()) || dayKey(at) !== today) continue;
    if (typeof e.spentUsd === "number" && Number.isFinite(e.spentUsd) && e.spentUsd > 0) total += e.spentUsd;
  }
  return round(total);
}

export interface MachineBudgetState extends BudgetState {
  /** What the other instances spent today. */
  othersSpentTodayUsd: number;
  /** The machine-wide cap; unset or 0 means none. */
  globalCapUsd?: number;
}

/** The project cap and the machine cap together: stops at whichever is reached first, and leaves what is left under both. */
export function checkBudgets(s: MachineBudgetState): BudgetVerdict {
  if (!Number.isFinite(s.othersSpentTodayUsd)) return damaged();
  if (s.globalCapUsd !== undefined && (Number.isNaN(s.globalCapUsd) || s.globalCapUsd === -Infinity)) return damaged();
  const project = checkBudget(s);
  if (!project.ok || !s.globalCapUsd || s.globalCapUsd <= 0) return project;
  const machine = checkBudget({
    spentTodayUsd: Math.max(0, s.spentTodayUsd) + Math.max(0, s.othersSpentTodayUsd),
    capUsd: s.globalCapUsd,
  });
  if (!machine.ok) return machine;
  return { ok: true, remainingUsd: Math.min(project.remainingUsd, machine.remainingUsd) };
}

function damaged(): BudgetVerdict {
  return { ok: false, reason: "budget_day", overUsd: 0 };
}

function round(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}
