import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run, type Env } from "../src/main.js";
import { realSh, syncClone, type Sh } from "../src/self.js";

const g = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-c", "user.name=T", "-c", "user.email=t@example.com", ...a], { cwd, encoding: "utf8" }).trim();
const tmp = () => mkdtempSync(join(tmpdir(), "roboto-sync-"));

/** A GitHub (bare), Roboto's clone of it, and a second clone standing in for the person's checkout. */
function trio() {
  const bare = tmp();
  g(bare, "init", "-q", "--bare", "-b", "main");
  const mine = tmp();
  g(mine, "init", "-q", "-b", "main");
  g(mine, "remote", "add", "origin", bare);
  writeFileSync(join(mine, "a.txt"), "one\n");
  writeFileSync(join(mine, "b.txt"), "one\n");
  g(mine, "add", "-A");
  g(mine, "commit", "-qm", "start");
  g(mine, "push", "-q", "origin", "main");
  const dev = join(tmp(), "dev");
  g(tmp(), "clone", "-q", bare, dev);
  // syncClone makes merge commits itself, so the clone needs its own identity (CI has no global git config).
  g(dev, "config", "user.name", "T");
  g(dev, "config", "user.email", "t@example.com");
  // Roboto keeps its state folder out of git status, as `roboto run` does; the fake build output (dist) is ignored in a real repo too.
  mkdirSync(join(dev, ".git", "info"), { recursive: true });
  writeFileSync(join(dev, ".git", "info", "exclude"), ".roboto/\napps/\nagents/\n");
  const commit = (dir: string, file: string, text: string, msg: string) => (writeFileSync(join(dir, file), text), g(dir, "add", "-A"), g(dir, "commit", "-qm", msg));
  return { bare, mine, dev, commit, head: (d: string) => g(d, "rev-parse", "HEAD") };
}

describe("syncClone", () => {
  it("says it is up to date when nothing differs", () => {
    const t = trio();
    expect(syncClone(t.dev)).toContain("is up to date");
  });

  it("takes what GitHub has", () => {
    const t = trio();
    t.commit(t.mine, "a.txt", "two\n", "mine");
    g(t.mine, "push", "-q", "origin", "main");
    expect(syncClone(t.dev)).toContain("took 1 commit from GitHub");
    expect(readFileSync(join(t.dev, "a.txt"), "utf8")).toBe("two\n");
  });

  it("pushes what only the clone has (Roboto's own merges)", () => {
    const t = trio();
    t.commit(t.dev, "b.txt", "roboto\n", "roboto merge");
    expect(syncClone(t.dev)).toContain("pushed 1 of its own");
    expect(g(t.bare, "log", "--oneline", "main")).toContain("roboto merge");
  });

  it("when both changed, merges and pushes, so neither side is lost", () => {
    const t = trio();
    t.commit(t.mine, "a.txt", "two\n", "mine");
    g(t.mine, "push", "-q", "origin", "main");
    t.commit(t.dev, "b.txt", "roboto\n", "roboto merge");
    const said = syncClone(t.dev);
    expect(said).toContain("took 1 commit");
    expect(said).toContain("pushed");
    const log = g(t.bare, "log", "--oneline", "main");
    expect(log).toContain("mine");
    expect(log).toContain("roboto merge");
    expect(readFileSync(join(t.dev, "a.txt"), "utf8")).toBe("two\n");
  });

  it("a real conflict is undone and explained: the clone is left exactly as it was", () => {
    const t = trio();
    t.commit(t.mine, "a.txt", "mine\n", "mine");
    g(t.mine, "push", "-q", "origin", "main");
    t.commit(t.dev, "a.txt", "roboto\n", "roboto");
    const before = t.head(t.dev);
    expect(() => syncClone(t.dev)).toThrow(/both changed the same lines[\s\S]*Nothing was changed/);
    expect(t.head(t.dev)).toBe(before);
    expect(g(t.dev, "status", "--porcelain")).toBe("");
    expect(existsSync(join(t.dev, ".git", "MERGE_HEAD"))).toBe(false);
  });

  it("an unreachable GitHub is reported and nothing is touched", () => {
    const t = trio();
    g(t.dev, "remote", "set-url", "origin", join(tmp(), "nowhere"));
    const before = t.head(t.dev);
    expect(syncClone(t.dev)).toContain("could not reach GitHub");
    expect(t.head(t.dev)).toBe(before);
  });
});

describe("roboto self update", () => {
  function setup() {
    const t = trio();
    const home = tmp();
    const runner = join(home, "runner");
    writeFileSync(join(home, "self.json"), JSON.stringify({ origin: t.bare, dev: t.dev, runner }));
    const out: string[] = [];
    const detached: Array<Record<string, unknown>> = [];
    const killed: number[] = [];
    let alive = true;
    const sh: Sh = (cmd, args, cwd) => {
      if (cmd === "git") return realSh(cmd, args, cwd);
      if (cmd === "pnpm" && args[0] === "build") {
        mkdirSync(join(cwd, "apps/cli/dist"), { recursive: true });
        mkdirSync(join(cwd, "agents"), { recursive: true });
        writeFileSync(join(cwd, "apps/cli/dist/roboto.mjs"), "// built\n");
        writeFileSync(join(cwd, "apps/cli/package.json"), JSON.stringify({ dependencies: {} }));
      }
      return { code: 0, out: args.includes("--version") ? "0.0.1" : "ok" };
    };
    const io: Env = {
      stdout: { write: (s) => void out.push(s), isTTY: true }, stderr: { write: (s) => void out.push(s) },
      env: { ROBOTO_HOME: home }, now: () => new Date("2026-11-28T12:00:00Z"), sh, sleep: async () => {},
      detach: (a) => void detached.push(a), columns: () => 80, rows: () => 24,
      pidAlive: (pid) => (pid === 4242 ? alive : true),
      kill: (pid) => { killed.push(pid); alive = false; },
    };
    const lock = () => { mkdirSync(join(t.dev, ".roboto"), { recursive: true }); writeFileSync(join(t.dev, ".roboto", "instance.lock"), JSON.stringify({ pid: 4242, startedAt: "2026-11-28T11:59:00Z", heartbeatAt: "2026-11-28T12:00:00Z" })); };
    return { t, io, out: () => out.join(""), detached, killed, lock, runner };
  }

  it("stops Roboto, syncs both ways, rebuilds the runner and starts it again", async () => {
    const s = setup();
    s.t.commit(s.t.mine, "a.txt", "two\n", "mine");
    g(s.t.mine, "push", "-q", "origin", "main");
    s.t.commit(s.t.dev, "b.txt", "roboto\n", "roboto merge");
    s.lock();
    // The detach fake must leave a running instance behind, as the real start does.
    const base = s.io.detach!;
    s.io.detach = (a) => { base(a); s.lock(); };
    await run(["--no-spiders", "self", "update"], { ...s.io, pidAlive: (pid) => (pid === 4242 ? s.killed.length === 0 : true) });
    expect(s.killed).toEqual([4242]);
    expect(s.out()).toContain("took 1 commit from GitHub");
    expect(s.out()).toContain("pushed 1 of its own");
    expect(s.out()).toContain("runner is now version 0.0.1");
    expect(existsSync(join(s.runner, "apps/cli/dist/roboto.mjs"))).toBe(true);
    expect(s.detached).toHaveLength(1);
  }, 30_000);

  it("a conflict stops it before anything is rebuilt or started", async () => {
    const s = setup();
    s.t.commit(s.t.mine, "a.txt", "mine\n", "mine");
    g(s.t.mine, "push", "-q", "origin", "main");
    s.t.commit(s.t.dev, "a.txt", "roboto\n", "roboto");
    await run(["--no-spiders", "self", "update"], s.io);
    expect(s.out()).toContain("both changed the same lines");
    expect(existsSync(s.runner)).toBe(false);
    expect(s.detached).toHaveLength(0);
  });
});
