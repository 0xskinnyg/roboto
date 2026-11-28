import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { RESTART_EXIT, type AgentRunner, type StepRequest } from "@roboto/core";
import { DemoAgent } from "../src/demo-agent.js";
import { runCommand } from "../src/run.js";

const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "roboto-self-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "T");
  git(dir, "config", "user.email", "t@example.com");
  writeFileSync(join(dir, "roboto.toml"), "push_after_merge = false\n");
  writeFileSync(join(dir, "backlog.md"), "# Backlog\n- [ ] T1 First\n- [ ] T2 Second\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "chore: start");
  return dir;
}

/** A demo agent whose executor also changes a file at `path`. */
function touching(path: string): AgentRunner {
  const inner = new DemoAgent();
  return {
    run(req: StepRequest) {
      if (req.role === "executor") {
        mkdirSync(join(req.cwd, path, ".."), { recursive: true });
        writeFileSync(join(req.cwd, path), `// ${Math.random()}\n`);
      }
      return inner.run(req);
    },
  };
}

const run = (dir: string, runner: AgentRunner, afterCodeMerge: (f: string[]) => Promise<"restart" | "continue">, ctl = new AbortController()) =>
  runCommand({ dir, once: false, fake: true, now: () => new Date("2026-11-28T12:00:00Z"), sleep: async () => void 0, runner, signal: ctl.signal, afterCodeMerge }, { line: () => {} });

describe("Roboto updating itself after a merge", () => {
  it("asks to switch versions when a merge changed code, and exits so it can be restarted", async () => {
    const seen: string[][] = [];
    const code = await run(repo(), touching("packages/core/src/x.ts"), async (f) => (seen.push(f), "restart"));
    expect(code).toBe(RESTART_EXIT);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain("packages/core/src/x.ts");
  });

  it("does not switch for a merge that only touches the backlog and docs", async () => {
    const ctl = new AbortController();
    let called = 0;
    let n = 0;
    const r = touching("docs/x.md");
    const counting: AgentRunner = { run: (q) => (q.role === "executor" && ++n >= 1 && n >= 2 && ctl.abort(), r.run(q)) };
    await run(repo(), counting, async () => (called++, "restart"), ctl);
    expect(called).toBe(0);
  });

  it("stays on the old version, and keeps working, when switching fails", async () => {
    const ctl = new AbortController();
    let tries = 0;
    const r = touching("apps/cli/src/y.ts");
    const stopAfterTwo: AgentRunner = { run: (q) => r.run(q) };
    const code = await run(repo(), stopAfterTwo, async () => { if (++tries === 2) ctl.abort(); throw new Error("build failed"); }, ctl);
    expect(tries).toBe(2);
    expect(code).not.toBe(RESTART_EXIT);
  });

  it("does nothing when self-update is turned off", async () => {
    const dir = repo();
    writeFileSync(join(dir, "roboto.toml"), "push_after_merge = false\n[self]\nauto_promote = false\n");
    git(dir, "commit", "-qam", "chore: no promote");
    const ctl = new AbortController();
    let called = 0;
    const r = touching("apps/cli/src/z.ts");
    const stop: AgentRunner = { run: (q) => (q.role === "executor" && ctl.abort(), r.run(q)) };
    await run(dir, stop, async () => (called++, "restart"), ctl);
    expect(called).toBe(0);
  });
});
