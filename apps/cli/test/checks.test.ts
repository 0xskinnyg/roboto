import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ShellChecks } from "../src/checks.js";

const dir = () => mkdtempSync(join(tmpdir(), "roboto-checks-"));

describe("ShellChecks", () => {
  it("runs commands in order and reports their output", async () => {
    const r = await new ShellChecks().run(dir(), ["echo one", "echo two >&2"]);
    expect(r.ok).toBe(true);
    expect(r.output).toBe("$ echo one\none\n$ echo two >&2\ntwo\n");
  });
  it("stops at the first failure and says the exit code", async () => {
    const r = await new ShellChecks().run(dir(), ["echo a", "echo bad; exit 3", "echo never"]);
    expect(r.ok).toBe(false);
    expect(r.output).toContain("bad");
    expect(r.output).toContain("exit code 3");
    expect(r.output).not.toContain("never");
  });
  it("runs in the folder it is given", async () => {
    const d = dir();
    expect((await new ShellChecks().run(d, ["pwd"])).output).toContain(d.replace(/^\/private/, ""));
  });
  it("does not freeze the process while a command runs: timers, heartbeats and animations keep going", async () => {
    let ticks = 0;
    const timer = setInterval(() => ticks++, 20);
    await new ShellChecks().run(dir(), ["sleep 0.4"]);
    clearInterval(timer);
    expect(ticks).toBeGreaterThanOrEqual(10);
  });
  it("kills a command that takes too long, and what it started", async () => {
    const started = Date.now();
    const r = await new ShellChecks(300).run(dir(), ["sleep 30 & sleep 30"]);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(r.ok).toBe(false);
    expect(r.output).toContain("timed out");
  });
  it("a command that cannot start is a failure, not a crash", async () => {
    const r = await new ShellChecks().run("/nonexistent-folder-for-roboto", ["echo hi"]);
    expect(r.ok).toBe(false);
  });
});
