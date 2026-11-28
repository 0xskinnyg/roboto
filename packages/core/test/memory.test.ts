import { describe, expect, it } from "vitest";
import { dreamDue, dreamPrompt, memoryBlock, parseMemory, validateMemory } from "../src/index.js";

const now = new Date("2026-11-28T12:00:00Z");
const base = { mergesSince: 0, activitySince: false, lastAt: new Date("2026-11-28T10:00:00Z"), now, everyMerges: 5, idleMinutes: 60 };

describe("dreamDue", () => {
  it("dreams after enough merges", () => expect(dreamDue({ ...base, mergesSince: 5 })).toBe(true));
  it("does not dream on too few merges while busy", () => expect(dreamDue({ ...base, mergesSince: 2, activitySince: true, lastAt: new Date("2026-11-28T11:50:00Z") })).toBe(false));
  it("dreams when idle for long and something happened", () => expect(dreamDue({ ...base, activitySince: true })).toBe(true));
  it("does not dream when nothing happened", () => expect(dreamDue(base)).toBe(false));
  it("the first dream waits for enough merges, not for idleness", () => {
    expect(dreamDue({ ...base, lastAt: null, activitySince: true, mergesSince: 0 })).toBe(false);
    expect(dreamDue({ ...base, lastAt: null, activitySince: true, mergesSince: 1 })).toBe(false);
    expect(dreamDue({ ...base, lastAt: null, activitySince: true, mergesSince: 5 })).toBe(true);
  });
  it("count and idle can each be turned off", () => {
    expect(dreamDue({ ...base, mergesSince: 99, everyMerges: 0 })).toBe(false);
    expect(dreamDue({ ...base, activitySince: true, idleMinutes: 0 })).toBe(false);
  });
});

describe("memory text", () => {
  it("frames memory for agents and says nothing when empty", () => {
    expect(memoryBlock("  ")).toBe("");
    expect(memoryBlock("## Pitfalls\n- x")).toContain("## Pitfalls");
    expect(memoryBlock("a".repeat(5000), 100)).toContain("[memory cut]");
  });
  it("builds a prompt with the limit, the old memory and the notes", () => {
    const p = dreamPrompt({ memory: "## Old", runs: ["S1 merged"], notes: ["note text"], maxBytes: 3000 });
    expect(p).toContain("3000 bytes");
    expect(p).toContain("## Old");
    expect(p).toContain("S1 merged");
    expect(p).toContain("note text");
  });
  it("takes the text after MEMORY:", () => {
    expect(parseMemory("MEMORY:\n## A\n- b")).toBe("## A\n- b");
    expect(parseMemory("## A")).toBe("## A");
    expect(parseMemory(null)).toBeNull();
    expect(parseMemory("MEMORY:\n   ")).toBeNull();
  });
});

describe("validateMemory", () => {
  it("accepts short markdown with headings", () => expect(validateMemory("## Pitfalls\n- a", 1000)).toEqual({ ok: true, text: "## Pitfalls\n- a\n" }));
  it("rejects empty, long and headingless text", () => {
    expect(validateMemory("  ", 1000)).toMatchObject({ ok: false, reason: "empty" });
    expect(validateMemory("## a\n" + "x".repeat(2000), 1000)).toMatchObject({ ok: false });
    expect(validateMemory("just words", 1000)).toMatchObject({ ok: false, reason: "no headings" });
  });
  it("rejects secrets of several kinds", () => {
    for (const s of ["sk-ant-api03-abcdefghijklmnop", "ghp_" + "a".repeat(30), "AKIAABCDEFGHIJKLMNOP", "-----BEGIN RSA PRIVATE KEY-----", "token = abcdefgh12345"]) {
      expect(validateMemory(`## A\n${s}`, 1000)).toMatchObject({ ok: false, reason: "looks like it contains a secret" });
    }
  });
  it("counts bytes, not characters", () => expect(validateMemory("## é\n" + "é".repeat(400), 500)).toMatchObject({ ok: false }));
});
