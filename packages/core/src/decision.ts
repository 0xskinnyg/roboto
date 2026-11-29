import type { Decision, DecisionAction, DecisionOption, StopCode } from "@roboto/shared";

/** A stop as the pipeline reports it. */
export interface DecisionStop {
  code: StopCode;
  message: string;
  task?: string;
}

/** What the caller knows that the stop does not. Core reads no clock and makes no ids. */
export interface DecisionContext {
  id: string;
  now: Date;
  /** `guard`: the exact path that was blocked, and the rule that blocked it. */
  blockedPath?: string;
  rule?: string;
  /** `review_block`: how many review rounds ran without approval. */
  rounds?: number;
  /** Budget stops: how much the owner could raise today's cap by (dollars). */
  raiseByUsd?: number;
  /** The run needs a signed-in provider (H5). Takes the place of the stop's own case. */
  authNeeded?: boolean;
}

const OTHER = "Other: type a message to Roboto";

function build(stop: DecisionStop, ctx: DecisionContext, question: string, choices: [string, DecisionAction][]): Decision {
  const all: [string, DecisionAction][] = [...choices, [OTHER, "other"]];
  const options: DecisionOption[] = all.map(([label, action], i) => ({ key: String(i + 1), label, action }));
  return {
    id: ctx.id,
    ...(stop.task !== undefined ? { task: stop.task } : {}),
    question,
    options,
    allowOther: true,
    status: "open",
    createdAt: ctx.now.toISOString(),
  };
}

/**
 * Turn a stop that needs a person into a request with clear choices.
 * Returns null for a stop nobody has to answer (Roboto restarts or waits on its own).
 */
export function decisionFor(stop: DecisionStop, ctx: DecisionContext): Decision | null {
  const on = stop.task ? ` on ${stop.task}` : "";
  if (ctx.authNeeded) {
    return build(stop, ctx, `Roboto needs you to sign in${on}. ${stop.message}`, [["I have signed in, retry", "retry_after_signin"]]);
  }
  switch (stop.code) {
    case "guard": {
      const what = ctx.blockedPath ? `blocked ${ctx.blockedPath}` : "blocked a change";
      const rule = ctx.rule ? ` by the rule ${ctx.rule}` : "";
      return build(stop, ctx, `A guard ${what}${rule}${on}. Roboto never edits protected files itself.`, [
        ["Show me the change to widen the scope", "show_scope_patch"],
        ["Skip this task", "skip"],
        ["Reword the task", "reword"],
      ]);
    }
    case "review_block": {
      const n = ctx.rounds !== undefined ? ` after ${ctx.rounds} round${ctx.rounds === 1 ? "" : "s"}` : "";
      return build(stop, ctx, `The reviewer did not approve${on}${n}.`, [
        ["Retry with the reviewer's feedback", "retry_with_feedback"],
        ["Skip", "skip"],
        ["Reword", "reword"],
      ]);
    }
    case "budget_day":
    case "budget_step": {
      const by = ctx.raiseByUsd !== undefined ? `$${ctx.raiseByUsd.toFixed(2)}` : "$X";
      return build(stop, ctx, stop.message, [
        [`Raise today's cap by ${by}`, "raise_cap"],
        ["Wait for 00:00 UTC", "wait_utc"],
      ]);
    }
    default:
      return null;
  }
}
