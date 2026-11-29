import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { down } from "../src/commands.js";
import { registerInstance } from "../src/instance.js";
import { run } from "../src/main.js";

const tmp = () => mkdtempSync(join(tmpdir(), "roboto-down-"));
const lines = () => {
  const l: string[] = [];
  return { l, out: { line: (s = "") => void l.push(s) } };
};
const reg = (home: string, path: string, pid: number) => registerInstance(home, { path, pid, started: "2026-11-28T10:00:00Z", heartbeat: "2026-11-28T10:00:30Z" });
const killer = () => {
  const sent: Array<[number, string]> = [];
  return { sent, kill: (pid: number, sig: NodeJS.Signals) => void sent.push([pid, sig]) };
};

describe("roboto down", () => {
  it("stops only the given folder's instance", () => {
    const home = tmp();
    reg(home, "/w/a", 11);
    reg(home, "/w/b", 22);
    const { sent, kill } = killer();
    const { l, out } = lines();
    expect(down("/w/a", false, { home, alive: () => true, kill }, out)).toBe(true);
    expect(sent).toEqual([[11, "SIGTERM"]]);
    expect(l).toEqual([`stopped ${resolve("/w/a")}  pid 11`]);
  });

  it("--all stops every live instance", () => {
    const home = tmp();
    reg(home, "/w/a", 11);
    reg(home, "/w/b", 22);
    const { sent, kill } = killer();
    const { l, out } = lines();
    down(".", true, { home, alive: () => true, kill }, out);
    expect(sent.map(([p]) => p).sort()).toEqual([11, 22]);
    expect(l).toHaveLength(2);
  });

  it("says so when nothing runs, and kills nothing", () => {
    const { sent, kill } = killer();
    const one = lines();
    expect(down("/w/a", false, { home: tmp(), alive: () => true, kill }, one.out)).toBe(true);
    expect(one.l).toEqual([`no instance running in ${resolve("/w/a")}`]);
    const all = lines();
    down("/w/a", true, { home: tmp(), alive: () => true, kill }, all.out);
    expect(all.l).toEqual(["no instances running."]);
    expect(sent).toEqual([]);
  });

  it("does not kill a dead pid, and leaves the registry alone", () => {
    const home = tmp();
    reg(home, "/w/a", 99);
    const { sent, kill } = killer();
    const { l, out } = lines();
    down("/w/a", false, { home, alive: () => false, kill }, out);
    expect(sent).toEqual([]);
    expect(l).toEqual([`no instance running in ${resolve("/w/a")}`]);
    expect(readdirSync(join(home, "instances"))).toHaveLength(1);
  });

  it("reports a failed kill and goes on", () => {
    const home = tmp();
    reg(home, "/w/a", 11);
    reg(home, "/w/b", 22);
    const sent: number[] = [];
    const { l, out } = lines();
    const ok = down(".", true, { home, alive: () => true, kill: (pid) => { if (pid === 11) throw new Error("EPERM"); sent.push(pid); } }, out);
    expect(ok).toBe(false);
    expect(sent).toEqual([22]);
    expect(l.some((s) => s.startsWith("could not stop") && s.includes("EPERM"))).toBe(true);
  });

  it("works through the CLI in a temp home", async () => {
    const home = tmp();
    reg(home, "/w/a", 11);
    const { sent, kill } = killer();
    let text = "";
    const code = await run(["down", "/w/a"], { stdout: { write: (s) => void (text += s) }, stderr: { write: () => {} }, env: { ROBOTO_HOME: home }, now: () => new Date("2026-11-28T10:00:00Z"), pidAlive: () => true, kill });
    expect(code).toBe(0);
    expect(sent).toEqual([[11, "SIGTERM"]]);
    expect(text).toContain("stopped");
  });
});
