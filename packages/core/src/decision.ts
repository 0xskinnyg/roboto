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

/** The owner's input did not match any choice. */
export class AnswerError extends Error {
  override name = "AnswerError";
}

export interface Answer {
  option: DecisionOption;
  /** Free text for Other. Absent when a numbered choice was picked. */
  text?: string;
}

/** The choices a person picks by number. Other is not among them: it is `0`. */
export function numbered(d: Decision): DecisionOption[] {
  return d.options.filter((o) => o.action !== "other");
}

/** The question as a short numbered menu, ending with Other as 0, and the command that answers it. */
export function formatDecision(d: Decision): string {
  const lines = [d.question, ...numbered(d).map((o, i) => `  ${i + 1}) ${o.label}`), "  0) Other: type a message to Roboto"];
  lines.push(`Answer with: roboto decide ${d.id} <number>   or   roboto decide ${d.id} "your message"`);
  return lines.join("\n");
}

/**
 * Read what the owner typed. A number, alone or followed by one "." or ")", picks that choice. `0`, or any text that is not a number, is Other:
 * `0 do it by hand` and `do it by hand` both send "do it by hand" to Roboto. A bare `0` has no message and is refused.
 */
export function applyAnswer(d: Decision, input: string): Answer {
  const raw = input.trim();
  const other = d.options.find((o) => o.action === "other");
  if (!raw) throw new AnswerError("Type a number or a message.");
  const digits = /^(\d+)[.)]?$/.exec(raw)?.[1];
  if (digits !== undefined) {
    const n = Number(digits);
    if (n === 0) throw new AnswerError("Type a message after 0, for example: 0 do it by hand");
    const option = numbered(d)[n - 1];
    if (!option) throw new AnswerError(`${digits} is not one of the choices (1 to ${numbered(d).length}, or 0 and a message).`);
    return { option };
  }
  if (!other) throw new AnswerError("This question takes only the numbered choices.");
  const text = raw.replace(/^0\s+/, "").trim();
  return { option: other, text };
}

/** The longest message `discordBody` posts whole, in UTF-16 units. */
const DISCORD_LIMIT = 1900;
/** What the question keeps, at least, when long labels compete with it for room. */
const QUESTION_FLOOR = 600;

/** `text` in at most `max` units, ending in "…" when cut. Splits no surrogate pair and leaves no code fence open. */
function shorten(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = (n: number) => text.slice(0, Math.max(n, 0)).replace(/[\ud800-\udbff]$/, "");
  const open = (s: string) => (s.split("```").length - 1) % 2 === 1;
  const cut = head(max - 1);
  if (!open(cut)) return `${cut}…`;
  const shorter = head(max - 5);
  return open(shorter) ? `${shorter}…\n\`\`\`` : `${shorter}…`;
}

/**
 * An open question as a Discord message: numbered choices, and how to answer by replying to it.
 * A message too long for Discord has its question, and if need be its long labels, cut so the choices survive.
 */
export function formatDiscordDecision(d: Decision): string {
  const labels = numbered(d).map((o) => o.label);
  const render = (question: string, shown: string[], notice: string[]) =>
    [
      `**${question}**`,
      ...notice,
      ...shown.map((label, i) => `${i + 1}) ${label}`),
      "0) Other: type a message to Roboto",
      "",
      "Reply to this message with a number, or with any text for Other.",
    ].join("\n");
  const full = render(d.question, labels, []);
  if (full.length <= DISCORD_LIMIT) return full;

  const notice = [`(Shortened. Full text: \`roboto decide ${d.id}\`)`];
  const room = DISCORD_LIMIT - render("", labels.map(() => ""), notice).length;
  const forLabels = room - Math.min(d.question.length, QUESTION_FLOOR);
  const total = (cap: number) => labels.reduce((sum, l) => sum + Math.min(l.length, cap), 0);
  let cap = Math.max(0, ...labels.map((l) => l.length));
  while (cap > 1 && total(cap) > forLabels) cap--;
  const shown = labels.map((l) => shorten(l, cap));
  const used = shown.reduce((sum, l) => sum + l.length, 0);
  return render(shorten(d.question, room - used), shown, notice);
}
