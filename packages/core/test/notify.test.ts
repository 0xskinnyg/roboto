import { describe, expect, it } from "vitest";
import { FanOut, mergeInbox, messageFor, shouldSend, type Message, type RunOutcome } from "../src/index.js";

const stopped = (code: string, task?: string): RunOutcome => ({ kind: "stopped", code: code as never, message: "Msg.", task, costUsd: 0.5 });

describe("messageFor", () => {
  it("says nothing about an idle run", () => expect(messageFor({ kind: "idle", reason: "no tasks" }, "p")).toBeNull());
  it("reports a merge, and whether it was pushed", () => {
    const m = messageFor({ kind: "merged", task: "S1", sha: "abc", rounds: 2, pushed: false, pushError: "denied", costUsd: 1.234 }, "roboto")!;
    expect(m.event).toBe("merged");
    expect(m.title).toBe("roboto: merged S1");
    expect(m.body).toBe("S1 merged as abc after 2 rounds ($1.23), NOT pushed: denied.");
  });
  it("tells a human apart from the budget and from a plain stop", () => {
    expect(messageFor(stopped("human", "S2"), "p")).toMatchObject({ event: "human", title: "p: S2 needs you" });
    expect(messageFor(stopped("budget_day"), "p")).toMatchObject({ event: "budget", title: "p: hit the daily budget" });
    expect(messageFor(stopped("stall"), "p")).toMatchObject({ event: "stopped", title: "p: stopped (stall)" });
  });
  it("only sends the events asked for", () => {
    const m = messageFor(stopped("stall"), "p")!;
    expect(shouldSend(["merged"], m)).toBe(false);
    expect(shouldSend(["merged", "stopped"], m)).toBe(true);
  });
});

describe("FanOut", () => {
  const m: Message = { event: "merged", title: "t", body: "b", project: "p" };
  it("one channel failing does not stop the others, and the error is reported", async () => {
    const got: string[] = [];
    const errors: unknown[] = [];
    await new FanOut(
      [{ send: async () => { throw new Error("down"); } }, { send: async (x) => void got.push(x.title) }],
      (e) => errors.push(e),
    ).send(m);
    expect(got).toEqual(["t"]);
    expect(errors).toHaveLength(1);
  });
});

const BACKLOG = `# Backlog

## Next
- [x] S1 First
  Roboto: merged
- [!] S2 Second (after: S1)
  Roboto: stopped: review
  Body kept.
- [ ] ASK-3 Old ask
`;

describe("mergeInbox", () => {
  it("adds asks as ASK tasks, numbered after the highest, right after the last open ask", () => {
    const r = mergeInbox(BACKLOG, "fix the typo in README\n- add a --json flag\n\n");
    expect(r.added).toEqual(["ASK-4", "ASK-5"]);
    expect(r.text).toContain("- [ ] ASK-3 Old ask\n- [ ] ASK-4 fix the typo in README\n- [ ] ASK-5 add a --json flag\n");
  });
  it("with no open ask, an ask goes before the first open task", () => {
    const r = mergeInbox("- [x] S1 Done\n- [ ] S2 Next\n", "hello");
    expect(r.text).toBe("- [x] S1 Done\n- [ ] ASK-1 hello\n- [ ] S2 Next\n");
  });
  it("an ask cannot add a dependency or span lines", () => {
    const r = mergeInbox("- [ ] A x\n", "do it (after: A)   \t now");
    expect(r.text).toContain("ASK-1 do it (after - A) now");
    expect(parseDeps(r.text)).toEqual([]);
  });
  it("reopens a task and removes Roboto's notes, keeping the body", () => {
    const r = mergeInbox(BACKLOG, "@reopen S2");
    expect(r.reopened).toEqual(["S2"]);
    expect(r.text).toContain("- [ ] S2 Second (after: S1)\n  Body kept.");
    expect(r.text).not.toContain("stopped: review");
    expect(r.text).toContain("Roboto: merged"); // other tasks keep their notes
  });
  it("reports a reopen of a task that does not exist, and changes nothing for it", () => {
    const r = mergeInbox(BACKLOG, "@reopen NOPE");
    expect(r.unknown).toEqual(["NOPE"]);
    expect(r.text).toBe(BACKLOG);
  });
  it("appends when the backlog has no tasks yet, and does nothing for an empty inbox", () => {
    expect(mergeInbox("# Backlog\n", "hello").text).toBe("# Backlog\n- [ ] ASK-1 hello\n");
    expect(mergeInbox(BACKLOG, " \n\n").text).toBe(BACKLOG);
  });
  it("caps the title of a very long ask and keeps the rest", () => {
    const { text } = mergeInbox("", "x".repeat(2000));
    expect(text.split("\n")[0]!.length).toBeLessThan(600);
    expect(text.match(/x/g)).toHaveLength(2000);
  });
});

function parseDeps(text: string): string[] {
  return [...text.matchAll(/ASK-\d+ .*\(after:\s*([^)]*)\)/g)].map((m) => m[1]!);
}
