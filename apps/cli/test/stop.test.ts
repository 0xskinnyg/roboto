import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { UserError } from "../src/commands.js";
import { clearStop, stopCommand } from "../src/stop.js";

const NOW = new Date("2026-11-27T12:00:00Z");
const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

function workspace(pid?: number) {
  const dir = mkdtempSync(join(tmpdir(), "roboto-stop-"));
  made.push(dir);
  if (pid !== undefined) {
    mkdirSync(join(dir, ".roboto"), { recursive: true });
    writeFileSync(join(dir, ".roboto", "instance.lock"), JSON.stringify({ pid, startedAt: NOW.toISOString(), heartbeatAt: NOW.toISOString() }));
  }
  return dir;
}
const sink = () => {
  const lines: string[] = [];
  return { out: { line: (s = "") => void lines.push(s) }, text: () => lines.join("\n") };
};
const stopFile = (dir: string) => join(dir, ".roboto", "STOP");

describe("stopCommand", () => {
  it("writes the STOP file without --now and does not signal", () => {
    const dir = workspace(4242);
    const calls: number[] = [];
    const s = sink();
    stopCommand(dir, { now: false }, NOW, s.out, () => true, (p) => void calls.push(p));
    expect(readFileSync(stopFile(dir), "utf8")).toBe(`stop ${NOW.toISOString()}\n`);
    expect(s.text()).toContain("4242");
    expect(calls).toEqual([]);
  });

  it("writes nothing when no instance runs", () => {
    const dir = workspace();
    const calls: number[] = [];
    const s = sink();
    stopCommand(dir, { now: false }, NOW, s.out, () => true, (p) => void calls.push(p));
    stopCommand(dir, { now: true }, NOW, s.out, () => true, (p) => void calls.push(p));
    expect(s.text()).toContain("not running");
    expect(existsSync(stopFile(dir))).toBe(false);
    expect(calls).toEqual([]);
  });

  it("treats a lock whose process is gone as not running", () => {
    const dir = workspace(4242);
    const calls: number[] = [];
    const s = sink();
    stopCommand(dir, { now: false }, NOW, s.out, () => false, (p) => void calls.push(p));
    stopCommand(dir, { now: true }, NOW, s.out, () => false, (p) => void calls.push(p));
    expect(s.text()).toContain("not running");
    expect(existsSync(stopFile(dir))).toBe(false);
    expect(calls).toEqual([]);
  });

  it("throws a UserError on EPERM from kill", () => {
    const dir = workspace(4242);
    const kill = () => {
      throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
    };
    expect(() => stopCommand(dir, { now: true }, NOW, sink().out, () => true, kill)).toThrow(UserError);
    expect(() => stopCommand(dir, { now: true }, NOW, sink().out, () => true, kill)).toThrow(/another user/);
  });

  it("never signals an invalid pid with --now", () => {
    const calls: number[] = [];
    for (const pid of [0, -1]) {
      const s = sink();
      stopCommand(workspace(pid), { now: true }, NOW, s.out, () => true, (p) => void calls.push(p));
      expect(s.text()).toMatch(/not stopping|not running/);
    }
    expect(calls).toEqual([]);
  });
});

describe("clearStop", () => {
  it("returns true once, then false", () => {
    const dir = workspace(4242);
    stopCommand(dir, { now: false }, NOW, sink().out, () => true);
    expect(clearStop(dir)).toBe(true);
    expect(existsSync(stopFile(dir))).toBe(false);
    expect(clearStop(dir)).toBe(false);
  });

  it("returns false when .roboto does not exist", () => {
    expect(clearStop(workspace())).toBe(false);
  });
});
