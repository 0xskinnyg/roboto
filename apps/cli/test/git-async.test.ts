import { describe, expect, it } from "vitest";
import { gitAsync } from "../src/git.js";

describe("gitAsync", () => {
  it("reports a timeout in stderr instead of an empty error", async () => {
    const r = await gitAsync(["5"], process.cwd(), 50, "sleep");
    expect(r.code).not.toBe(0);
    expect(r.stderr).not.toBe("");
    expect(r.stderr).toMatch(/timed out after/);
  });

  it("keeps the spawn error message", async () => {
    const r = await gitAsync(["x"], process.cwd(), 5_000, "roboto-no-such-binary");
    expect(r.code).toBe(128);
    expect(r.stderr).toMatch(/ENOENT/);
  });

  it("does not mention a timeout when the command finishes in time", async () => {
    const r = await gitAsync(["--version"], process.cwd(), 30_000);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe("");
  });
});
