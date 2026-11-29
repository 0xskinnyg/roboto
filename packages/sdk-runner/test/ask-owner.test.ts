import { describe, expect, it } from "vitest";
import { NO_ANSWER, askOwner, type AskOwnerDeps, type OwnerAnswer } from "../src/index.js";

function fake(answerAt?: { ms: number; answer: OwnerAnswer }, timeoutMs = 60_000) {
  let t = 0;
  const calls = { created: [] as [string, string[]][], notified: [] as string[] };
  const deps: AskOwnerDeps = {
    createDecision: (q, o) => (calls.created.push([q, o]), { id: "d1" }),
    notify: (id) => void calls.notified.push(id),
    readAnswer: () => (answerAt && t >= answerAt.ms ? answerAt.answer : undefined),
    now: () => t,
    sleep: async (ms) => void (t += ms),
    timeoutMs,
    pollMs: 1000,
  };
  return { deps, calls, clock: () => t };
}

describe("askOwner", () => {
  it("returns a chosen option", async () => {
    const f = fake({ ms: 3000, answer: { choice: "Yes" } });
    expect(await askOwner({ question: " Ship it? ", options: ["Yes", "No"] }, f.deps)).toBe("The owner chose: Yes");
    expect(f.calls.created).toEqual([["Ship it?", ["Yes", "No"]]]);
    expect(f.clock()).toBe(3000);
  });

  it("returns free text", async () => {
    const f = fake({ ms: 0, answer: { text: "do it by hand" } });
    expect(await askOwner({ question: "How?" }, f.deps)).toBe("The owner says: do it by hand");
  });

  it("times out with the safe message, not before the deadline", async () => {
    const f = fake(undefined, 5500);
    expect(await askOwner({ question: "How?" }, f.deps)).toBe(NO_ANSWER);
    expect(f.clock()).toBe(5500);
  });

  it("an answer that arrives after the timeout is not waited for", async () => {
    const f = fake({ ms: 10_000, answer: { choice: "Yes" } }, 5000);
    expect(await askOwner({ question: "Q?" }, f.deps)).toBe(NO_ANSWER);
  });

  it("refuses an empty question without creating a decision", async () => {
    const f = fake();
    expect(await askOwner({ question: "   " }, f.deps)).toMatch(/needs a question/);
    expect(f.calls.created).toEqual([]);
    expect(f.calls.notified).toEqual([]);
  });

  it("notifies exactly once, however long it waits", async () => {
    const f = fake({ ms: 20_000, answer: { choice: "A" } });
    await askOwner({ question: "Q?", options: ["A"] }, f.deps);
    expect(f.calls.notified).toEqual(["d1"]);
  });
});
