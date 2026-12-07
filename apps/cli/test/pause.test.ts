import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentRunner, StepEventBody, StepRequest, StepResult } from "@roboto/core";
import { describe, expect, it } from "vitest";
import { UserError, loadConfig, type Out } from "../src/commands.js";
import { run, type Env } from "../src/main.js";
import { PAUSE_FILE, pause, resume } from "../src/pause.js";

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));
const workspace = () => {
  const dir = tmp("roboto-pause-");
  writeFileSync(join(dir, "roboto.toml"), "");
  return dir;
};
const pauseFile = (dir: string) => join(dir, ".roboto", PAUSE_FILE);

function fakeOut() {
  const lines: string[] = [];
  const out: Out = { line: (s: string) => void lines.push(s) };
  return { out, lines };
}

/** An agent that only counts how often it is asked. */
class CountingAgent implements AgentRunner {
  calls = 0;
  async *run(_req: StepRequest): AsyncGenerator<Extract<StepEventBody, { type: "assistant.text" }>, StepResult> {
    this.calls++;
    return { outcome: "success", sessionId: "s", numTurns: 1, costUsd: 0.01, text: "VERDICT: approve", errors: [] };
  }
}

describe("roboto pause / resume", () => {
  it("pause creates .roboto/PAUSE even when .roboto does not exist yet", () => {
    const dir = workspace();
    expect(existsSync(join(dir, ".roboto"))).toBe(false);
    const { out, lines } = fakeOut();
    pause(dir, out);
    expect(existsSync(pauseFile(dir))).toBe(true);
    expect(lines.join("\n")).toContain("paused:");
  });

  it("resume deletes the file and says resumed.", () => {
    const dir = workspace();
    pause(dir, fakeOut().out);
    const { out, lines } = fakeOut();
    resume(dir, out);
    expect(existsSync(pauseFile(dir))).toBe(false);
    expect(lines).toEqual(["resumed."]);
  });

  it("resume when not paused says so and does not throw", () => {
    const dir = workspace();
    const { out, lines } = fakeOut();
    expect(() => resume(dir, out)).not.toThrow();
    expect(lines).toEqual(["it was not paused."]);
  });

  it("pausing twice is harmless, and one resume lifts it", () => {
    const dir = workspace();
    pause(dir, fakeOut().out);
    expect(() => pause(dir, fakeOut().out)).not.toThrow();
    expect(existsSync(pauseFile(dir))).toBe(true);
    const { out, lines } = fakeOut();
    resume(dir, out);
    expect(existsSync(pauseFile(dir))).toBe(false);
    expect(lines).toEqual(["resumed."]);
  });

  it.each([
    ["pause", pause],
    ["resume", resume],
  ])("%s in a folder without roboto.toml fails and creates nothing", (_name, command) => {
    const dir = tmp("roboto-pause-");
    const { out, lines } = fakeOut();
    expect(() => command(dir, out)).toThrow(new UserError(`no roboto.toml in ${dir}. Run: roboto init ${dir}`));
    expect(() => command(dir, out)).toThrow(UserError);
    expect(existsSync(join(dir, ".roboto"))).toBe(false);
    expect(lines).toEqual([]);
  });

  it("a workspace with a broken roboto.toml can still be paused", () => {
    const dir = tmp("roboto-pause-");
    writeFileSync(join(dir, "roboto.toml"), "this is [ not toml\n");
    expect(() => loadConfig(dir)).toThrow(UserError);
    pause(dir, fakeOut().out);
    expect(existsSync(pauseFile(dir))).toBe(true);
  });

  it("a run loop sees PAUSE and does not start a new run", async () => {
    const dir = tmp("roboto-pause-run-");
    const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Test Person");
    git("config", "user.email", "test@example.com");
    writeFileSync(join(dir, "roboto.toml"), "push_after_merge = false\n");
    writeFileSync(join(dir, "backlog.md"), "# Backlog\n- [ ] T1 First task\n");
    git("add", "-A");
    git("commit", "-q", "-m", "chore: start");
    pause(dir, fakeOut().out);

    const agent = new CountingAgent();
    const text: string[] = [];
    const io: Env = {
      stdout: { write: (s) => void text.push(s) },
      stderr: { write: () => {} },
      env: { ROBOTO_HOME: tmp("roboto-home-") }, // never the real ~/.roboto: its machine cap would stop the run
      now: () => new Date("2026-11-27T12:00:00Z"),
      runner: agent,
    };
    expect(await run(["run", dir, "--once"], io)).toBe(0);
    expect(text.join("")).toContain("paused (roboto resume");
    expect(agent.calls).toBe(0);
  });
});
