import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { report } from "../src/report.js";
import { status } from "../src/status.js";
import { FileStore } from "../src/store.js";

const NOW = new Date("2026-11-28T12:00:00Z");
const run = (key: string) => JSON.stringify({ at: "2026-11-28T10:00:00Z", taskKey: key, merged: true, kind: "merged" });

const workspace = (lines: string[]) => {
  const dir = mkdtempSync(join(tmpdir(), "roboto-runs-"));
  writeFileSync(join(dir, "roboto.toml"), "push_after_merge = false\n");
  mkdirSync(join(dir, ".roboto"), { recursive: true });
  writeFileSync(join(dir, ".roboto", "runs.jsonl"), lines.join("\n") + "\n");
  return dir;
};

describe("a damaged runs.jsonl line", () => {
  it("is skipped by runs() and recentRuns(), keeping order", () => {
    const store = new FileStore(workspace([run("A"), run("B").slice(0, 25), "42", "null", "[1]", run("C")]));
    expect(store.runs().map((r) => r.taskKey)).toEqual(["A", "C"]);
    expect(store.recentRuns(5).map((r) => r.taskKey)).toEqual(["C", "A"]);
  });

  it("is skipped and counted when it is not a valid run record", () => {
    const store = new FileStore(workspace([run("A"), "{}", '{"kind":5}', "[]"]));
    expect(store.runs().map((r) => r.taskKey)).toEqual(["A"]);
    expect(store.skippedRunLines).toBe(3);
  });

  it("does not stop `report` or `status`", () => {
    const dir = workspace([run("A"), run("B").slice(0, 25), run("C")]);
    const lines: string[] = [];
    const out = { line: (s = "") => void lines.push(s) };
    expect(() => report(dir, NOW, undefined, out)).not.toThrow();
    expect(() => status(dir, NOW, out, { alive: () => false })).not.toThrow();
    expect(lines.join("\n")).toContain("C");
  });
});
