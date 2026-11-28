import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DemoAgent } from "../src/demo-agent.js";
import { readInstances, registerInstance } from "../src/instance.js";
import { runCommand } from "../src/run.js";

const NOW = new Date("2026-11-28T12:00:00Z");
const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
const workspace = (toml: string) => {
  const dir = mkdtempSync(join(tmpdir(), "roboto-global-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "T");
  git(dir, "config", "user.email", "t@example.com");
  writeFileSync(join(dir, "roboto.toml"), `push_after_merge = false\n${toml}`);
  writeFileSync(join(dir, "backlog.md"), "# Backlog\n- [ ] T1 First\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "chore: start");
  return dir;
};
const fakeHome = () => mkdtempSync(join(tmpdir(), "roboto-home-"));
const runIn = async (dir: string, home: string) => {
  const lines: string[] = [];
  const code = await runCommand(
    { dir, once: true, fake: true, now: () => NOW, sleep: async () => {}, runner: new DemoAgent(), signal: new AbortController().signal, pid: 4321, pidAlive: () => true, home },
    { line: (s = "") => void lines.push(s) },
  );
  return { code, text: lines.join("\n") };
};
const beat = (path: string, spentUsd: number, heartbeat = "2026-11-28T11:59:00Z") => ({ path, pid: 99, started: "2026-11-28T08:00:00Z", heartbeat, spentUsd });

describe("the machine-wide cap", () => {
  it("stops a run with budget_day when another instance on the machine spent the cap", async () => {
    const home = fakeHome();
    const a = workspace("");
    const b = workspace("[budget]\nglobal_daily_usd = 5\n");
    registerInstance(home, beat(a, 5));
    const r = await runIn(b, home);
    expect(r.code).toBe(1);
    expect(r.text).toContain("stopped (budget_day)");
    expect(existsSync(join(b, "DEMO.md"))).toBe(false);
  });

  it("lets a run through while the machine total is under the cap", async () => {
    const home = fakeHome();
    const a = workspace("");
    const b = workspace("[budget]\nglobal_daily_usd = 5\n");
    registerInstance(home, beat(a, 4.5)); // $0.50 left; a demo run costs about $0.03
    expect((await runIn(b, home)).code).toBe(0);
  });

  it("does not count the run's own entry twice", async () => {
    const home = fakeHome();
    const b = workspace("[budget]\nglobal_daily_usd = 5\n");
    registerInstance(home, beat(b, 5));
    expect((await runIn(b, home)).code).toBe(0);
  });

  it("ignores another day's entries and damaged files", async () => {
    const home = fakeHome();
    const a = workspace("");
    const b = workspace("[budget]\nglobal_daily_usd = 5\n");
    registerInstance(home, beat(a, 50, "2026-11-27T23:00:00Z"));
    mkdirSync(join(home, "instances"), { recursive: true });
    writeFileSync(join(home, "instances", "broken.json"), "{not json");
    expect(readInstances(home)).toHaveLength(1);
    expect((await runIn(b, home)).code).toBe(0);
    expect(existsSync(join(home, "instances", "broken.json"))).toBe(true); // reading never removes files
  });

  it("does nothing when the home has no registry", async () => {
    const set = workspace("[budget]\nglobal_daily_usd = 5\n");
    expect((await runIn(set, fakeHome())).code).toBe(0);
  });
});
