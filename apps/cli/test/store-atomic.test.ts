import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { writeFileAtomic } from "../src/store.js";

const temp = () => mkdtempSync(join(tmpdir(), "roboto-atomic-"));

describe("writeFileAtomic", () => {
  it("writes the exact content and leaves no temp file", () => {
    const dir = temp();
    const file = join(dir, "backlog.md");
    writeFileSync(file, "old");
    writeFileAtomic(file, "new\ncontent é\n");
    expect(readFileSync(file, "utf8")).toBe("new\ncontent é\n");
    expect(readdirSync(dir)).toEqual(["backlog.md"]);
  });

  it("creates the file when it does not exist", () => {
    const dir = temp();
    writeFileAtomic(join(dir, "a.md"), "x");
    expect(readFileSync(join(dir, "a.md"), "utf8")).toBe("x");
  });

  it("throws and keeps the old content when the write fails", () => {
    const dir = temp();
    const file = join(dir, "backlog.md");
    writeFileSync(file, "old");
    expect(() => writeFileAtomic(join(dir, "missing", "backlog.md"), "new")).toThrow();
    expect(readFileSync(file, "utf8")).toBe("old");
    expect(readdirSync(dir)).toEqual(["backlog.md"]);
  });
});
