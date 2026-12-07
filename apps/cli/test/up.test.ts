import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { up } from "../src/commands.js";
import { registerInstance } from "../src/instance.js";
import { run } from "../src/main.js";

const tmp = () => mkdtempSync(join(tmpdir(), "roboto-up-"));
const workspace = () => {
  const dir = tmp();
  writeFileSync(join(dir, "roboto.toml"), "");
  return dir;
};
const lines = () => {
  const l: string[] = [];
  return { l, out: { line: (s = "") => void l.push(s) } };
};
const reg = (home: string, path: string, pid: number) => registerInstance(home, { path, pid, started: "2026-11-28T10:00:00Z", heartbeat: "2026-11-28T10:00:30Z" });

describe("roboto up", () => {
  it("starts several folders, one line each", () => {
    const home = tmp();
    const started: string[] = [];
    const { l, out } = lines();
    expect(up(["/w/a", "/w/b"], { home, alive: () => true, detach: (d) => void started.push(d) }, out)).toBe(true);
    expect(started).toEqual([resolve("/w/a"), resolve("/w/b")]);
    expect(l).toEqual([`started ${resolve("/w/a")}`, `started ${resolve("/w/b")}`]);
  });

  it("skips a folder that already runs, and does not prune the registry", () => {
    const home = tmp();
    reg(home, "/w/a", 11);
    const started: string[] = [];
    const { l, out } = lines();
    up(["/w/a", "/w/b"], { home, alive: (p) => p === 11, detach: (d) => void started.push(d) }, out);
    expect(started).toEqual([resolve("/w/b")]);
    expect(l).toEqual([`already running ${resolve("/w/a")}`, `started ${resolve("/w/b")}`]);
  });

  it("is not blocked by a stale entry, and leaves its file alone", () => {
    const home = tmp();
    reg(home, "/w/a", 99);
    const started: string[] = [];
    up(["/w/a"], { home, alive: () => false, detach: (d) => void started.push(d) }, lines().out);
    expect(started).toEqual([resolve("/w/a")]);
    expect(readdirSync(join(home, "instances"))).toHaveLength(1);
  });

  it("a failed detach does not stop the others", () => {
    const { l, out } = lines();
    const ok = up(["/w/a", "/w/b"], { home: tmp(), alive: () => true, detach: (d) => { if (d.endsWith("a")) throw new Error("boom"); } }, out);
    expect(ok).toBe(false);
    expect(l).toEqual([`could not start ${resolve("/w/a")}: boom`, `started ${resolve("/w/b")}`]);
  });

  it("lists a repeated folder once", () => {
    const started: string[] = [];
    up(["/w/a", "/w/a"], { home: tmp(), alive: () => true, detach: (d) => void started.push(d) }, lines().out);
    expect(started).toHaveLength(1);
  });

  it("works through the CLI with a fake detach, in a temp home", async () => {
    const home = tmp();
    const [a, b] = [workspace(), workspace()];
    const started: string[] = [];
    let text = "";
    const code = await run(["up", a, b], { stdout: { write: (s) => void (text += s) }, stderr: { write: () => {} }, env: { ROBOTO_HOME: home }, now: () => new Date("2026-11-28T10:00:00Z"), pidAlive: () => true, detach: ({ dir }) => void started.push(dir) });
    expect(code).toBe(0);
    expect(started).toEqual([resolve(a), resolve(b)]);
    expect(text.split("\n").filter(Boolean)).toHaveLength(2);
    expect(existsSync(join(home, "instances"))).toBe(false);
  });

  it("does not start or create a folder that is not a workspace", async () => {
    const missing = join(tmp(), "typo");
    const ws = workspace();
    const started: string[] = [];
    let text = "";
    const before = process.exitCode;
    const code = await run(["up", missing, ws], { stdout: { write: (s) => void (text += s) }, stderr: { write: () => {} }, env: { ROBOTO_HOME: tmp() }, now: () => new Date("2026-11-28T10:00:00Z"), pidAlive: () => true, detach: ({ dir }) => void started.push(dir) });
    process.exitCode = before;
    expect(code).toBe(1);
    expect(started).toEqual([resolve(ws)]);
    expect(existsSync(missing)).toBe(false);
    expect(text).toContain(`could not start ${missing}: no roboto.toml`);
    expect(text).toContain("Run: roboto init");
    expect(text).toContain(`started ${resolve(ws)}`);
  });

  it("needs at least one folder", async () => {
    let err = "";
    const code = await run(["up"], { stdout: { write: () => {} }, stderr: { write: (s) => void (err += s) }, env: { ROBOTO_HOME: tmp() }, now: () => new Date(), pidAlive: () => true, detach: () => {} });
    expect(code).not.toBe(0);
    expect(err).toMatch(/missing required argument/);
  });
});
