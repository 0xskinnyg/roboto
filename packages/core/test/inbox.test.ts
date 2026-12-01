import { describe, expect, it } from "vitest";
import { mergeInbox } from "../src/index.js";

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
