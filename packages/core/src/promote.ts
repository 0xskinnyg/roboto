/** Roboto updating itself: which merges are worth a restart, and what a supervisor does when the child stops. Pure. */

/** The supervisor restarts the child at once when it exits with this code (BSD EX_TEMPFAIL): "I promoted a new version". */
export const RESTART_EXIT = 75;
/** The child ran, did not crash, and needs a person (a hard stop). The supervisor waits before trying again. */
export const NEEDS_PERSON_EXIT = 1;
export const HEALTHY_AFTER_MS = 120_000;
export const QUICK_CRASH_MS = 90_000;

const CODE = [/^apps\//, /^packages\//, /^agents\//, /^package\.json$/, /^pnpm-lock\.yaml$/, /^pnpm-workspace\.yaml$/, /^tsconfig[^/]*\.json$/];

/** A merge that changed code Roboto runs. Backlog, docs and README changes do not need a new version. */
export function needsPromotion(files: readonly string[]): boolean {
  return files.some((f) => CODE.some((r) => r.test(f.replace(/^\.\//, ""))) && !/^(apps|packages)\/[^/]+\/(test|tests)\//.test(f));
}

export interface ChildExit {
  code: number | null;
  /** How long the child ran before it exited. */
  ranMs: number;
}

export interface SuperviseState {
  /** Crashes in a row that came soon after a start. */
  quickCrashes: number;
  /** A new version was switched in and has not run healthily yet. */
  unconfirmed: boolean;
  stopRequested: boolean;
}

export type Supervision =
  | { action: "stop"; why: string }
  | { action: "restart"; delayMs: number; why: string; quickCrashes: number }
  | { action: "rollback"; why: string };

const BACKOFF_MS = 5_000;
const BACKOFF_MAX_MS = 300_000;
const NEEDS_PERSON_WAIT_MS = 600_000;

export function superviseDecision(exit: ChildExit, s: SuperviseState): Supervision {
  if (s.stopRequested) return { action: "stop", why: "a stop was asked for" };
  if (exit.code === 0) return { action: "stop", why: "Roboto stopped cleanly" };
  if (exit.code === RESTART_EXIT) return { action: "restart", delayMs: 0, why: "a new version was switched in", quickCrashes: 0 };
  if (exit.code === NEEDS_PERSON_EXIT) return { action: "restart", delayMs: NEEDS_PERSON_WAIT_MS, why: "Roboto stopped and needs a person; trying again in 10 minutes in case it was fixed", quickCrashes: 0 };
  const quick = exit.ranMs < QUICK_CRASH_MS;
  const crashes = quick ? s.quickCrashes + 1 : 1;
  if (s.unconfirmed && quick && crashes >= 2) return { action: "rollback", why: `the new version crashed ${crashes} times right after starting` };
  const delay = Math.min(BACKOFF_MAX_MS, BACKOFF_MS * 2 ** (crashes - 1));
  return { action: "restart", delayMs: delay, why: `crashed (${exit.code === null ? "signal" : `code ${exit.code}`}); restarting`, quickCrashes: crashes };
}

export interface StartMode {
  /** Which command was typed. Only `start` supervises; `run` is what the supervisor itself starts. */
  command: "run" | "start";
  /** The folder is Roboto's own clone. */
  self: boolean;
  once: boolean;
  fake: boolean;
  watching: boolean;
  attached: boolean;
  foreground: boolean;
  /** This process was itself started by a supervisor (ROBOTO_SUPERVISED=1). */
  alreadySupervised: boolean;
}

/**
 * Whether this process should become the supervisor that keeps Roboto running.
 * A supervisor starts `run`, never `start`, and nothing a supervisor started may supervise again,
 * or each one would start another without end.
 */
export const shouldSupervise = (m: StartMode): boolean =>
  m.command === "start" && m.self && m.foreground && !m.once && !m.fake && !m.watching && !m.attached && !m.alreadySupervised;
