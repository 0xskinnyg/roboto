import { describe, expect, it } from "vitest";
import { formatReport } from "../src/report.js";

const step = (day: string, role: string, costUsd: number) => ({ day, role, costUsd });
const run = (at: string, kind: "idle" | "merged" | "stopped", taskKey = "", code?: string) => ({ at, kind, taskKey, code });
const D = "2026-11-28";

describe("formatReport", () => {
  it("reports merges, stops by code, and steps and cost by role", () => {
    const text = formatReport({
      day: D,
      dailyBudgetUsd: 10,
      ledger: [step(D, "executor", 1), step(D, "executor", 1.5), step(D, "observer", 0.25)],
      runs: [
        run(`${D}T01:00:00Z`, "merged", "S1"),
        run(`${D}T02:00:00Z`, "merged", "S2"),
        run(`${D}T03:00:00Z`, "stopped", "S3", "stall"),
        run(`${D}T04:00:00Z`, "stopped", "S4", "stall"),
        run(`${D}T05:00:00Z`, "stopped", "", "budget"),
        run(`${D}T06:00:00Z`, "idle"),
      ],
    }).join("\n");
    expect(text).toContain("tasks merged   2");
    expect(text).toContain("  S1\n  S2");
    expect(text).toContain("runs stopped   3");
    expect(text).toContain("stall x2 (S3, S4)");
    expect(text).toContain("budget x1");
    expect(text).toMatch(/executor\s+2 steps\s+\$2\.50/);
    expect(text).toMatch(/observer\s+1 steps\s+\$0\.25/);
    expect(text).toContain("$2.75 of $10.00 daily budget");
    expect(text).toContain("under budget, $7.25 left");
  });

  it("handles an empty day", () => {
    const text = formatReport({ day: D, dailyBudgetUsd: 5, ledger: [], runs: [] }).join("\n");
    expect(text).toContain("tasks merged   0");
    expect(text).toContain("runs stopped   0");
    expect(text).toContain("  none");
    expect(text).toContain("$0.00 of $5.00 daily budget");
  });

  it("leaves out entries from other days", () => {
    const text = formatReport({
      day: D,
      dailyBudgetUsd: 10,
      ledger: [step("2026-11-27", "executor", 9), step(D, "planner", 1)],
      runs: [run("2026-11-27T23:59:59Z", "merged", "OLD"), run("2026-11-29T00:00:00Z", "stopped", "NEW", "stall")],
    }).join("\n");
    expect(text).not.toContain("OLD");
    expect(text).not.toContain("NEW");
    expect(text).not.toContain("executor");
    expect(text).toContain("$1.00 of $10.00");
  });

  it("says over budget when the day's cost passes the cap", () => {
    const text = formatReport({ day: D, dailyBudgetUsd: 2, ledger: [step(D, "executor", 3.5)], runs: [] }).join("\n");
    expect(text).toContain("over budget by $1.50");
    expect(text).not.toContain("under budget");
  });

  it("counts a stop with no code as unknown", () => {
    const text = formatReport({ day: D, dailyBudgetUsd: 2, ledger: [], runs: [run(`${D}T00:00:00Z`, "stopped", "S9")] }).join("\n");
    expect(text).toContain("unknown x1 (S9)");
  });
});
