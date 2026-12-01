import { STOP_CODES } from "@roboto/shared";
import { describe, expect, it } from "vitest";
import {
  STOPS,
  canAutoRestart,
  checkBudget,
  checkBudgets,
  machineSpentToday,
  dayKey,
  ensureMayRestart,
  isStalled,
  stallWindow,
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
    expect(checkBudget({ spentTodayUsd: 1e9, capUsd: Infinity }).ok).toBe(true); // budget off
    expect(checkBudget({ spentTodayUsd: 4.99, capUsd: 5 })).toEqual({ ok: true, remainingUsd: 0.01 });
    expect(checkBudget({ spentTodayUsd: 5, capUsd: 5 })).toEqual({ ok: false, reason: "budget_day", overUsd: 0 });
    expect(checkBudget({ spentTodayUsd: 5.5, capUsd: 5 })).toEqual({ ok: false, reason: "budget_day", overUsd: 0.5 });
  });

  it("sums today's spend of the instances on the machine, leaving out the caller and other days", () => {
    const now = new Date("2026-11-28T12:00:00Z");
    const at = (heartbeat: string, spentUsd?: number, path = "/a") => ({ path, heartbeat, spentUsd });
    expect(machineSpentToday([], now)).toBe(0);
    expect(machineSpentToday([at("2026-11-28T01:00:00Z", 1.5, "/a"), at("2026-11-28T02:00:00Z", 2, "/b")], now)).toBe(3.5);
    expect(machineSpentToday([at("2026-11-28T01:00:00Z", 1.5, "/a"), at("2026-11-28T02:00:00Z", 2, "/b")], now, "/a")).toBe(2);
    expect(machineSpentToday([at("2026-11-27T23:59:59Z", 9, "/old"), at("nonsense", 9, "/bad"), at("2026-11-28T02:00:00Z", undefined, "/none")], now)).toBe(0);
  });

  it("stops on the machine cap below, at and over it, and ignores it when unset or 0", () => {
    const s = { spentTodayUsd: 1, capUsd: 10, othersSpentTodayUsd: 3 };
    expect(checkBudgets({ ...s, globalCapUsd: 5 })).toEqual({ ok: true, remainingUsd: 1 });
    expect(checkBudgets({ ...s, globalCapUsd: 4 })).toEqual({ ok: false, reason: "budget_day", overUsd: 0 });
    expect(checkBudgets({ ...s, globalCapUsd: 3 })).toEqual({ ok: false, reason: "budget_day", overUsd: 1 });
    expect(checkBudgets({ ...s, globalCapUsd: 0 })).toEqual({ ok: true, remainingUsd: 9 });
    expect(checkBudgets(s)).toEqual({ ok: true, remainingUsd: 9 });
    expect(checkBudgets({ ...s, capUsd: 1, globalCapUsd: 50 })).toMatchObject({ ok: false, reason: "budget_day" });
  });

  it("stops on a damaged spend or cap, and keeps +Infinity as no cap", () => {
    const stop = { ok: false, reason: "budget_day", overUsd: 0 };
    expect(checkBudget({ spentTodayUsd: NaN, capUsd: 5 })).toEqual(stop);
    expect(checkBudget({ spentTodayUsd: 1, capUsd: NaN })).toEqual(stop);
    expect(checkBudget({ spentTodayUsd: 1, capUsd: -Infinity })).toEqual(stop);
    expect(checkBudget({ spentTodayUsd: Infinity, capUsd: 5 })).toEqual(stop);
    expect(checkBudget({ spentTodayUsd: Infinity, capUsd: Infinity })).toEqual(stop);
    expect(checkBudget({ spentTodayUsd: -3, capUsd: 5 })).toEqual({ ok: true, remainingUsd: 5 });
    expect(checkBudget({ spentTodayUsd: 1, capUsd: Infinity }).ok).toBe(true);
    const s = { spentTodayUsd: 1, capUsd: 10, othersSpentTodayUsd: 3 };
    expect(checkBudgets({ ...s, spentTodayUsd: NaN })).toEqual(stop);
    expect(checkBudgets({ ...s, capUsd: NaN })).toEqual(stop);
    expect(checkBudgets({ ...s, capUsd: -Infinity })).toEqual(stop);
    expect(checkBudgets({ ...s, othersSpentTodayUsd: NaN })).toEqual(stop);
    expect(checkBudgets({ ...s, othersSpentTodayUsd: Infinity })).toEqual(stop);
    expect(checkBudgets({ ...s, globalCapUsd: NaN })).toEqual(stop);
    expect(checkBudgets({ ...s, othersSpentTodayUsd: -5, globalCapUsd: 5 })).toEqual({ ok: true, remainingUsd: 4 });
    expect(checkBudgets({ ...s, capUsd: Infinity }).ok).toBe(true);
    expect(stepCap(NaN, 5)).toBe(0);
    expect(stepCap(1.5, NaN)).toBe(0);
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

describe("stallWindow", () => {
  const run = (at: string, kind: "idle" | "merged" | "stopped", code?: string) => ({ at, taskKey: kind === "idle" ? "" : "T", merged: kind === "merged", kind, ...(code ? { code } : {}) });
  const since = "2026-11-28T21:00:00Z";
  it("idle runs are not failures", () => {
    const runs = [run("2026-11-28T21:30:00Z", "idle"), run("2026-11-28T21:20:00Z", "idle"), run("2026-11-28T21:10:00Z", "idle")];
    expect(isStalled(stallWindow(runs, since, 3), 3)).toBe(false);
  });
  it("an earlier stall stop is not another attempt", () => {
    const runs = [run("2026-11-28T21:30:00Z", "stopped", "stall"), run("2026-11-28T21:20:00Z", "stopped", "stall"), run("2026-11-28T21:10:00Z", "stopped", "guard")];
    expect(stallWindow(runs, since, 3)).toHaveLength(1);
  });
  it("runs from before this start do not count, so a restart is a fresh chance", () => {
    const runs = [run("2026-11-28T21:05:00Z", "stopped", "human"), run("2026-11-28T20:59:00Z", "stopped", "guard"), run("2026-11-28T20:50:00Z", "stopped", "guard")];
    expect(isStalled(stallWindow(runs, since, 3), 3)).toBe(false);
  });
  it("three real attempts in a row without a merge still stall, and one merge clears it", () => {
    const fail = [run("2026-11-28T21:30:00Z", "stopped", "human"), run("2026-11-28T21:20:00Z", "stopped", "not_approved"), run("2026-11-28T21:10:00Z", "stopped", "guard")];
    expect(isStalled(stallWindow(fail, since, 3), 3)).toBe(true);
    expect(isStalled(stallWindow([fail[0]!, run("2026-11-28T21:25:00Z", "merged"), fail[2]!], since, 3), 3)).toBe(false);
  });
  it("takes at most `limit` and copes with limit 0", () => {
    const runs = [run("2026-11-28T21:30:00Z", "merged"), run("2026-11-28T21:20:00Z", "merged"), run("2026-11-28T21:10:00Z", "merged")];
    expect(stallWindow(runs, since, 2)).toHaveLength(2);
    expect(stallWindow(runs, since, 0)).toEqual([]);
  });
});

import { usageLimitText } from "../src/index.js";
describe("usageLimitText", () => {
  it("finds the sign-in's limit sentence and ignores ordinary text", () => {
    expect(usageLimitText("You've hit your 5-hour limit · resets 12:40am (America/Sao_Paulo)")).toBe("You've hit your 5-hour limit · resets 12:40am (America/Sao_Paulo)");
    expect(usageLimitText("Claude usage limit reached. Your limit will reset at 3pm")).toContain("usage limit reached");
    expect(usageLimitText("TASK: A1 First thing\nWHY: the limit of the loop is 5")).toBeNull();
    expect(usageLimitText(undefined)).toBeNull();
  });
});
