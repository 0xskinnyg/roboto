import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { init } from "../src/commands.js";
import { report } from "../src/report.js";

const NOW = new Date("2026-11-28T10:00:00Z");

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), "roboto-report-"));
  mkdirSync(join(dir, ".git"));
  init(dir, { line: () => {} });
  const j = (o: object) => JSON.stringify(o) + "\n";
  writeFileSync(
    join(dir, ".roboto", "ledger.jsonl"),
    j({ at: "2026-11-28T09:00:00Z", day: "2026-11-28", stepId: "a", role: "executor", outcome: "ok", costUsd: 1.25 }) +
      j({ at: "2026-11-27T09:00:00Z", day: "2026-11-27", stepId: "b", role: "planner", outcome: "ok", costUsd: 0.5 }),
  );
  writeFileSync(
    join(dir, ".roboto", "runs.jsonl"),
    j({ at: "2026-11-28T09:30:00Z", taskKey: "S5", merged: true, kind: "merged" }) +
      j({ at: "2026-11-27T09:30:00Z", taskKey: "S4", merged: false, kind: "stopped", code: "stall" }),
  );
  return dir;
}
const collect = () => {
  const lines: string[] = [];
  return { lines, out: { line: (s = "") => void lines.push(s) } };
};

describe("roboto report", () => {
  it("defaults to today, UTC", () => {
    const { lines, out } = collect();
    report(project(), NOW, undefined, out);
    const text = lines.join("\n");
    expect(text).toContain("report for 2026-11-28");
    expect(text).toContain("S5");
    expect(text).not.toContain("stall");
    expect(text).toContain("$1.25 of");
  });

  it("reports the day given with --day", () => {
    const { lines, out } = collect();
    report(project(), NOW, "2026-11-27", out);
    const text = lines.join("\n");
    expect(text).toContain("report for 2026-11-27");
    expect(text).toContain("stall x1 (S4)");
    expect(text).not.toContain("S5");
  });

  it.each(["yesterday", "2026-13-01", "2026-02-30", "26-11-28"])("rejects the bad date %s", (bad) => {
    expect(() => report(project(), NOW, bad, collect().out)).toThrow(/--day must be a date/);
  });
});
