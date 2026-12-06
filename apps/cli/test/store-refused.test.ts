import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FileStore } from "../src/store.js";

describe("the kept refused planner answer", () => {
  it("writes the text, overwrites it, and clears it (twice is fine)", () => {
    const dir = mkdtempSync(join(tmpdir(), "roboto-refused-"));
    const s = new FileStore(dir);
    const f = join(dir, ".roboto", "last-plan-refused.txt");
    s.saveRefusedPlan("x");
    expect(readFileSync(f, "utf8")).toBe("x");
    s.saveRefusedPlan("y");
    expect(readFileSync(f, "utf8")).toBe("y");
    s.saveRefusedPlan(null);
    expect(existsSync(f)).toBe(false);
    expect(() => s.saveRefusedPlan(null)).not.toThrow();
  });
});
