import { describe, expect, it } from "vitest";
import { mergeInbox, parseBacklog, setStatus } from "../src/index.js";

const BACKLOG = "- [x] S1 Done\n- [ ] S2 Next\n";

describe("mergeInbox is safe to repeat", () => {
  it("merging the same inbox text twice adds each task once", () => {
    const inbox = "fix the typo\n- add a flag\n";
    const first = mergeInbox(BACKLOG, inbox);
    const second = mergeInbox(first.text, inbox);
    expect(first.added).toEqual(["ASK-1", "ASK-2"]);
    expect(second.added).toEqual([]);
    expect(second.text).toBe(first.text);
  });
  it("a new line with different text is still added", () => {
    const first = mergeInbox(BACKLOG, "fix the typo");
    const second = mergeInbox(first.text, "fix the typo\nsomething else");
    expect(second.added).toEqual(["ASK-2"]);
    expect(second.text).toContain("- [ ] ASK-2 something else");
  });
  it("an @reopen line is not affected by the check", () => {
    const first = mergeInbox("- [x] S1 Done\n", "@reopen S1");
    expect(first.reopened).toEqual(["S1"]);
    const again = mergeInbox(first.text, "@reopen S1");
    expect(again.reopened).toEqual(["S1"]);
    expect(again.text).toBe(first.text);
  });
  it("a done ASK task does not block asking the same text again", () => {
    const r = mergeInbox("- [x] ASK-1 fix the typo\n- [ ] S2 Next\n", "fix the typo");
    expect(r.added).toEqual(["ASK-2"]);
  });
});

describe("mergeInbox keeps all of a long request", () => {
  /** Exactly `n` characters of distinct words. */
  const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(" ").slice(0, n).replace(/ $/, "x");
  const asks = (text: string) => parseBacklog(text).filter((t) => t.key.startsWith("ASK-"));
  /** The request as read back from a task: "… x" follows a space, "…x" continues a word. */
  const recover = (t: { title: string; body: string }) =>
    t.title + t.body.split("\n").filter((l) => l.startsWith("…")).map((l) => l.slice(1)).join("");

  it("recovers a 1500-character request from the title and description", () => {
    const long = words(1500);
    const [task, ...others] = asks(mergeInbox(BACKLOG, long).text);
    expect(others).toEqual([]);
    expect(long).toHaveLength(1500);
    expect(task!.title.length).toBeLessThanOrEqual(500);
    expect(recover(task!)).toBe(long);
  });
  it("loses nothing in a word longer than the limit and keeps surrogate pairs whole", () => {
    const long = "a" + "😀".repeat(700);
    const [task] = asks(mergeInbox(BACKLOG, long).text);
    expect(recover(task!)).toBe(long);
    for (const line of [task!.title, ...task!.body.split("\n")]) expect(line).not.toMatch(/\p{Surrogate}/u);
  });
  it("a request of 500 characters stays a single line", () => {
    const ask = words(500);
    expect(mergeInbox("", ask).text).toBe(`- [ ] ASK-1 ${ask}\n`);
  });
  it.each([
    ["LF", BACKLOG],
    ["CRLF", BACKLOG.replace(/\n/g, "\r\n")],
  ])("adds nothing when the same long line comes back (%s), also with notes under the task", (_, backlog) => {
    const long = words(1500);
    const first = mergeInbox(backlog, long);
    expect(mergeInbox(first.text, long).added).toEqual([]);
    const noted = setStatus(first.text, "ASK-1", "open", "tried once");
    expect(mergeInbox(noted, long).added).toEqual([]);
    const appended = first.text.replace(/(\r?\n)- \[ \] S2/, "$1  a note from a person$&");
    expect(appended).not.toBe(first.text);
    expect(mergeInbox(appended, long).added).toEqual([]);
  });
  it("adds both of two long requests that differ only after character 500", () => {
    const one = `${words(600)} one`;
    const two = `${words(600)} two`;
    expect(mergeInbox(BACKLOG, `${one}\n${two}`).added).toEqual(["ASK-1", "ASK-2"]);
    const second = mergeInbox(mergeInbox(BACKLOG, one).text, two);
    expect(second.added).toEqual(["ASK-2"]);
    expect(asks(second.text).map(recover)).toEqual([one, two]);
  });
  it("does not take a short request for a long task with the same title", () => {
    const first = mergeInbox(BACKLOG, words(1500));
    expect(mergeInbox(first.text, asks(first.text)[0]!.title).added).toEqual(["ASK-2"]);
  });
  it("still sees a repeated short request when its task has notes", () => {
    const first = mergeInbox(BACKLOG, "fix the typo");
    const noted = setStatus(first.text, "ASK-1", "open", "tried once");
    expect(mergeInbox(noted, "fix the typo").added).toEqual([]);
  });
  it("the extra text creates no task and no dependency", () => {
    const long = `${"x".repeat(500)} - [ ] X-1 sneaky (after: S2) ${"y".repeat(480)} (AFTER: S1)`;
    const tasks = parseBacklog(mergeInbox(BACKLOG, long).text);
    expect(tasks.map((t) => t.key)).toEqual(["S1", "ASK-1", "S2"]);
    expect(tasks.flatMap((t) => t.deps)).toEqual([]);
  });
  it("keeps text that starts with Roboto: at a cut through @reopen", () => {
    const long = `${"x".repeat(500)} Roboto: keep this`;
    const stopped = setStatus(mergeInbox(BACKLOG, long).text, "ASK-1", "human", "needs help");
    const [task] = asks(mergeInbox(stopped, "@reopen ASK-1").text);
    expect(task!.body).not.toContain("needs help");
    expect(recover(task!)).toBe(long);
  });
});
