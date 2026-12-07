import { STOP_CODES, type StopCode } from "@roboto/shared";
import { describe, expect, it } from "vitest";
import { AnswerError, applyAnswer, decisionFor, formatDecision, formatDiscordDecision } from "../src/index.js";

const now = new Date("2026-11-28T12:00:00Z");
const stop = (code: StopCode, task: string | undefined = "H1") => ({ code, message: "Msg.", task });
const ctx = { id: "d1", now };
const actions = (d: { options: { action: string }[] }) => d.options.map((o) => o.action);

describe("decisionFor", () => {
  it("guard: shows the blocked path and the rule, and offers scope, skip, reword", () => {
    const d = decisionFor(stop("guard"), { ...ctx, blockedPath: "docs/DECISIONS.md", rule: "docs/**" })!;
    expect(d.question).toContain("docs/DECISIONS.md");
    expect(d.question).toContain("docs/**");
    expect(d.options.map((o) => o.label)).toEqual([
      "Show me the change to widen the scope",
      "Skip this task",
      "Reword the task",
      "Other: type a message to Roboto",
    ]);
    expect(actions(d)).toEqual(["show_scope_patch", "skip", "reword", "other"]);
    expect(d.options.map((o) => o.key)).toEqual(["1", "2", "3", "4"]);
  });
  it("review_block: retry with feedback, skip, reword", () => {
    const d = decisionFor(stop("review_block"), { ...ctx, rounds: 3 })!;
    expect(d.question).toContain("3 rounds");
    expect(d.options.map((o) => o.label)).toEqual(["Retry with the reviewer's feedback", "Skip", "Reword", "Other: type a message to Roboto"]);
    expect(actions(d)).toEqual(["retry_with_feedback", "skip", "reword", "other"]);
  });
  it.each(["budget_day", "budget_step"] as const)("%s: raise the cap or wait", (code) => {
    const d = decisionFor(stop(code), { ...ctx, raiseByUsd: 2 })!;
    expect(d.options[0]!.label).toBe("Raise today's cap by $2.00");
    expect(d.options[1]!.label).toBe("Wait for 00:00 UTC");
    expect(actions(d)).toEqual(["raise_cap", "wait_utc", "other"]);
  });
  it("auth needed: retry after sign-in", () => {
    const d = decisionFor(stop("sdk_error"), { ...ctx, authNeeded: true })!;
    expect(d.options.map((o) => o.label)).toEqual(["I have signed in, retry", "Other: type a message to Roboto"]);
    expect(actions(d)).toEqual(["retry_after_signin", "other"]);
  });
  it("every request is open, allows other, ends with Other, and carries id, task and time", () => {
    const cases = [
      decisionFor(stop("guard"), ctx),
      decisionFor(stop("review_block"), ctx),
      decisionFor(stop("budget_day"), ctx),
      decisionFor(stop("sdk_error"), { ...ctx, authNeeded: true }),
    ];
    for (const d of cases) {
      expect(d).toMatchObject({ id: "d1", task: "H1", status: "open", allowOther: true, createdAt: now.toISOString() });
      expect(d!.options.at(-1)).toMatchObject({ action: "other", label: "Other: type a message to Roboto" });
    }
  });
  it("leaves the task out when the stop names none", () => {
    expect("task" in decisionFor({ code: "guard", message: "Msg." }, ctx)!).toBe(false);
  });
  it("returns null for stops nobody has to answer", () => {
    const needing = new Set<StopCode>(["guard", "review_block", "budget_day", "budget_step"]);
    for (const code of STOP_CODES.filter((c) => !needing.has(c))) expect(decisionFor(stop(code), ctx)).toBeNull();
  });
});

describe("formatDecision and applyAnswer", () => {
  const d = decisionFor(stop("guard"), ctx)!;
  it("prints a numbered menu with Other as 0 and the answer command", () => {
    const t = formatDecision(d);
    expect(t).toContain("1) Show me the change");
    expect(t).toContain("3) Reword the task");
    expect(t).toContain("0) Other: type a message to Roboto");
    expect(t).not.toContain("4)");
    expect(t).toContain("roboto decide d1 <number>");
  });
  it("maps a number to its choice", () => {
    expect(applyAnswer(d, " 2 ").option.action).toBe("skip");
  });
  it.each(["2)", "2.", " 2) "])("maps '%s' to choice 2", (input) => {
    expect(applyAnswer(d, input)).toEqual({ option: d.options[1] });
  });
  it("refuses a punctuated 0 and an out-of-range number", () => {
    expect(() => applyAnswer(d, "0)")).toThrow("Type a message after 0");
    expect(() => applyAnswer(d, "9.")).toThrow("9 is not one of the choices");
  });
  it.each(["1.5", "2 retries are enough", "2.)", "2 )"])("keeps '%s' as free text", (input) => {
    expect(applyAnswer(d, input)).toMatchObject({ option: { action: "other" }, text: input });
  });
  it("sends free text, with or without a leading 0, to Other", () => {
    expect(applyAnswer(d, "0 do it by hand")).toMatchObject({ option: { action: "other" }, text: "do it by hand" });
    expect(applyAnswer(d, "do it by hand").text).toBe("do it by hand");
  });
  it("refuses an unknown number, a bare 0 and empty input", () => {
    expect(() => applyAnswer(d, "9")).toThrow(AnswerError);
    expect(() => applyAnswer(d, "0")).toThrow(AnswerError);
    expect(() => applyAnswer(d, "  ")).toThrow(AnswerError);
  });
});

describe("formatDiscordDecision", () => {
  it("lists the numbered choices and says how to reply", () => {
    const t = formatDiscordDecision(decisionFor(stop("guard"), ctx)!);
    expect(t).toContain("1) Show me the change");
    expect(t).toContain("3) Reword the task");
    expect(t).toContain("0) Other");
    expect(t).toContain("Reply to this message with a number, or with any text for Other.");
    expect(t).not.toContain("roboto decide");
  });
});

describe("formatDiscordDecision, long decisions", () => {
  const base = decisionFor(stop("guard"), ctx)!;
  const make = (question: string, labels: string[]) => ({
    ...base,
    question,
    options: [
      ...labels.map((label, i) => ({ key: String(i + 1), label, action: "skip" as const })),
      { key: String(labels.length + 1), label: "Other: type a message to Roboto", action: "other" as const },
    ],
  });
  const reply = "Reply to this message with a number, or with any text for Other.";
  const loneSurrogate = /\p{Surrogate}/u;
  const check = (question: string, labels: string[]) => {
    const t = formatDiscordDecision(make(question, labels));
    expect(t.length).toBeLessThanOrEqual(1900);
    labels.forEach((l, i) => expect(t).toContain(`\n${i + 1}) ${l.slice(0, 5)}`));
    expect(t).toContain("\n0) Other: type a message to Roboto\n");
    expect(t.endsWith(reply)).toBe(true);
    expect(t).toContain("roboto decide d1");
    expect(t).toContain("…");
    expect(t).not.toMatch(loneSurrogate);
    return t;
  };

  it("cuts a 5000-character question and keeps the choices", () => {
    const t = check("q".repeat(5000), ["Alpha choice", "Bravo choice"]);
    expect(t).toContain("1) Alpha choice\n2) Bravo choice\n");
    expect(t).toContain("q…**\n");
    expect(t.length).toBe(1900);
  });
  it("cuts long labels and leaves a short question and short labels whole", () => {
    const t = check("Which one?", ["a".repeat(3000), "Short", "c".repeat(3000)]);
    expect(t).toContain("**Which one?**");
    expect(t).toContain("2) Short\n");
  });
  it("cuts a long question and long labels together, keeping some of the question", () => {
    const t = check("q".repeat(5000), Array.from({ length: 9 }, () => "label".repeat(200)));
    expect(t).toContain("q".repeat(500));
  });
  it.each(["", "x"])("splits no surrogate pair in the question or a label (offset '%s')", (pad) => {
    check(pad + "😀".repeat(3000), ["Yes", "No"]);
    check("Which?", [pad + "😀".repeat(2000), pad + "😀".repeat(2000)]);
  });
  it("closes a code fence the cut left open", () => {
    const t = check("```\n" + "q".repeat(5000), ["Yes", "No"]);
    expect(t).toContain("…\n```**\n");
    expect(check("Which?", ["```" + "a".repeat(3000)])).toContain("…\n```\n0)");
  });
  it("leaves a message of exactly 1900 characters, and a short one, unchanged", () => {
    const exact = (q: string) => `**${q}**\n1) Yes\n0) Other: type a message to Roboto\n\n${reply}`;
    const q = "q".repeat(1900 - exact("").length);
    expect(formatDiscordDecision(make(q, ["Yes"]))).toBe(exact(q));
    expect(formatDiscordDecision(make("Go?", ["Yes"]))).toBe(exact("Go?"));
    check(`${q}q`, ["Yes"]);
  });
});
