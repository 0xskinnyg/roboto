import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ps } from "../src/commands.js";
import { listInstances, registerInstance, unregisterInstance, type InstanceEntry } from "../src/instance.js";
import { DemoAgent } from "../src/demo-agent.js";
import { run } from "../src/main.js";
import { runCommand } from "../src/run.js";
import type { AgentRunner, StepRequest } from "@roboto/core";

const entry = (path: string, pid: number, extra: Partial<InstanceEntry> = {}): InstanceEntry => ({ path, pid, started: "2026-11-28T10:00:00Z", heartbeat: "2026-11-28T10:00:30Z", ...extra });
const realpathOf = (p: string) => resolve(p);
const home = () => mkdtempSync(join(tmpdir(), "roboto-ps-"));
const files = (h: string) => (existsSync(join(h, "instances")) ? readdirSync(join(h, "instances")) : []);
const lines = () => {
  const l: string[] = [];
  return { l, out: { line: (s = "") => void l.push(s) } };
};

describe("the instance registry", () => {
  it("registers and lists an instance, refreshing in place", () => {
    const h = home();
    expect(registerInstance(h, entry("/work/a", 11))).toBe(true);
    expect(registerInstance(h, entry("/work/a", 11, { task: "S1", spentUsd: 1.5 }))).toBe(true);
    expect(files(h)).toHaveLength(1);
    expect(listInstances(h, () => true)).toEqual([entry("/work/a", 11, { task: "S1", spentUsd: 1.5 })]);
  });

  it("is empty when nothing was ever registered", () => {
    expect(listInstances(home(), () => true)).toEqual([]);
  });

  it("drops stale entries and removes their files", () => {
    const h = home();
    registerInstance(h, entry("/work/a", 11));
    registerInstance(h, entry("/work/b", 22));
    expect(listInstances(h, (pid) => pid === 22).map((i) => i.pid)).toEqual([22]);
    expect(files(h)).toHaveLength(1);
  });

  it("removes damaged files", () => {
    const h = home();
    registerInstance(h, entry("/work/a", 11));
    writeFileSync(join(h, "instances", "bad.json"), "{not json");
    writeFileSync(join(h, "instances", "odd.json"), JSON.stringify({ path: "/x" }));
    expect(listInstances(h, () => true)).toHaveLength(1);
    expect(files(h)).toHaveLength(1);
  });

  it("unregisters its own entry, and leaves another pid's alone", () => {
    const h = home();
    registerInstance(h, entry("/work/a", 11));
    unregisterInstance(h, "/work/a", 99);
    expect(files(h)).toHaveLength(1);
    unregisterInstance(h, "/work/a", 11);
    expect(files(h)).toHaveLength(0);
    expect(() => unregisterInstance(h, "/work/a", 11)).not.toThrow();
  });

  it("returns false, without throwing, when it cannot write", () => {
    const h = home();
    writeFileSync(join(h, "instances"), "a file where the folder should be");
    expect(registerInstance(h, entry("/work/a", 11))).toBe(false);
  });
});

describe("roboto ps", () => {
  it("says so when no instance is running", () => {
    const { l, out } = lines();
    ps(home(), () => true, out);
    expect(l).toEqual(["no instances running."]);
  });

  it("prints one line per live instance with workspace, task and spend", () => {
    const h = home();
    registerInstance(h, entry("/work/a", 11, { task: "S1", spentUsd: 1.5 }));
    registerInstance(h, entry("/work/b", 22));
    registerInstance(h, entry("/work/dead", 33));
    const { l, out } = lines();
    ps(h, (pid) => pid !== 33, out);
    expect(l).toHaveLength(2);
    expect(l.join("\n")).toContain("/work/a  pid 11  task S1  today $1.50");
    expect(l.join("\n")).toContain("/work/b  pid 22  task -  today $0.00");
  });

  it("is a command of the CLI that reads the home it is given", async () => {
    const h = home();
    registerInstance(h, entry("/work/a", 11, { task: "S2" }));
    let text = "";
    const code = await run(["ps"], { stdout: { write: (s) => void (text += s) }, stderr: { write: () => {} }, env: { ROBOTO_HOME: h }, now: () => new Date("2026-11-28T10:00:00Z"), pidAlive: () => true });
    expect(code).toBe(0);
    expect(text).toContain("/work/a  pid 11  task S2");
  });
});

describe("roboto run and the registry", () => {
  const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
  const repo = () => {
    const dir = mkdtempSync(join(tmpdir(), "roboto-psrun-"));
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.name", "T");
    git(dir, "config", "user.email", "t@example.com");
    writeFileSync(join(dir, "roboto.toml"), "push_after_merge = false\n");
    writeFileSync(join(dir, "backlog.md"), "# Backlog\n- [ ] T1 First\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "chore: start");
    return dir;
  };
  const NOW = new Date("2026-11-28T12:00:00Z");
  const opts = (dir: string, h: string, runner: AgentRunner) => ({ dir, once: true, fake: true, now: () => NOW, sleep: async () => {}, runner, signal: new AbortController().signal, pid: 4321, pidAlive: () => true, home: h });

  it("is listed with its pid and task while it runs, and gone after it returns", async () => {
    const dir = repo();
    const h = home();
    const seen: (InstanceEntry | undefined)[] = [];
    const demo = new DemoAgent();
    const spy: AgentRunner = {
      run(req: StepRequest) {
        if (req.role === "executor") seen.push(listInstances(h, () => true).find((i) => i.pid === 4321));
        return demo.run(req);
      },
    };
    expect(await runCommand(opts(dir, h, spy), { line: () => {} })).toBe(0);
    expect(seen[0]).toMatchObject({ pid: 4321, task: "T1" });
    expect(seen[0]!.path).toBe(realpathOf(dir));
    expect(files(h)).toHaveLength(0);
  });

  it("finishes normally when the home cannot be written", async () => {
    const dir = repo();
    const h = home();
    writeFileSync(join(h, "instances"), "a file where the folder should be");
    expect(await runCommand(opts(dir, h, new DemoAgent()), { line: () => {} })).toBe(0);
  });
});
