import { describe, expect, it } from "vitest";
import { needsPromotion, RESTART_EXIT, shouldSupervise, superviseDecision, type StartMode, type SuperviseState } from "../src/index.js";

const st = (o: Partial<SuperviseState> = {}): SuperviseState => ({ quickCrashes: 0, unconfirmed: false, stopRequested: false, ...o });

describe("needsPromotion", () => {
  it("is true for code Roboto runs", () => {
    expect(needsPromotion(["apps/cli/src/run.ts"])).toBe(true);
    expect(needsPromotion(["packages/core/src/pipeline.ts", "backlog.md"])).toBe(true);
    expect(needsPromotion(["agents/executor.md"])).toBe(true);
    expect(needsPromotion(["pnpm-lock.yaml"])).toBe(true);
  });
  it("is false for docs, backlog and tests only", () => {
    expect(needsPromotion(["backlog.md", "docs/DECISIONS.md", "README.md"])).toBe(false);
    expect(needsPromotion(["packages/core/test/a.test.ts", "apps/cli/test/b.test.ts"])).toBe(false);
    expect(needsPromotion([])).toBe(false);
  });
});

describe("superviseDecision", () => {
  it("stops on a clean exit and on a requested stop", () => {
    expect(superviseDecision({ code: 0, ranMs: 5000 }, st()).action).toBe("stop");
    expect(superviseDecision({ code: 1, ranMs: 5000 }, st({ stopRequested: true })).action).toBe("stop");
  });
  it("restarts at once after a promotion", () => {
    expect(superviseDecision({ code: RESTART_EXIT, ranMs: 1000 }, st())).toMatchObject({ action: "restart", delayMs: 0 });
  });
  it("waits ten minutes when Roboto stopped and needs a person", () => {
    expect(superviseDecision({ code: 1, ranMs: 1000 }, st())).toMatchObject({ action: "restart", delayMs: 600_000, quickCrashes: 0 });
  });
  it("backs off on repeated quick crashes, up to five minutes", () => {
    const d = (n: number) => superviseDecision({ code: 2, ranMs: 1000 }, st({ quickCrashes: n }));
    expect(d(0)).toMatchObject({ delayMs: 5000, quickCrashes: 1 });
    expect(d(1)).toMatchObject({ delayMs: 10_000, quickCrashes: 2 });
    expect(d(20)).toMatchObject({ delayMs: 300_000 });
  });
  it("a crash after a long run resets the count", () => {
    expect(superviseDecision({ code: 2, ranMs: 3_600_000 }, st({ quickCrashes: 5 }))).toMatchObject({ action: "restart", quickCrashes: 1, delayMs: 5000 });
  });
  it("rolls back a new version that crashes twice right away, but not an old one", () => {
    expect(superviseDecision({ code: 2, ranMs: 2000 }, st({ unconfirmed: true, quickCrashes: 1 })).action).toBe("rollback");
    expect(superviseDecision({ code: 2, ranMs: 2000 }, st({ unconfirmed: true, quickCrashes: 0 })).action).toBe("restart");
    expect(superviseDecision({ code: 2, ranMs: 2000 }, st({ unconfirmed: false, quickCrashes: 5 })).action).toBe("restart");
  });
  it("a signal exit counts as a crash", () => {
    expect(superviseDecision({ code: null, ranMs: 1000 }, st())).toMatchObject({ action: "restart" });
  });
});

describe("shouldSupervise", () => {
  const base: StartMode = { command: "start", self: true, once: false, fake: false, watching: false, attached: false, foreground: true, alreadySupervised: false };
  it("supervises `start` on Roboto's own clone, in the foreground", () => expect(shouldSupervise(base)).toBe(true));
  it("never supervises `run`: that is what a supervisor starts, so it cannot start itself again and again", () => {
    expect(shouldSupervise({ ...base, command: "run" })).toBe(false);
  });
  it("never supervises inside a supervised process", () => expect(shouldSupervise({ ...base, alreadySupervised: true })).toBe(false));
  it.each([["self", false], ["foreground", false], ["once", true], ["fake", true], ["watching", true], ["attached", true]] as const)("does not when %s is %s", (k, v) => {
    expect(shouldSupervise({ ...base, [k]: v })).toBe(false);
  });
});
