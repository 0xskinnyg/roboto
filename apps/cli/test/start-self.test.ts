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
    cwd: () => mkdtempSync(join(tmpdir(), "roboto-cwd-")), // a plain folder: no project here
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

  it("starts the project in the current folder when it is another Roboto project, not Roboto itself", async () => {
    const home = mkdtempSync(join(tmpdir(), "roboto-home-"));
    const proj = mkdtempSync(join(tmpdir(), "roboto-proj-"));
    git(proj, "init", "-q", "-b", "main");
    git(proj, "config", "user.email", "a@b.c");
    git(proj, "config", "user.name", "a");
    git(proj, "config", "commit.gpgsign", "false");
    writeFileSync(join(proj, "roboto.toml"), "push_after_merge = false\n");
    git(proj, "add", "-A");
    git(proj, "commit", "-q", "-m", "init");
    git(proj, "remote", "add", "origin", "https://github.com/someone/cinderpit.git");
    const h = harness({ ROBOTO_HOME: home });
    h.io.cwd = () => proj;
    const base = h.io.detach!;
    h.io.detach = (a) => { base(a); mkdirSync(join(proj, ".roboto"), { recursive: true }); writeFileSync(join(proj, ".roboto", "instance.lock"), JSON.stringify({ pid: process.pid, startedAt: "2026-11-28T11:59:59Z", heartbeat: "2026-11-28T12:00:00Z" })); };
    await run(["start", "--no-spiders"], h.io);
    expect(h.detached).toHaveLength(1);
    expect(h.detached[0]).toMatchObject({ dir: proj });
    expect(h.detached[0]!.supervise).toBeFalsy();
    expect(existsSync(join(home, "self.json"))).toBe(false);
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

describe("commands without a folder, while Roboto runs on its own clone", () => {
  function twoFolders() {
    const home = mkdtempSync(join(tmpdir(), "roboto-home-"));
    const mine = mkdtempSync(join(tmpdir(), "roboto-mine-"));
    const dev = mkdtempSync(join(tmpdir(), "roboto-dev-"));
    writeFileSync(join(dev, "roboto.toml"), "push_after_merge = false\n");
    writeFileSync(join(home, "self.json"), JSON.stringify({ origin: "o", dev, runner: join(home, "r") }));
    return { home, mine, dev };
  }
  const lock = (dir: string) => { mkdirSync(join(dir, ".roboto"), { recursive: true }); writeFileSync(join(dir, ".roboto", "instance.lock"), JSON.stringify({ pid: 4242, startedAt: "2026-11-28T11:59:00Z", heartbeatAt: "2026-11-28T12:00:00Z" })); };
  const go = async (f: ReturnType<typeof twoFolders>, args: string[]) => {
    const h = harness({ ROBOTO_HOME: f.home });
    h.io.cwd = () => f.mine;
    h.io.pidAlive = (pid) => pid === 4242;
    await run(["--no-spiders", ...args], h.io);
    return h.text();
  };

  it("shows the running clone when this folder has nothing running", async () => {
    const f = twoFolders();
    lock(f.dev);
    const t = await go(f, ["status"]);
    expect(t).toContain("it is running");
    expect(t).toContain("● RUNNING");
    expect(t).toContain(f.dev);
  });

  it("leaves things alone when a folder is named, when this folder runs, or when the clone does not", async () => {
    const f = twoFolders();
    lock(f.dev);
    expect(await go(f, ["status", f.mine])).not.toContain("Showing that");
    const g = twoFolders();
    expect(await go(g, ["status"])).not.toContain("Showing that"); // nothing runs, and this is not a checkout of the same repository
    const h = twoFolders();
    lock(h.dev);
    lock(h.mine);
    expect(await go(h, ["status"])).not.toContain("Showing that"); // this folder runs itself
  });

  it("does not redirect from another Roboto project or another repository", async () => {
    const f = twoFolders();
    lock(f.dev);
    writeFileSync(join(f.mine, "roboto.toml"), "push_after_merge = false\n"); // another project, nothing running in it
    const t = await go(f, ["status"]);
    expect(t).not.toContain("Showing that");
    expect(t).not.toContain(f.dev);
    const g = twoFolders();
    lock(g.dev);
    const sh = (...a: string[]) => execFileSync("git", a, { cwd: g.mine, stdio: "ignore" });
    sh("init", "-q");
    sh("remote", "add", "origin", "https://github.com/someone/cinderpit.git");
    expect(await go(g, ["status"])).not.toContain("Showing that");
  });

  it("in a checkout of Roboto's own repository, commands go to the clone", async () => {
    const f = twoFolders();
    lock(f.dev);
    writeFileSync(join(f.mine, "roboto.toml"), "push_after_merge = false\n");
    const sh = (...a: string[]) => execFileSync("git", a, { cwd: f.mine, stdio: "ignore" });
    sh("init", "-q");
    sh("remote", "add", "origin", "o");
    const t = await go(f, ["status"]);
    expect(t).toContain("checkout of Roboto's own repository");
    expect(t).toContain(f.dev);
  });

  it("jira commands in that checkout act on the clone, so setup is never needed in both folders", async () => {
    const f = twoFolders();
    lock(f.dev);
    writeFileSync(join(f.mine, "roboto.toml"), "push_after_merge = false\n");
    const sh = (...a: string[]) => execFileSync("git", a, { cwd: f.mine, stdio: "ignore" });
    sh("init", "-q");
    sh("remote", "add", "origin", "o");
    const t = await go(f, ["jira", "status"]);
    expect(t).toContain("Using that");
    expect(t).toContain(f.dev);
  });

  it("works for the commands that take the folder as an option too", async () => {
    const f = twoFolders();
    lock(f.dev);
    expect(await go(f, ["config"])).toContain("own clone");
  });

  it("after the clone stops, a checkout of the same repository still shows the clone, but another project does not", async () => {
    const f = twoFolders();
    const same = (dir: string, url: string) => { execFileSync("git", ["init", "-q"], { cwd: dir }); execFileSync("git", ["remote", "add", "origin", url], { cwd: dir }); };
    same(f.mine, "git@github.com:0xskinnyg/roboto.git");
    writeFileSync(join(f.home, "self.json"), JSON.stringify({ origin: "https://github.com/0xskinnyg/roboto", dev: f.dev, runner: join(f.home, "r") }));
    const t = await go(f, ["status"]); // nothing runs anywhere
    expect(t).toContain("Using that");
    expect(t).toContain(f.dev);
    const other = twoFolders();
    same(other.mine, "https://github.com/someone/else.git");
    expect(await go(other, ["status"])).not.toContain("Showing that");
  });
});
