import type { StopCode } from "@roboto/shared";

export interface StopInfo {
  code: StopCode;
  message: string;
  /** May the `ensure` watchdog restart a run that stopped this way? */
  autoRestart: boolean;
}

/** Every reason a run stops. SPEC.md section 5. */
export const STOPS: Readonly<Record<StopCode, StopInfo>> = {
  budget_step: { code: "budget_step", message: "A step reached its budget cap.", autoRestart: true },
  budget_day: { code: "budget_day", message: "The daily budget is spent. Waits for the next UTC day.", autoRestart: false },
  max_turns: { code: "max_turns", message: "A step ran out of turns.", autoRestart: true },
  guard: { code: "guard", message: "A guard blocked the same forbidden action twice.", autoRestart: false },
  stall: { code: "stall", message: "Several runs in a row produced no merge.", autoRestart: false },
  review_block: { code: "review_block", message: "The reviewer blocked the change. The task needs a human.", autoRestart: false },
  sdk_error: { code: "sdk_error", message: "The agent SDK failed (network, auth or execution).", autoRestart: true },
  crash: { code: "crash", message: "The worker died in the middle of a step.", autoRestart: true },
  paused: { code: "paused", message: "Paused by the owner.", autoRestart: false },
  dirty_tree: { code: "dirty_tree", message: "The working tree is not clean, or not on the base branch. Roboto will not merge into someone's unfinished work.", autoRestart: false },
  human: { code: "human", message: "The task needs a human decision.", autoRestart: false },
  bad_plan: { code: "bad_plan", message: "The planner's answer was not a usable plan, so the backlog was left alone.", autoRestart: true },
  timeout: { code: "timeout", message: "A step ran past its time limit and was aborted.", autoRestart: true },
  merge_conflict: { code: "merge_conflict", message: "The change no longer merges cleanly. The task will be tried again from the new base.", autoRestart: true },
};

export function canAutoRestart(code: StopCode): boolean {
  return STOPS[code].autoRestart;
}

export const MAX_AUTO_RESTARTS_PER_HOUR = 3;

/**
 * Should the watchdog restart a stopped project now?
 * `restartTimes` are the times of earlier automatic restarts of this project.
 */
export function ensureMayRestart(code: StopCode, restartTimes: readonly Date[], now: Date): boolean {
  if (!canAutoRestart(code)) return false;
  const hourAgo = now.getTime() - 3_600_000;
  const recent = restartTimes.filter((t) => t.getTime() > hourAgo).length;
  return recent < MAX_AUTO_RESTARTS_PER_HOUR;
}
