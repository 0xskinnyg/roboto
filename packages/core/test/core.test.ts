import { STOP_CODES } from "@roboto/shared";
import { describe, expect, it } from "vitest";
import {
  STOPS,
  canAutoRestart,
  checkBudget,
  dayKey,
  ensureMayRestart,
  isStalled,
  secondsUntilReset,
  stepCap,
} from "../src/index.js";

describe("stop codes", () => {
  it("describes every code, and only those", () => {
    expect(Object.keys(STOPS).sort()).toEqual([...STOP_CODES].sort());
    for (const code of STOP_CODES) expect(STOPS[code].code).toBe(code);
  });

  it("restarts only recoverable stops", () => {
    expect(canAutoRestart("sdk_error")).toBe(true);
    expect(canAutoRestart("crash")).toBe(true);
    expect(canAutoRestart("timeout")).toBe(true);
    expect(STOPS.timeout.message).toContain("time limit");
    for (const code of ["budget_day", "guard", "stall", "review_block", "paused"] as const) {
      expect(canAutoRestart(code)).toBe(false);
    }
  });

  it("allows at most 3 automatic restarts an hour", () => {
    const now = new Date("2026-11-27T12:00:00Z");
    const ago = (min: number) => new Date(now.getTime() - min * 60_000);
    expect(ensureMayRestart("crash", [ago(5), ago(20)], now)).toBe(true);
    expect(ensureMayRestart("crash", [ago(5), ago(20), ago(40)], now)).toBe(false);
    // restarts older than an hour no longer count
    expect(ensureMayRestart("crash", [ago(5), ago(20), ago(61)], now)).toBe(true);
    // a stop that must not restart never does
    expect(ensureMayRestart("guard", [], now)).toBe(false);
  });
});

describe("budget", () => {
  it("keys costs by UTC day", () => {
    expect(dayKey(new Date("2026-11-27T23:59:59Z"))).toBe("2026-11-27");
    expect(dayKey(new Date("2026-11-28T00:00:00Z"))).toBe("2026-11-28");
  });

  it("stops at the cap, not after it", () => {
    expect(checkBudget({ spentTodayUsd: 4.99, capUsd: 5 })).toEqual({ ok: true, remainingUsd: 0.01 });
    expect(checkBudget({ spentTodayUsd: 5, capUsd: 5 })).toEqual({ ok: false, reason: "budget_day", overUsd: 0 });
    expect(checkBudget({ spentTodayUsd: 5.5, capUsd: 5 })).toEqual({ ok: false, reason: "budget_day", overUsd: 0.5 });
  });

  it("never gives a step more than is left", () => {
    expect(stepCap(1.5, 10)).toBe(1.5);
    expect(stepCap(1.5, 0.4)).toBe(0.4);
    expect(stepCap(1.5, -1)).toBe(0);
  });

  it("counts the seconds to the next 00:00 UTC", () => {
    expect(secondsUntilReset(new Date("2026-11-27T23:00:00Z"))).toBe(3600);
    expect(secondsUntilReset(new Date("2026-11-27T00:00:00Z"))).toBe(86400);
    expect(secondsUntilReset(new Date("2026-12-31T12:00:00Z"))).toBe(12 * 3600);
  });
});

describe("stall", () => {
  const r = (merged: boolean) => ({ taskKey: "W1", merged });
  it("is stalled after N runs with no merge", () => {
    expect(isStalled([r(false), r(false), r(false)], 3)).toBe(true);
  });
  it("is not stalled when one of the last N merged", () => {
    expect(isStalled([r(false), r(true), r(false)], 3)).toBe(false);
  });
  it("is not stalled with fewer than N runs", () => {
    expect(isStalled([r(false), r(false)], 3)).toBe(false);
    expect(isStalled([], 1)).toBe(false);
  });
  it("only looks at the newest N", () => {
    expect(isStalled([r(false), r(false), r(true)], 2)).toBe(true);
  });
});
