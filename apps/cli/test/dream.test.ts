import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FakeAgent } from "@roboto/core";
import { parseConfig } from "@roboto/shared";
import { maybeDream, noteMerge, pruneNotes, readDreamState, readMemory, withMemory, writeDreamState } from "../src/dream.js";
import { FileStore } from "../src/store.js";

const cfg = (extra = "") => parseConfig(extra === "" ? "" : extra);
const NOW = new Date("2026-11-28T12:00:00Z");
const proj = () => mkdtempSync(join(tmpdir(), "roboto-dream-"));
const say = (text: string) => new FakeAgent([{ type: "assistant.text", text }]);
const GOOD = "MEMORY:\n## Conventions\n- tests first\n## Pitfalls\n- none yet";

const merges = (dir: string, n: number) => {
  const s = new FileStore(dir);
  for (let i = 0; i < n; i++) { s.appendRun({ at: "2026-11-28T11:00:00Z", taskKey: `T${i}`, merged: true, kind: "merged" }); noteMerge(dir); }
};

describe("the dream worker", () => {
  it("does nothing until enough tasks merged", async () => {
    const dir = proj();
    merges(dir, 2);
    writeDreamState(dir, { mergesSince: 2, lastAt: "2026-11-28T11:50:00.000Z" });
    const a = say(GOOD);
    expect(await maybeDream({ dir, cfg: cfg(), runner: a, now: () => NOW })).toEqual({ kind: "skipped" });
    expect(a.requests).toHaveLength(0);
  });

  it("writes the memory after enough merges, resets the counter and records the cost", async () => {
    const dir = proj();
    merges(dir, 5);
    const r = await maybeDream({ dir, cfg: cfg(), runner: say(GOOD), now: () => NOW });
    expect(r).toMatchObject({ kind: "dreamed" });
    expect(readMemory(dir)).toContain("## Pitfalls");
    expect(readDreamState(dir)).toEqual({ mergesSince: 0, lastAt: NOW.toISOString() });
    expect(new FileStore(dir).ledger().some((l) => l.role === "dreamer")).toBe(true);
  });

  it("keeps the old memory when the answer is bad, a secret or has no heading", async () => {
    for (const bad of ["MEMORY:\njust words", "MEMORY:\n## A\nkey sk-abcdefghijklmnopqrstuvwx", "no memory", "MEMORY:\n"]) {
      const dir = proj();
      mkdirSync(join(dir, ".roboto"), { recursive: true });
      writeFileSync(join(dir, ".roboto", "memory.md"), "## Old\n- keep\n");
      merges(dir, 5);
      const r = await maybeDream({ dir, cfg: cfg(), runner: say(bad), now: () => NOW });
      expect(r.kind).toBe("rejected");
      expect(readMemory(dir)).toBe("## Old\n- keep\n");
      expect(readDreamState(dir).mergesSince).toBe(0);
    }
  });

  it("rejects an answer over the size limit", async () => {
    const dir = proj();
    merges(dir, 5);
    const r = await maybeDream({ dir, cfg: cfg("[dream]\nmemory_max_bytes = 500\n"), runner: say("MEMORY:\n## A\n" + "x".repeat(900)), now: () => NOW });
    expect(r).toMatchObject({ kind: "rejected" });
    expect(readMemory(dir)).toBe("");
  });

  it("is off when disabled, unless forced", async () => {
    const dir = proj();
    merges(dir, 9);
    const c = cfg("[dream]\nenabled = false\n");
    expect(await maybeDream({ dir, cfg: c, runner: say(GOOD), now: () => NOW })).toEqual({ kind: "skipped" });
    expect((await maybeDream({ dir, cfg: c, runner: say(GOOD), now: () => NOW, force: true })).kind).toBe("dreamed");
  });

  it("does not dream when the daily budget is spent", async () => {
    const dir = proj();
    merges(dir, 5);
    new FileStore(dir).appendLedger({ at: NOW.toISOString(), stepId: "x", role: "executor", provider: "claude", model: "m", outcome: "success", costUsd: 999 });
    expect(await maybeDream({ dir, cfg: cfg(), runner: say(GOOD), now: () => NOW })).toEqual({ kind: "skipped" });
  });

  const spend = (dir: string, costUsd: number) =>
    new FileStore(dir).appendLedger({ at: NOW.toISOString(), stepId: "x", role: "executor", provider: "claude", model: "m", outcome: "success", costUsd });
  const capped = (global: number | undefined) => {
    const c = cfg();
    return { ...c, budget: { ...c.budget, daily_usd: 100, global_daily_usd: global as number } };
  };

  it("does not dream when others' spend reaches the machine cap", async () => {
    const dir = proj();
    merges(dir, 5);
    const before = readDreamState(dir);
    const a = say(GOOD);
    expect(await maybeDream({ dir, cfg: capped(8), runner: a, now: () => NOW, othersSpentToday: () => 8 })).toEqual({ kind: "skipped" });
    expect(a.requests).toHaveLength(0);
    expect(readDreamState(dir)).toEqual(before);
  });

  it("adds its own spend to others' spend for the machine cap", async () => {
    const dir = proj();
    merges(dir, 5);
    spend(dir, 5);
    const a = say(GOOD);
    expect(await maybeDream({ dir, cfg: capped(8), runner: a, now: () => NOW, othersSpentToday: () => 3 })).toEqual({ kind: "skipped" });
    expect(a.requests).toHaveLength(0);
  });

  it("limits the step to what remains of the machine cap", async () => {
    const dir = proj();
    merges(dir, 5);
    spend(dir, 1);
    const a = say(GOOD);
    await maybeDream({ dir, cfg: capped(8), runner: a, now: () => NOW, othersSpentToday: () => 6.99 });
    expect(a.requests[0]!.maxBudgetUsd).toBe(0.01);
  });

  it("has no machine cap when it is 0 or unset", async () => {
    for (const global of [0, undefined]) {
      const dir = proj();
      merges(dir, 5);
      const r = await maybeDream({ dir, cfg: capped(global), runner: say(GOOD), now: () => NOW, othersSpentToday: () => 999 });
      expect(r.kind).toBe("dreamed");
    }
  });

  it("a failed dream step changes nothing", async () => {
    const dir = proj();
    merges(dir, 5);
    const r = await maybeDream({ dir, cfg: cfg(), runner: new FakeAgent([], { outcome: "error_max_turns" as never }), now: () => NOW });
    expect(r.kind).toBe("rejected");
    expect(readMemory(dir)).toBe("");
  });
});

describe("readDreamState counter", () => {
  const withRaw = (raw: string) => {
    const dir = proj();
    mkdirSync(join(dir, ".roboto"), { recursive: true });
    writeFileSync(join(dir, ".roboto", "dream.json"), raw);
    return dir;
  };
  for (const raw of ["-3", '"abc"', "1e999", "2.5", "null", "true", '"3"', "[3]", '""']) {
    it(`uses 0 for mergesSince ${raw}`, () => {
      expect(readDreamState(withRaw(`{"mergesSince":${raw},"lastAt":null}`)).mergesSince).toBe(0);
    });
  }
  it("keeps a valid integer", () => {
    expect(readDreamState(withRaw('{"mergesSince":4,"lastAt":null}')).mergesSince).toBe(4);
  });
});

describe("pruneNotes", () => {
  it("keeps the newest notes", () => {
    const dir = proj();
    const nd = join(dir, ".roboto", "notes");
    mkdirSync(nd, { recursive: true });
    for (let i = 0; i < 12; i++) writeFileSync(join(nd, `2026-11-${String(10 + i)}T00-00-00-001.md`), "x");
    expect(pruneNotes(dir, 5)).toBe(7);
    expect(readdirSync(nd)).toHaveLength(5);
    expect(existsSync(join(nd, "2026-11-21T00-00-00-001.md"))).toBe(true);
  });

  it("skips a note that cannot be removed and counts only the removed ones", () => {
    const dir = proj();
    const nd = join(dir, ".roboto", "notes");
    mkdirSync(nd, { recursive: true });
    const stuck = join(nd, "2026-11-09T00-00-00-001.md");
    mkdirSync(stuck);
    writeFileSync(join(stuck, "inner"), "x");
    for (let i = 0; i < 12; i++) writeFileSync(join(nd, `2026-11-${String(10 + i)}T00-00-00-001.md`), "x");
    // 13 names, keep 5: 8 are old, one of them cannot be unlinked
    let n = -1;
    expect(() => { n = pruneNotes(dir, 5); }).not.toThrow();
    expect(n).toBe(7);
    expect(existsSync(stuck)).toBe(true);
    expect(readdirSync(nd)).toHaveLength(6);
    expect(existsSync(join(nd, "2026-11-21T00-00-00-001.md"))).toBe(true);
  });
});

describe("maybeDream pruning", () => {
  const name = (i: number) => `2026-11-01T00-00-00-${String(i).padStart(3, "0")}.md`;
  const seeded = () => {
    const dir = proj();
    const nd = join(dir, ".roboto", "notes");
    mkdirSync(nd, { recursive: true });
    for (let i = 0; i < 210; i++) writeFileSync(join(nd, name(i)), `note number ${i}.`);
    return { dir, nd };
  };
  const newest = Array.from({ length: 200 }, (_, i) => name(i + 10));
  const left = (nd: string) => readdirSync(nd).sort();

  it("prunes when dreaming is disabled", async () => {
    const { dir, nd } = seeded();
    const a = say(GOOD);
    expect(await maybeDream({ dir, cfg: cfg("[dream]\nenabled = false\n"), runner: a, now: () => NOW })).toEqual({ kind: "skipped" });
    expect(a.requests).toHaveLength(0);
    expect(left(nd)).toEqual(newest);
  });

  it("prunes after a rejected dream", async () => {
    const { dir, nd } = seeded();
    merges(dir, 5);
    const r = await maybeDream({ dir, cfg: cfg(), runner: say("no memory"), now: () => NOW });
    expect(r.kind).toBe("rejected");
    expect(left(nd)).toEqual(newest);
  });

  it("prunes when the dream is not due", async () => {
    const { dir, nd } = seeded();
    const a = say(GOOD);
    expect(await maybeDream({ dir, cfg: cfg(), runner: a, now: () => NOW })).toEqual({ kind: "skipped" });
    expect(a.requests).toHaveLength(0);
    expect(left(nd)).toEqual(newest);
  });

  it("prunes when the dream is skipped for budget", async () => {
    const { dir, nd } = seeded();
    merges(dir, 5);
    new FileStore(dir).appendLedger({ at: NOW.toISOString(), stepId: "x", role: "executor", provider: "claude", model: "m", outcome: "success", costUsd: 999 });
    const a = say(GOOD);
    expect(await maybeDream({ dir, cfg: cfg(), runner: a, now: () => NOW })).toEqual({ kind: "skipped" });
    expect(a.requests).toHaveLength(0);
    expect(left(nd)).toEqual(newest);
  });

  it("prunes when the dream throws, and keeps the original error", async () => {
    const { dir, nd } = seeded();
    merges(dir, 5);
    const othersSpentToday = () => { throw new Error("boom"); };
    await expect(maybeDream({ dir, cfg: cfg(), runner: say(GOOD), now: () => NOW, othersSpentToday })).rejects.toThrow("boom");
    expect(left(nd)).toEqual(newest);
  });

  it("does not fail when the notes cannot be listed", async () => {
    const dir = proj();
    mkdirSync(join(dir, ".roboto"), { recursive: true });
    writeFileSync(join(dir, ".roboto", "notes"), "not a folder");
    expect(await maybeDream({ dir, cfg: cfg("[dream]\nenabled = false\n"), runner: say(GOOD), now: () => NOW })).toEqual({ kind: "skipped" });
  });

  it("gives a running dream the newest notes, then prunes", async () => {
    const { dir, nd } = seeded();
    merges(dir, 5);
    const a = say(GOOD);
    expect((await maybeDream({ dir, cfg: cfg(), runner: a, now: () => NOW })).kind).toBe("dreamed");
    for (let i = 204; i < 210; i++) expect(a.requests[0]!.prompt).toContain(`note number ${i}.`);
    // the dream's own answer is saved as a note, and counts among the 200
    expect(left(nd)).toHaveLength(200);
    expect(left(nd).slice(0, 199)).toEqual(newest.slice(1));
  });
});

describe("withMemory", () => {
  const drain = async (r: FakeAgent, role: string, dir: string) => {
    const wrapped = withMemory(r, dir);
    const g = wrapped.run({ role, spec: {} as never, prompt: "DO IT", cwd: dir, maxBudgetUsd: 1 });
    for (let x = await g.next(); !x.done; x = await g.next());
    return r.requests[0]!.prompt;
  };
  it("prepends memory for the executor and not for the observer", async () => {
    const dir = proj();
    mkdirSync(join(dir, ".roboto"), { recursive: true });
    writeFileSync(join(dir, ".roboto", "memory.md"), "## Pitfalls\n- watch out\n");
    expect(await drain(new FakeAgent(), "executor", dir)).toMatch(/watch out[\s\S]*DO IT/);
    expect(await drain(new FakeAgent(), "observer", dir)).toBe("DO IT");
  });
  it("leaves prompts alone when there is no memory", async () => {
    expect(await drain(new FakeAgent(), "executor", proj())).toBe("DO IT");
  });
});
