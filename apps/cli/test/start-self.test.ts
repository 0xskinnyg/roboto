import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run, type Env } from "../src/main.js";
import { realSh, type Sh } from "../src/self.js";

const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();

/** A "GitHub": a local repository with Roboto-shaped files to clone. */
function origin() {
  const d = mkdtempSync(join(tmpdir(), "roboto-origin-"));
  git(d, "init", "-q", "-b", "main");
  git(d, "config", "user.name", "T");
  git(d, "config", "user.email", "t@example.com");
  mkdirSync(join(d, "agents"));
  mkdirSync(join(d, "apps/cli"), { recursive: true });
  writeFileSync(join(d, "agents/executor.md"), "x");
  writeFileSync(join(d, "apps/cli/package.json"), JSON.stringify({ dependencies: {} }));
  writeFileSync(join(d, "roboto.toml"), "push_after_merge = false\n");
  writeFileSync(join(d, "backlog.md"), "# Backlog\n- [ ] T1 First\n");
  git(d, "add", "-A");
  git(d, "commit", "-q", "-m", "chore: start");
  return d;
}

/** Real git; the build steps are faked: `pnpm build` makes a dist, `node … --version` answers. */
const sh: Sh = (cmd, args, cwd) => {
  if (cmd === "git") return realSh(cmd, args, cwd);
  if (cmd === "pnpm" && args[0] === "build") {
    mkdirSync(join(cwd, "apps/cli/dist"), { recursive: true });
    writeFileSync(join(cwd, "apps/cli/dist/roboto.mjs"), "// built\n");
  }
  return { code: 0, out: args.includes("--version") ? "0.0.1" : "ok" };
};

function harness(env: NodeJS.ProcessEnv) {
  const out: string[] = [];
  const detached: Array<Record<string, unknown>> = [];
  const io: Env = {
    stdout: { write: (s) => out.push(s), isTTY: true },
    stderr: { write: (s) => out.push(s) },
    env,
    now: () => new Date("2026-11-28T12:00:00Z"),
    sh,
    detach: (a) => void detached.push(a),
    // alive for the first check (the start waiting for an instance), then gone, so the live view ends
    pidAlive: (() => { let n = 0; return () => n++ < 1; })(),
    sleep: async () => {},
    columns: () => 80,
    rows: () => 24,
  };
  return { io, text: () => out.join(""), detached };
}

describe("roboto start with no folder", () => {
  it("sets Roboto up on its own clone and starts it supervised from the runner", async () => {
    const home = mkdtempSync(join(tmpdir(), "roboto-home-"));
    const o = origin();
    const h = harness({ ROBOTO_HOME: home, ROBOTO_ORIGIN: o });
    // Nobody is running, so the start waits for an instance: pretend one appears after the detach.
    const lock = () => { const d = join(home, "dev", ".roboto"); mkdirSync(d, { recursive: true }); writeFileSync(join(d, "instance.lock"), JSON.stringify({ pid: process.pid, startedAt: "2026-11-28T11:59:59Z", heartbeat: "2026-11-28T12:00:00Z" })); };
    const base = h.io.detach!;
    h.io.detach = (a) => (base(a), lock());
    await run(["start", "--no-spiders"], h.io);
    expect(existsSync(join(home, "dev", ".git"))).toBe(true);
    expect(existsSync(join(home, "runner", "apps/cli/dist/roboto.mjs"))).toBe(true);
    expect(JSON.parse(readFileSync(join(home, "self.json"), "utf8"))).toMatchObject({ dev: join(home, "dev"), runner: join(home, "runner") });
    expect(h.detached).toHaveLength(1);
    expect(h.detached[0]).toMatchObject({ dir: join(home, "dev"), supervise: true, entry: join(home, "runner", "apps/cli/dist/roboto.mjs") });
  }, 30_000);

  it("says what it cannot do without an origin", async () => {
    const home = mkdtempSync(join(tmpdir(), "roboto-home-"));
    const h = harness({ ROBOTO_HOME: home });
    h.io.sh = (c, a, w) => (c === "git" && a[0] === "clone" ? { code: 1, out: "no repo" } : sh(c, a, w));
    await run(["start"], h.io);
    expect(h.text()).toMatch(/could not clone|GitHub address/);
    expect(h.detached).toHaveLength(0);
  });
});

describe("roboto self", () => {
  it("says it is not set up, then shows where things are", async () => {
    const home = mkdtempSync(join(tmpdir(), "roboto-home-"));
    const h = harness({ ROBOTO_HOME: home });
    await run(["self", "status"], h.io);
    expect(h.text()).toContain("Not set up yet");
    writeFileSync(join(home, "self.json"), JSON.stringify({ origin: "o", dev: join(home, "d"), runner: join(home, "r") }));
    const h2 = harness({ ROBOTO_HOME: home });
    await run(["self", "status"], h2.io);
    expect(h2.text()).toMatch(/origin\s+o[\s\S]*memory\s+empty/);
  });

  it("rollback says when there is nothing to go back to", async () => {
    const home = mkdtempSync(join(tmpdir(), "roboto-home-"));
    writeFileSync(join(home, "self.json"), JSON.stringify({ origin: "o", dev: join(home, "d"), runner: join(home, "r") }));
    const h = harness({ ROBOTO_HOME: home });
    await run(["self", "rollback"], h.io);
    expect(h.text()).toContain("no previous runner");
  });
});
