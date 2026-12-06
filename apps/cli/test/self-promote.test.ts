import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { RESTART_EXIT, type AgentRunner, type StepRequest } from "@roboto/core";
import { DemoAgent } from "../src/demo-agent.js";
import { promote } from "../src/promote.js";
import { runCommand } from "../src/run.js";
import type { Sh } from "../src/self.js";

vi.mock("node:fs", async (orig) => {
  const actual = await orig<typeof import("node:fs")>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});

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

describe("promote swap failure", () => {
  it("puts the old runner back and removes .prev when the second rename fails", () => {
    const root = mkdtempSync(join(tmpdir(), "roboto-swap-"));
    const dev = join(root, "dev");
    const runner = join(root, "runner");
    mkdirSync(join(dev, "apps", "cli", "dist"), { recursive: true });
    mkdirSync(join(dev, "agents"), { recursive: true });
    writeFileSync(join(dev, "apps", "cli", "dist", "roboto.mjs"), "// new\n");
    writeFileSync(join(dev, "apps", "cli", "package.json"), "{}");
    mkdirSync(runner, { recursive: true });
    writeFileSync(join(runner, "old.txt"), "old runner");

    // Everything passes, but the new folder vanishes after verification, so the second rename (next -> runner) fails.
    const sh: Sh = (cmd, args) => {
      if (cmd === "node" && args[1] === "status") rmSync(`${runner}.next`, { recursive: true, force: true });
      return { code: 0, out: args[1] === "--version" ? "9.9.9\n" : "" };
    };
    const r = promote({ dev, runner, sh, now: () => new Date("2026-11-28T12:00:00Z") });

    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.step).toBe("swap");
    expect(readFileSync(join(runner, "old.txt"), "utf8")).toBe("old runner");
    expect(existsSync(`${runner}.prev`)).toBe(false);
    rmSync(root, { recursive: true, force: true });
  });
});

describe("promote failures that must not throw", () => {
  function setup(withEntry: boolean) {
    const root = mkdtempSync(join(tmpdir(), "roboto-fail-"));
    const dev = join(root, "dev");
    const runner = join(root, "runner");
    mkdirSync(join(dev, "apps", "cli", "dist"), { recursive: true });
    mkdirSync(join(dev, "agents"), { recursive: true });
    if (withEntry) writeFileSync(join(dev, "apps", "cli", "dist", "roboto.mjs"), "// new\n");
    writeFileSync(join(dev, "apps", "cli", "package.json"), "{}");
    mkdirSync(runner, { recursive: true });
    writeFileSync(join(runner, "old.txt"), "old runner");
    return { root, dev, runner };
  }
  const now = () => new Date("2026-11-28T12:00:00Z");

  it("returns a failed copy result when the new build has no entry file to chmod", () => {
    const { root, dev, runner } = setup(false);
    const sh: Sh = (_c, args) => ({ code: 0, out: args[1] === "--version" ? "9.9.9\n" : "" });
    const r = promote({ dev, runner, sh, now });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.step).toBe("copy");
    expect(readFileSync(join(runner, "old.txt"), "utf8")).toBe("old runner");
    rmSync(root, { recursive: true, force: true });
  });

  it("returns a failed swap result, saying so, when the restore rename also fails", () => {
    const { root, dev, runner } = setup(true);
    const sh: Sh = (cmd, args) => {
      if (cmd === "node" && args[1] === "status") rmSync(`${runner}.next`, { recursive: true, force: true });
      return { code: 0, out: args[1] === "--version" ? "9.9.9\n" : "" };
    };
    const real = vi.mocked(fs.renameSync).getMockImplementation()!;
    vi.mocked(fs.renameSync).mockImplementation((from, to) => {
      if (from === `${runner}.prev` && to === runner) throw new Error("restore boom");
      return real(from, to);
    });
    try {
      const r = promote({ dev, runner, sh, now });
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.step).toBe("swap");
        expect(r.message).toContain("could not be restored");
      }
    } finally {
      vi.mocked(fs.renameSync).mockImplementation(real);
      rmSync(root, { recursive: true, force: true });
    }
  });
});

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
