import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { status } from "../src/status.js";
import { FileStore } from "../src/store.js";

const NOW = new Date("2026-11-28T12:00:00Z");
const good = (cost: number) => JSON.stringify({ at: "2026-11-28T10:00:00Z", day: "2026-11-28", stepId: "s", role: "executor", outcome: "ok", costUsd: cost });

const workspace = (lines: string[]) => {
  const dir = mkdtempSync(join(tmpdir(), "roboto-ledger-"));
  writeFileSync(join(dir, "roboto.toml"), "push_after_merge = false\n");
  mkdirSync(join(dir, ".roboto"), { recursive: true });
  writeFileSync(join(dir, ".roboto", "ledger.jsonl"), lines.join("\n") + "\n");
  return dir;
};

afterEach(() => vi.restoreAllMocks());

describe("a damaged ledger line", () => {
  it("is skipped: good lines around a truncated one still add up", () => {
    const warn = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const dir = workspace([good(0.25), good(9).slice(0, 30), good(0.5)]);
    const store = new FileStore(dir);
    expect(store.ledger()).toHaveLength(2);
    expect(store.skippedLedgerLines).toBe(1);
    expect(store.spentOn("2026-11-28")).toBe(0.75);
    expect(warn).toHaveBeenCalledTimes(1);
    store.ledger();
    expect(warn).toHaveBeenCalledTimes(1); // warns once
  });

  it("skips non-objects and lines without a numeric costUsd or a day", () => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const dir = workspace([
      good(1),
      "42",
      "null",
      "[1]",
      JSON.stringify({ day: "2026-11-28", costUsd: "3" }),
      JSON.stringify({ day: "2026-11-28" }),
      JSON.stringify({ costUsd: 2 }),
      good(2),
    ]);
    const store = new FileStore(dir);
    expect(store.ledger()).toHaveLength(2);
    expect(store.skippedLedgerLines).toBe(6);
    expect(store.spentOn("2026-11-28")).toBe(3);
  });

  it("skips a negative costUsd, so it cannot count as money saved", () => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const dir = workspace([good(0.25), good(-50)]);
    const store = new FileStore(dir);
    expect(store.spentOn("2026-11-28")).toBe(0.25);
    expect(store.skippedLedgerLines).toBe(1);
  });

  it("does not stop `status`", () => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const dir = workspace([good(0.25), '{"at":"2026-11-2', good(0.5)]);
    const lines: string[] = [];
    status(dir, NOW, { line: (s = "") => void lines.push(s) }, { alive: () => false });
    const text = lines.join("\n");
    expect(text).toContain("$0.75");
    expect(text).toContain("2 steps in all");
  });
});
