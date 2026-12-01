import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FileStore } from "../src/store.js";

const temp = () => mkdtempSync(join(tmpdir(), "roboto-plan-error-"));

describe("the kept planner error", () => {
  it("reads null from a fresh store", () => {
    expect(new FileStore(temp()).lastPlanError()).toBeNull();
  });

  it("saves and reads the message", () => {
    const s = new FileStore(temp());
    s.saveLastPlanError("the plan has no GOAL line");
    expect(s.lastPlanError()).toBe("the plan has no GOAL line");
  });

  it("saving null clears it, and clearing a missing one is fine", () => {
    const dir = temp();
    const s = new FileStore(dir);
    s.saveLastPlanError(null);
    s.saveLastPlanError("bad");
    s.saveLastPlanError(null);
    expect(s.lastPlanError()).toBeNull();
    expect(existsSync(join(dir, ".roboto", "last-plan-error.txt"))).toBe(false);
  });

  it("survives a new store on the same folder", () => {
    const dir = temp();
    new FileStore(dir).saveLastPlanError("T1 is already taken");
    expect(new FileStore(dir).lastPlanError()).toBe("T1 is already taken");
  });

  it("leaves the last plan alone", () => {
    const s = new FileStore(temp());
    s.saveLastPlanError("bad");
    s.saveLastPlan({ head: "abc", done: true });
    expect(s.lastPlan()).toEqual({ head: "abc", done: true });
    expect(s.lastPlanError()).toBe("bad");
  });
});
