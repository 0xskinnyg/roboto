import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AgentRunner } from "@roboto/core";
import { describe, expect, it, vi } from "vitest";
import { DemoAgent } from "../src/demo-agent.js";
import { acquireLock, heartbeatEveryMs, instanceView, readInstances, registerInstance } from "../src/instance.js";
import { run, type Env } from "../src/main.js";
import { runCommand } from "../src/run.js";

const NOW = new Date("2026-11-27T12:00:00Z");
const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
const lockFile = (dir: string) => join(dir, ".roboto", "instance.lock");
const otherLock = JSON.stringify({ pid: 300, startedAt: NOW.toISOString(), heartbeatAt: NOW.toISOString() }) + "\n";

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "roboto-inst-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "T");
  git(dir, "config", "user.email", "t@example.com");
  writeFileSync(join(dir, "roboto.toml"), "push_after_merge = false\n");
  writeFileSync(join(dir, "backlog.md"), "# Backlog\n- [ ] T1 First\n- [ ] T2 Second\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "chore: start");
  return dir;
}

describe("atomic writes", () => {
  it("beat leaves no temp files and the lock always parses", () => {
    const dir = repo();
    const a = acquireLock(dir, NOW, 100, () => true);
    for (let i = 1; i <= 5; i++) {
      a.beat(new Date(NOW.getTime() + i * 1000));
      expect(readdirSync(dirname(lockFile(dir)))).toContain("instance.lock");
      expect(readdirSync(dirname(lockFile(dir))).filter((n) => n.includes(".tmp"))).toEqual([]);
      const info = JSON.parse(readFileSync(lockFile(dir), "utf8"));
      expect(info.pid).toBe(100);
      expect(info.heartbeatAt).toBe(new Date(NOW.getTime() + i * 1000).toISOString());
    }
    a.release();
  });
  it("registerInstance leaves only the entry file, and it parses", () => {
    const home = mkdtempSync(join(tmpdir(), "roboto-home-"));
    const path = mkdtempSync(join(tmpdir(), "roboto-ws-"));
    for (let i = 0; i < 5; i++) {
      expect(registerInstance(home, { path, pid: 100 + i, started: NOW.toISOString(), heartbeat: NOW.toISOString() })).toBe(true);
      const names = readdirSync(join(home, "instances"));
      expect(names).toHaveLength(1);
      expect(names[0]).toMatch(/\.json$/);
      expect(JSON.parse(readFileSync(join(home, "instances", names[0]!), "utf8")).pid).toBe(100 + i);
    }
  });
});

describe("the workspace lock", () => {
  it("is taken, refused to a second instance, and released", () => {
    const dir = repo();
    const a = acquireLock(dir, NOW, 100, () => true);
    expect(() => acquireLock(dir, NOW, 200, () => true)).toThrow(/already running in this workspace \(pid 100/);
    a.release();
    expect(existsSync(lockFile(dir))).toBe(false);
    acquireLock(dir, NOW, 200, () => true).release();
  });
  it("is taken over when its owner crashed", () => {
    const dir = repo();
    acquireLock(dir, NOW, 100, () => true); // never released: a crash
    const b = acquireLock(dir, NOW, 200, (pid) => pid !== 100);
    expect(JSON.parse(readFileSync(lockFile(dir), "utf8")).pid).toBe(200);
    b.release();
  });
  it("keeps a fresh lock that replaced the stale one between the check and the unlink", () => {
    const dir = repo();
    acquireLock(dir, NOW, 100, () => true); // pid 100 crashes
    const fresh = JSON.stringify({ pid: 300, startedAt: NOW.toISOString(), heartbeatAt: NOW.toISOString() }) + "\n";
    const hook = () => {
      // another starter clears the stale lock and takes its own
      writeFileSync(lockFile(dir), fresh);
    };
    expect(() => acquireLock(dir, NOW, 200, (pid) => pid !== 100, hook)).toThrow(/already running in this workspace \(pid 300/);
    expect(readFileSync(lockFile(dir), "utf8")).toBe(fresh);
  });
  it("is not taken from a live instance whose heartbeat lapsed a little", () => {
    const dir = repo();
    const a = acquireLock(dir, NOW, 100, () => true);
    a.beat(new Date("2026-11-27T12:01:00Z"));
    expect(() => acquireLock(dir, new Date("2026-11-27T12:02:30Z"), 200, () => true)).toThrow(/already running/);
  });
  it("a release never removes a lock someone else took over", () => {
    const dir = repo();
    const a = acquireLock(dir, NOW, 100, () => true);
    writeFileSync(lockFile(dir), JSON.stringify({ pid: 300, startedAt: NOW.toISOString(), heartbeatAt: NOW.toISOString() }));
    a.release();
    expect(existsSync(lockFile(dir))).toBe(true);
  });
  it("a heartbeat rewrites the time", () => {
    const dir = repo();
    const a = acquireLock(dir, NOW, 100, () => true);
    expect(a.beat(new Date("2026-11-27T12:00:30Z"))).toBeNull();
    expect(JSON.parse(readFileSync(lockFile(dir), "utf8")).heartbeatAt).toBe("2026-11-27T12:00:30.000Z");
  });
  it("a heartbeat leaves a lock someone else took over unchanged, and reports who holds it", () => {
    const dir = repo();
    const a = acquireLock(dir, NOW, 100, () => true);
    writeFileSync(lockFile(dir), otherLock);
    expect(a.beat(new Date("2026-11-27T12:05:00Z"))).toBe(300);
    expect(readFileSync(lockFile(dir), "utf8")).toBe(otherLock);
  });
  it("a heartbeat writes a missing or damaged lock again", () => {
    const dir = repo();
    const a = acquireLock(dir, NOW, 100, () => true);
    unlinkSync(lockFile(dir));
    expect(a.beat(NOW)).toBeNull();
    expect(JSON.parse(readFileSync(lockFile(dir), "utf8")).pid).toBe(100);
    writeFileSync(lockFile(dir), "not json");
    expect(a.beat(NOW)).toBeNull();
    expect(JSON.parse(readFileSync(lockFile(dir), "utf8")).pid).toBe(100);
  });
});

describe("roboto run and the lock", () => {
  const base = (dir: string, extra = {}) => ({ dir, once: true, fake: true, now: () => NOW, sleep: async () => {}, runner: new DemoAgent(), signal: new AbortController().signal, ...extra });
  const out = { line: () => {} };

  it("refuses to start twice in one workspace, and does not touch the first instance's lock", async () => {
    const dir = repo();
    acquireLock(dir, NOW, 4242, () => true);
    await expect(runCommand(base(dir, { pidAlive: () => true }), out)).rejects.toThrow(/already running in this workspace \(pid 4242/);
    expect(JSON.parse(readFileSync(lockFile(dir), "utf8")).pid).toBe(4242);
    expect(git(dir, "log", "--oneline")).not.toContain("Merge");
  });
  it("takes over a crashed instance's lock, and leaves no lock behind when it stops", async () => {
    const dir = repo();
    acquireLock(dir, NOW, 4242, () => true);
    expect(await runCommand(base(dir, { pid: 5000, pidAlive: (p: number) => p !== 4242 }), out)).toBe(0);
    expect(existsSync(lockFile(dir))).toBe(false);
  });
  it("releases the lock even when the run fails to start", async () => {
    const dir = repo();
    writeFileSync(join(dir, "roboto.toml"), "this is not = valid [");
    await expect(runCommand(base(dir), out)).rejects.toThrow();
    expect(existsSync(lockFile(dir))).toBe(false);
  });
});

/** A workspace and options for a `roboto run` that keeps going and rests after each merge. */
const start = (extra: object) => {
  const dir = repo();
  writeFileSync(join(dir, "roboto.toml"), "push_after_merge = false\nstep_delay_seconds = 60\n"); // a rest after each merge
  git(dir, "commit", "-q", "-am", "chore: rest between tasks");
  const home = mkdtempSync(join(tmpdir(), "roboto-home-"));
  const lines: string[] = [];
  const opts = { dir, home, once: false, fake: true, now: () => NOW, sleep: async () => {}, runner: new DemoAgent(), signal: new AbortController().signal, pid: 100, ...extra };
  return { dir, home, lines, opts, out: { line: (l: string) => void lines.push(l) } };
};
describe("roboto run when another Roboto takes its lock", () => {
  const HELD = /this workspace is now held by pid 300: this instance is stopping/g;
  const takeOver = (dir: string, home: string) => {
    writeFileSync(lockFile(dir), otherLock);
    registerInstance(home, { path: dir, pid: 300, started: NOW.toISOString(), heartbeat: NOW.toISOString() });
  };

  it("finishes the task in hand, starts no other and exits cleanly", async () => {
    const h = start({});
    const demo = new DemoAgent();
    let executed = 0;
    const runner: AgentRunner = {
      run: (req) => {
        if (req.role === "executor" && ++executed === 1) takeOver(h.dir, h.home);
        return demo.run(req);
      },
    };
    expect(await runCommand({ ...h.opts, runner }, h.out)).toBe(0);
    expect(executed).toBe(1);
    expect(h.lines.join("\n").match(HELD)).toHaveLength(1);
    expect(h.lines.join("\n")).toContain("✓ merged T1");
    expect(readFileSync(join(h.dir, "backlog.md"), "utf8")).toContain("- [ ] T2");
    expect(readFileSync(lockFile(h.dir), "utf8")).toBe(otherLock);
    expect(readInstances(h.home)).toMatchObject([{ pid: 300, heartbeat: NOW.toISOString() }]);
  });

  it("notices a takeover during a rest before it starts the next task", async () => {
    const h = start({});
    const sleep = async () => takeOver(h.dir, h.home);
    expect(await runCommand({ ...h.opts, sleep }, h.out)).toBe(0);
    expect(h.lines.join("\n").match(HELD)).toHaveLength(1);
    expect(h.lines.join("\n")).not.toContain("merged T2");
    expect(readFileSync(lockFile(h.dir), "utf8")).toBe(otherLock);
  });

  it("the timed heartbeat ends a rest and leaves the registry entry alone", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const h = start({});
      let woke = false;
      const sleep = async (_ms: number, signal: AbortSignal) => {
        takeOver(h.dir, h.home);
        vi.advanceTimersByTime(60_000);
        woke = signal.aborted;
      };
      expect(await runCommand({ ...h.opts, sleep }, h.out)).toBe(0);
      expect(woke).toBe(true);
      expect(h.lines.join("\n").match(HELD)).toHaveLength(1);
      expect(readInstances(h.home)).toMatchObject([{ pid: 300 }]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("roboto run when its heartbeat cannot write the lock", () => {
  const FAILED = /could not refresh the workspace lock/g;
  /** A directory where the lock file should be makes the write fail. */
  const breakLock = (dir: string) => {
    rmSync(lockFile(dir), { force: true });
    mkdirSync(lockFile(dir));
  };
  const mendLock = (dir: string) => rmSync(lockFile(dir), { recursive: true });

  it("warns once, keeps trying, and warns again only after a good beat", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const stop = new AbortController();
      const h = start({ signal: stop.signal });
      const warnings = () => h.lines.join("\n").match(FAILED)?.length ?? 0;
      const seen: number[] = [];
      const sleep = async () => {
        breakLock(h.dir);
        vi.advanceTimersByTime(heartbeatEveryMs * 2);
        seen.push(warnings());
        mendLock(h.dir);
        vi.advanceTimersByTime(heartbeatEveryMs);
        expect(JSON.parse(readFileSync(lockFile(h.dir), "utf8")).pid).toBe(100);
        breakLock(h.dir);
        vi.advanceTimersByTime(heartbeatEveryMs * 2);
        seen.push(warnings());
        mendLock(h.dir);
        stop.abort();
      };
      expect(await runCommand({ ...h.opts, sleep }, h.out)).toBe(0);
      expect(seen).toEqual([1, 2]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not throw when the activity log cannot be written either", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const stop = new AbortController();
      const h = start({ signal: stop.signal });
      const events = join(h.dir, ".roboto", "events.jsonl");
      const sleep = async () => {
        renameSync(events, `${events}.kept`);
        mkdirSync(events);
        breakLock(h.dir);
        vi.advanceTimersByTime(heartbeatEveryMs * 2);
        mendLock(h.dir);
        rmSync(events, { recursive: true });
        renameSync(`${events}.kept`, events);
        stop.abort();
      };
      expect(await runCommand({ ...h.opts, sleep }, h.out)).toBe(0);
      expect(h.lines.join("\n").match(FAILED)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("roboto status says whether Roboto is running", () => {
  const harness = (color: boolean) => {
    const out: string[] = [];
    const io: Env = { stdout: { write: (s) => out.push(s), isTTY: color }, stderr: { write: () => {} }, env: color ? { FORCE_COLOR: "1" } : {}, now: () => NOW, pidAlive: (p) => p === 100 };
    return { io, text: () => out.join("") };
  };
  const GREEN = "\u001b[32m";
  const RED = "\u001b[31m";

  it("not running, running, paused", async () => {
    const dir = repo();
    let h = harness(false);
    await run(["status", dir], h.io);
    expect(h.text()).toMatch(/state\s+○ not running/);

    acquireLock(dir, NOW, 100, () => true);
    h = harness(false);
    await run(["status", dir], h.io);
    expect(h.text()).toMatch(/state\s+● RUNNING\s+pid 100/);

    await run(["pause", dir], harness(false).io);
    h = harness(false);
    await run(["status", dir], h.io);
    expect(h.text()).toMatch(/state\s+● PAUSED\s+\(pid 100 is waiting/);
  });

  it("running is green and paused is red, when color is on", async () => {
    const dir = repo();
    acquireLock(dir, NOW, 100, () => true);
    let h = harness(true);
    await run(["status", dir], h.io);
    expect(h.text()).toContain(`${GREEN}● RUNNING\u001b[0m`);
    await run(["pause", dir], harness(true).io);
    h = harness(true);
    await run(["status", dir], h.io);
    expect(h.text()).toContain(`${RED}● PAUSED\u001b[0m`);
  });

  it("not running is red too: every state has a color", async () => {
    const dir = repo();
    const h = harness(true);
    await run(["status", dir], h.io);
    expect(h.text()).toContain(`${RED}○ not running\u001b[0m`);
  });

  it("no color codes when color is off", async () => {
    const dir = repo();
    acquireLock(dir, NOW, 100, () => true);
    const h = harness(false);
    await run(["status", dir], h.io);
    expect(h.text()).not.toContain("\u001b[");
  });

  it("a dead owner does not count as running, and the backlog is summarised", async () => {
    const dir = repo();
    acquireLock(dir, NOW, 999, () => true);
    const h = harness(false);
    await run(["status", dir], h.io);
    expect(h.text()).toMatch(/○ not running/);
    expect(h.text()).toMatch(/backlog\s+2 open, 0 done, 0 need you/);
    expect(instanceView(dir, NOW, () => false).running).toBe(false);
  });

  it("with no backlog, says Roboto will plan one", async () => {
    const dir = repo();
    git(dir, "rm", "-q", "backlog.md");
    const h = harness(false);
    await run(["status", dir], h.io);
    expect(h.text()).toContain("Roboto plans one from the repository");
  });
});

describe("readInstances", () => {
  it("skips an entry whose pid is not a positive integer", () => {
    const home = mkdtempSync(join(tmpdir(), "roboto-home-"));
    const at = NOW.toISOString();
    registerInstance(home, { path: "/w/ok", pid: 7, started: at, heartbeat: at });
    for (const [i, pid] of [-1, 0, 1.5].entries()) registerInstance(home, { path: `/w/bad${i}`, pid, started: at, heartbeat: at });
    const skipped: string[] = [];
    expect(readInstances(home, (f) => skipped.push(f)).map((e) => e.pid)).toEqual([7]);
    expect(skipped).toHaveLength(3);
  });
});
