import { describe, expect, it } from "vitest";
import { estimateCost, stallWindow, usageLimitText, type RunRecord, type TokenUsage } from "../src/index.js";

const prices = { m: { input_per_mtok: 3, cached_input_per_mtok: 0.3, output_per_mtok: 15 } };
const usage = (over: Partial<TokenUsage>): TokenUsage => ({ inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, ...over });

describe("estimateCost edges", () => {
  it("is never negative when cached tokens exceed input tokens", () => {
    const e = estimateCost("m", usage({ inputTokens: 100, cachedInputTokens: 1_000_000 }), prices, 1);
    expect(e.costUsd).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(e.costUsd)).toBe(true);
  });
  it("treats NaN input tokens as 0", () => {
    const e = estimateCost("m", usage({ inputTokens: NaN, outputTokens: 1000 }), prices, 1);
    expect(Number.isFinite(e.costUsd)).toBe(true);
    expect(e.costUsd).toBeGreaterThanOrEqual(0);
  });
  it("treats negative cached tokens as 0", () => {
    const e = estimateCost("m", usage({ inputTokens: 1000, cachedInputTokens: -500 }), prices, 1);
    expect(e.costUsd).toBeCloseTo(0.003, 6);
  });
  it("treats Infinity output tokens as 0", () => {
    const e = estimateCost("m", usage({ inputTokens: 1000, outputTokens: Infinity }), prices, 1);
    expect(Number.isFinite(e.costUsd)).toBe(true);
    expect(e.costUsd).toBeGreaterThanOrEqual(0);
  });
  it("falls back to the flat step for a non-finite price and says so", () => {
    const bad = { m: { input_per_mtok: NaN, output_per_mtok: 15 } };
    const e = estimateCost("m", usage({ inputTokens: 1000 }), bad, 0.25);
    expect(e.costUsd).toBe(0.25);
    expect(e.basis).toContain("unpriced");
  });
  it("charges the flat step for null usage", () => {
    expect(estimateCost("m", null, prices, 0.25).costUsd).toBe(0.25);
  });
  it("charges the flat step for a missing price, with or without usage", () => {
    expect(estimateCost("x", usage({ inputTokens: 5 }), prices, 0.25).costUsd).toBe(0.25);
    expect(estimateCost("x", null, prices, 0.25).costUsd).toBe(0.25);
  });
  it("charges cache-write tokens at the input price", () => {
    const base = estimateCost("m", usage({ inputTokens: 1000 }), prices, 1).costUsd;
    const withWrite = estimateCost("m", usage({ inputTokens: 1000, cacheWriteInputTokens: 1_000_000 }), prices, 1).costUsd;
    expect(withWrite).toBeGreaterThan(base);
    expect(withWrite - base).toBeCloseTo(3, 6);
  });
  it("treats odd cache-write counts as 0", () => {
    const base = estimateCost("m", usage({ inputTokens: 1000 }), prices, 1).costUsd;
    for (const n of [NaN, -5, Infinity]) {
      expect(estimateCost("m", usage({ inputTokens: 1000, cacheWriteInputTokens: n }), prices, 1).costUsd).toBe(base);
    }
  });
  it("does not find a price by a prototype key", () => {
    for (const m of ["constructor", "toString", "__proto__"]) {
      expect(estimateCost(m, usage({ inputTokens: 5 }), {}, 0.5).costUsd).toBe(0.5);
    }
  });
});

describe("usageLimitText edges", () => {
  const notices = ["You've hit your 5-hour limit · resets 3pm", "5-hour limit reached · resets 3pm", "usage limit reached, try again at 3pm"];
  it("finds the notice when it is the whole reply, with a known prefix or surrounding space", () => {
    for (const n of notices) {
      expect(usageLimitText(`\n  ${n}\n`)).toBe(n);
      expect(usageLimitText(`Claude ${n}`)).toBe(n);
      expect(usageLimitText(`Claude AI ${n}`)).toBe(n);
      expect(usageLimitText(`Claude Code returned an error result: ${n}`)).toBe(n);
    }
  });
  it("returns null for an answer that only quotes the notice", () => {
    for (const n of notices) {
      expect(usageLimitText(`Working on it.\n${n}\nMore text`)).toBeNull();
      expect(usageLimitText(`${n}\nis the sentence limit.ts looks for.`)).toBeNull();
      expect(usageLimitText(`The test now covers "${n}".`)).toBeNull();
      expect(usageLimitText(`I changed limit.ts so that ${n} is matched only at the start. ${"More detail. ".repeat(30)}`)).toBeNull();
      expect(usageLimitText(`${n} ${"is quoted here. ".repeat(30)}`)).toBeNull();
    }
  });
  it("ignores case", () => {
    expect(usageLimitText("YOU'VE HIT YOUR 5-HOUR LIMIT")).toBe("YOU'VE HIT YOUR 5-HOUR LIMIT");
    expect(usageLimitText("Usage Limit Reached")).toBe("Usage Limit Reached");
  });
  it("cuts text over 200 characters", () => {
    const t = usageLimitText(`You've hit your 5-hour limit ${"x".repeat(220)}`);
    expect(t).not.toBeNull();
    expect(t!.length).toBe(200);
  });
  it("returns null for a normal reply that mentions limit", () => {
    expect(usageLimitText("I raised the rate limit in config and added a test.")).toBeNull();
    expect(usageLimitText("")).toBeNull();
    expect(usageLimitText(null)).toBeNull();
  });
});

describe("stallWindow edges", () => {
  const r = (at: string, over: Partial<RunRecord> = {}): RunRecord => ({ at, taskKey: at, merged: false, kind: "stopped", ...over });
  const runs = [r("2026-01-05"), r("2026-01-04"), r("2026-01-03"), r("2026-01-02"), r("2026-01-01")];
  it("is empty for limit 0 and negative limit", () => {
    expect(stallWindow(runs, "", 0)).toEqual([]);
    expect(stallWindow(runs, "", -3)).toEqual([]);
  });
  it("drops runs before sinceIso, keeping the boundary", () => {
    expect(stallWindow(runs, "2026-01-03", 10).map((x) => x.taskKey)).toEqual(["2026-01-05", "2026-01-04", "2026-01-03"]);
  });
  it("skips idle runs and stall stops", () => {
    const mixed = [r("2026-01-05", { kind: "idle" }), r("2026-01-04", { code: "stall" }), r("2026-01-03", { merged: true, kind: "merged" }), r("2026-01-02")];
    expect(stallWindow(mixed, "", 5)).toEqual([{ taskKey: "2026-01-03", merged: true }, { taskKey: "2026-01-02", merged: false }]);
  });
  it("takes at most limit runs, newest first", () => {
    expect(stallWindow(runs, "", 2).map((x) => x.taskKey)).toEqual(["2026-01-05", "2026-01-04"]);
  });
});
