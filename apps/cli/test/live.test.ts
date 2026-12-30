import { FakeAgent } from "@roboto/core";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { UserError } from "../src/commands.js";
import { loadConfig } from "../src/commands.js";
import { setConfig, setTomlValue, showConfig, toTomlValue } from "../src/config-cmd.js";
import { run, type Env } from "../src/main.js";
import { runCommand } from "../src/run.js";
import { stopCommand } from "../src/stop.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function project(config = "push_after_merge = false\nstep_delay_seconds = 3600  # rest\n") {
  const dir = mkdtempSync(join(tmpdir(), "roboto-live-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test Person");
  git(dir, "config", "user.email", "test@example.com");
  writeFileSync(join(dir, "roboto.toml"), config);
  writeFileSync(join(dir, "backlog.md"), "# Backlog\n- [ ] T1 First task\n- [ ] T2 Second task\n- [ ] T3 Third task\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "chore: start");
  return dir;
}

const NOW = () => new Date("2026-11-27T12:00:00Z");
const sink = () => {
  const out: string[] = [];
  return { out: { line: (s = "") => void out.push(s) }, text: () => out.join("\n") };
};
/** A rest that only ends when it is woken or the run is stopped, so a test never waits for real. */
const restsUntilWoken = (onRest: (n: number) => void) => {
  let n = 0;
  const ms: number[] = [];
  const sleep = (m: number, signal: AbortSignal) =>
    new Promise<void>((done) => {
      ms.push(m);
      onRest(++n);
      if (signal.aborted) return done();
      const t = setTimeout(done, 8000);
      signal.addEventListener("abort", () => (clearTimeout(t), done()), { once: true });
    });
  return { sleep, ms };
};

describe("changing roboto.toml in place", () => {
  it("replaces a value and keeps its comment and every other line", () => {
    const t = "# top\npush_after_merge = false\nstep_delay_seconds = 3600  # rest\n[budget]\ndaily_usd = 5\n";
    expect(setTomlValue(t, "step_delay_seconds", "0")).toBe("# top\npush_after_merge = false\nstep_delay_seconds = 0  # rest\n[budget]\ndaily_usd = 5\n");
    expect(setTomlValue(t, "budget.daily_usd", "12.5")).toContain("[budget]\ndaily_usd = 12.5\n");
  });

  it("adds a missing value in its own table, or creates the table", () => {
    expect(setTomlValue("a = 1\n[checks]\nx = 1\n", "tick_seconds", "30")).toBe("a = 1\ntick_seconds = 30\n[checks]\nx = 1\n");
    expect(setTomlValue("a = 1\n", "budget.daily_usd", "9")).toBe("a = 1\n\n[budget]\ndaily_usd = 9\n");
  });

  it("finds a table header that has a comment or inner spaces", () => {
    expect(setTomlValue("[budget] # x\ndaily_usd = 1\n", "budget.daily_usd", "5")).toBe("[budget] # x\ndaily_usd = 5\n");
    expect(setTomlValue("[ budget ]\ndaily_usd = 1\n", "budget.daily_usd", "5")).toBe("[ budget ]\ndaily_usd = 5\n");
    expect(setTomlValue("[budget]  # money\nenforce = true\n", "budget.daily_usd", "5")).toBe("[budget]  # money\nenforce = true\ndaily_usd = 5\n");
    expect(setTomlValue("[notify.discord]\nchannel_id = \"1\"\n", "notify.discord.channel_id", "\"2\"")).toBe("[notify.discord]\nchannel_id = \"2\"\n");
  });

  it("keeps the comment on an existing key in a commented table", () => {
    expect(setTomlValue("[budget] # x\ndaily_usd = 1 # cap\n", "budget.daily_usd", "5")).toBe("[budget] # x\ndaily_usd = 5 # cap\n");
  });

  it("appends a missing table only once", () => {
    const out = setTomlValue("a = 1\n", "budget.daily_usd", "9");
    expect(out.match(/\[budget\]/g)).toHaveLength(1);
  });

  it("replaces a value in a CRLF file, with and without a trailing comment", () => {
    expect(setTomlValue("[budget]\r\ndaily_usd = 5 # cap\r\nenforce = true\r\n", "budget.daily_usd", "9")).toBe("[budget]\r\ndaily_usd = 9 # cap\r\nenforce = true\r\n");
    expect(setTomlValue("[budget]\r\ndaily_usd = 5\r\nenforce = true\r\n", "budget.daily_usd", "9")).toBe("[budget]\r\ndaily_usd = 9\r\nenforce = true\r\n");
  });

  it("adds a key to a CRLF file with CRLF endings", () => {
    expect(setTomlValue("[budget]\r\nenforce = true\r\n", "budget.daily_usd", "9")).toBe("[budget]\r\nenforce = true\r\ndaily_usd = 9\r\n");
    expect(setTomlValue("[budget]\r\nenforce = true\r\n\r\n[checks]\r\nx = 1\r\n", "budget.daily_usd", "9")).toBe("[budget]\r\nenforce = true\r\ndaily_usd = 9\r\n\r\n[checks]\r\nx = 1\r\n");
    expect(setTomlValue("a = 1\r\n[checks]\r\nx = 1\r\n", "tick_seconds", "30")).toBe("a = 1\r\ntick_seconds = 30\r\n[checks]\r\nx = 1\r\n");
  });

  it("adds a new table to a CRLF file with CRLF endings", () => {
    expect(setTomlValue("a = 1\r\n", "budget.daily_usd", "9")).toBe("a = 1\r\n\r\n[budget]\r\ndaily_usd = 9\r\n");
    expect(setTomlValue("a = 1\r\n\r\n\r\n", "budget.daily_usd", "9")).toBe("a = 1\r\n\r\n[budget]\r\ndaily_usd = 9\r\n");
    expect(setTomlValue("a = 1\r\nb = 2", "budget.daily_usd", "9")).toBe("a = 1\r\nb = 2\r\n\r\n[budget]\r\ndaily_usd = 9\r\n");
  });

  it("understands times, and refuses nonsense", () => {
    expect(toTomlValue("step_delay_seconds", "now")).toBe("0");
    expect(toTomlValue("step_delay_seconds", "30m")).toBe("1800");
    expect(toTomlValue("step_delay_seconds", "2h")).toBe("7200");
    expect(() => toTomlValue("step_delay_seconds", "soon")).toThrow(UserError);
    expect(() => toTomlValue("push_after_merge", "yes")).toThrow(UserError);
  });

  it("does not save a value the config would reject, or an unknown name", () => {
    const dir = project();
    const before = readFileSync(join(dir, "roboto.toml"), "utf8");
    expect(() => setConfig(dir, "stall_runs", "0", NOW(), sink().out)).toThrow(/not saved/); // the minimum is 1
    expect(() => setConfig(dir, "base_branch", "dev", NOW(), sink().out)).toThrow(/cannot be changed here/);
    expect(readFileSync(join(dir, "roboto.toml"), "utf8")).toBe(before);
  });

  it("pacing settings go to local.toml too, so a clone stays clean", () => {
    const dir = project();
    setConfig(dir, "tick_seconds", "0", NOW(), sink().out);
    setConfig(dir, "step_delay_seconds", "0", NOW(), sink().out);
    expect(git(dir, "status", "--porcelain")).not.toContain("roboto.toml");
    const cfg = loadConfig(dir);
    expect(cfg.tick_seconds).toBe(0);
    expect(cfg.step_delay_seconds).toBe(0);
  });

  it("budget settings go to this machine's local.toml and leave roboto.toml alone; enforce = false removes every cap", () => {
    const dir = project();
    const before = readFileSync(join(dir, "roboto.toml"), "utf8");
    setConfig(dir, "budget.daily_usd", "10", NOW(), sink().out);
    setConfig(dir, "budget.enforce", "false", NOW(), sink().out);
    expect(readFileSync(join(dir, "roboto.toml"), "utf8")).toBe(before);
    expect(readFileSync(join(dir, ".roboto", "local.toml"), "utf8")).toMatch(/daily_usd = 10[\s\S]*enforce = false/);
    const cfg = loadConfig(dir);
    expect(cfg.budget.daily_usd).toBe(Infinity);
    expect(cfg.budget.global_daily_usd).toBe(Infinity);
  });

  it("never shows Infinity while enforce is false, and shows the saved cap once it is on", () => {
    const dir = project();
    const off = sink();
    setConfig(dir, "budget.enforce", "false", NOW(), off.out, () => false);
    expect(off.text()).not.toContain("Infinity");

    const set = sink();
    setConfig(dir, "budget.daily_usd", "5", NOW(), set.out, () => false);
    expect(set.text()).not.toContain("Infinity");
    expect(set.text()).toContain("5 saved");
    expect(set.text()).toContain("roboto config set budget.enforce true");

    const shown = sink();
    showConfig(dir, shown.out);
    expect(shown.text()).not.toContain("Infinity");
    expect(shown.text()).toMatch(/budget\.daily_usd +no limit /);

    setConfig(dir, "budget.enforce", "true", NOW(), sink().out, () => false);
    const on = sink();
    showConfig(dir, on.out);
    expect(on.text()).toMatch(/budget\.daily_usd +5 /);
  });

  it("the CLI sets it and says whether a Roboto will pick it up", async () => {
    const dir = project();
    const out: string[] = [];
    const io: Env = { stdout: { write: (s) => void out.push(s) }, stderr: { write: (s) => void out.push(s) }, env: {}, now: NOW };
    expect(await run(["config", "set", "step_delay_seconds", "0", "-d", dir], io)).toBe(0);
    expect(readFileSync(join(dir, ".roboto", "local.toml"), "utf8")).toContain("step_delay_seconds = 0"); // pacing is this machine's, not the repository's
    expect(readFileSync(join(dir, "roboto.toml"), "utf8")).toContain("step_delay_seconds = 3600"); // the tracked file is untouched
    expect(out.join("")).toContain("not running");
  });
});

describe("a running Roboto", () => {
  it("rests are ended by a settings change, and the new settings are used", async () => {
    const dir = project();
    const ctl = new AbortController();
    const s = sink();
    const rests = restsUntilWoken((n) => {
      if (n === 1) setTimeout(() => setConfig(dir, "step_delay_seconds", "0", NOW(), sink().out), 50);
      if (n === 2) ctl.abort();
    });
    const t0 = Date.now();
    await runCommand({ dir, once: false, fake: true, now: NOW, signal: ctl.signal, sleep: rests.sleep }, s.out);
    expect(Date.now() - t0).toBeLessThan(6000); // it did not sit out the first rest
    expect(rests.ms.slice(0, 2)).toEqual([3_600_000, 600_000]); // a delay of 0 is no rest at all: the next sleep is the idle wait after T2
    expect(s.text()).toContain("settings reloaded");
    expect(s.text()).toContain("✓ merged T2"); // it carried on at once
  });

  it("a broken edit is reported and the old settings stay", async () => {
    const dir = project();
    const ctl = new AbortController();
    const s = sink();
    const rests = restsUntilWoken((n) => {
      if (n === 1) setTimeout(() => writeFileSync(join(dir, "roboto.toml"), "step_delay_seconds = banana\n"), 50);
      if (n === 2) ctl.abort();
    });
    await runCommand({ dir, once: false, fake: true, now: NOW, signal: ctl.signal, sleep: rests.sleep }, s.out);
    expect(s.text()).toContain("not valid, so the old settings stay");
    expect(rests.ms[1]).toBe(3_600_000);
  });

  it("an edit to roboto.toml does not count as uncommitted work", async () => {
    const dir = project();
    setConfig(dir, "push_after_merge", "true", NOW(), sink().out);
    expect(git(dir, "status", "--porcelain")).toContain("roboto.toml");
    const s = sink();
    expect(await runCommand({ dir, once: true, fake: true, now: NOW, signal: new AbortController().signal }, s.out)).toBe(0);
    expect(s.text()).toContain("✓ merged T1");
  });

  it("`roboto stop` ends a resting Roboto at once, and is not left behind for the next start", async () => {
    const dir = project();
    const s = sink();
    const rests = restsUntilWoken((n) => {
      if (n === 1) setTimeout(() => stopCommand(dir, { now: false }, NOW(), sink().out), 50);
    });
    const code = await runCommand({ dir, once: false, fake: true, now: NOW, signal: new AbortController().signal, sleep: rests.sleep }, s.out);
    expect(code).toBe(0);
    expect(s.text()).toContain("stopped by `roboto stop`");
    expect(rests.ms).toHaveLength(1);
    expect(existsSync(join(dir, ".roboto", "STOP"))).toBe(false);
    // a stop left over from before is ignored by the next start
    writeFileSync(join(dir, ".roboto", "STOP"), "old\n");
    expect(await runCommand({ dir, once: true, fake: true, now: NOW, signal: new AbortController().signal }, sink().out)).toBe(0);
  });

  it("stop says so when nothing is running, and --now ends the process", () => {
    const dir = project();
    const s = sink();
    stopCommand(dir, { now: false }, NOW(), s.out);
    expect(s.text()).toContain("not running");
    expect(existsSync(join(dir, ".roboto", "STOP"))).toBe(false);
  });
});

describe("roboto stop --now", () => {
  it("ends the running process", () => {
    const dir = project();
    const held: number[] = [];
    // a Roboto that holds the workspace
    writeFileSync(join(dir, ".roboto-test"), "");
    const lock = join(dir, ".roboto");
    execFileSync("mkdir", ["-p", lock]);
    writeFileSync(join(lock, "instance.lock"), JSON.stringify({ pid: 4242, startedAt: NOW().toISOString(), heartbeatAt: NOW().toISOString() }));
    const s = sink();
    stopCommand(dir, { now: true }, NOW(), s.out, () => true, (pid, sig) => void held.push(pid, sig === "SIGTERM" ? 1 : 0));
    expect(held).toEqual([4242, 1]);
    expect(s.text()).toContain("now");
  });
  it("never signals a lock holding a pid below 1", () => {
    const dir = project();
    const lock = join(dir, ".roboto");
    execFileSync("mkdir", ["-p", lock]);
    const calls: number[] = [];
    for (const pid of [-1, 0]) {
      writeFileSync(join(lock, "instance.lock"), JSON.stringify({ pid, startedAt: NOW().toISOString(), heartbeatAt: NOW().toISOString() }));
      stopCommand(dir, { now: true }, NOW(), sink().out, () => true, (p) => void calls.push(p));
    }
    expect(calls).toEqual([]);
  });
  const held = () => {
    const dir = project();
    const lock = join(dir, ".roboto");
    execFileSync("mkdir", ["-p", lock]);
    writeFileSync(join(lock, "instance.lock"), JSON.stringify({ pid: 4242, startedAt: NOW().toISOString(), heartbeatAt: NOW().toISOString() }));
    return dir;
  };
  const failing = (code: string) => () => {
    throw Object.assign(new Error(`kill ${code}`), { code });
  };
  it("reports a process that is already gone (ESRCH) without throwing", () => {
    const s = sink();
    expect(() => stopCommand(held(), { now: true }, NOW(), s.out, () => true, failing("ESRCH"))).not.toThrow();
    expect(s.text()).toContain("Roboto (pid 4242) was already gone.");
    expect(s.text()).not.toContain("stopping");
  });
  it("refuses with a UserError when the process belongs to another user (EPERM)", () => {
    const s = sink();
    const dir = held();
    expect(() => stopCommand(dir, { now: true }, NOW(), s.out, () => true, failing("EPERM"))).toThrow(UserError);
    expect(() => stopCommand(dir, { now: true }, NOW(), s.out, () => true, failing("EPERM"))).toThrow(/another user/);
    expect(s.text()).not.toContain("stopping");
  });
  it("rethrows any other kill error", () => {
    expect(() => stopCommand(held(), { now: true }, NOW(), sink().out, () => true, failing("EIO"))).toThrow(/EIO/);
  });
});

describe("roboto run --watch keeps Roboto running when you leave", () => {
  it("Ctrl-C leaves the view; Roboto goes on, until `roboto stop`", async () => {
    const dir = project("push_after_merge = false\nstep_delay_seconds = 3600\n");
    const out: string[] = [];
    const stopRun = new AbortController();
    let running: Promise<number> | undefined;
    const rest = (ms: number, signal: AbortSignal) => new Promise<void>((r) => { const t = setTimeout(r, Math.min(ms, 20)); signal.addEventListener("abort", () => (clearTimeout(t), r()), { once: true }); });
    const io: Env = {
      stdout: { write: (s) => void out.push(s), isTTY: true },
      stderr: { write: (s) => void out.push(s) },
      env: {},
      now: () => new Date(),
      sleep: rest,
      columns: () => 80,
      // what `roboto run` in the background would do: a separate run that this command does not own
      detach: ({ dir: d, fake }) => {
        running = runCommand({ dir: d, once: false, fake, now: () => new Date(), signal: stopRun.signal, sleep: (ms, sig) => new Promise<void>((r) => { const t = setTimeout(r, Math.min(ms, 8000)); sig.addEventListener("abort", () => (clearTimeout(t), r()), { once: true }); }) }, { line: () => {} });
      },
    };
    const view = run(["run", dir, "--fake", "--watch"], io);
    setTimeout(() => process.emit("SIGINT"), 1500); // the person presses Ctrl-C
    expect(await view).toBe(0);
    const text = out.join("");
    expect(text).toContain("Roboto keeps running");
    expect(text).toContain("Ctrl-C leaves; Roboto keeps running");
    // it is still going: not paused, not stopped
    expect(existsSync(join(dir, ".roboto", "PAUSE"))).toBe(false);
    expect(existsSync(join(dir, ".roboto", "instance.lock"))).toBe(true);
    stopCommand(dir, { now: false }, new Date(), { line: () => {} });
    expect(await running).toBe(0);
  }, 30_000);

  it("says so, with what the process printed, when Roboto cannot start", async () => {
    const dir = project();
    const out: string[] = [];
    const io: Env = {
      stdout: { write: (s) => void out.push(s), isTTY: true },
      stderr: { write: (s) => void out.push(s) },
      env: {},
      now: () => new Date(),
      sleep: () => Promise.resolve(),
      columns: () => 80,
      detach: ({ dir: d }) => writeFileSync(join(d, ".roboto-run-failed"), ""), // nothing starts
    };
    execFileSync("mkdir", ["-p", join(dir, ".roboto")]);
    writeFileSync(join(dir, ".roboto", "run.log"), "roboto: uncommitted changes: x\n");
    expect(await run(["run", dir, "--watch"], io)).toBe(1);
    expect(out.join("")).toContain("Roboto did not start");
    expect(out.join("")).toContain("uncommitted changes: x");
  }, 30_000);
});

describe("roboto run and roboto start", () => {
  const tty = (dir: string, detached: string[]): { io: Env; out: string[] } => {
    const out: string[] = [];
    const io: Env = {
      stdout: { write: (s) => void out.push(s), isTTY: true },
      stderr: { write: (s) => void out.push(s) },
      env: { ROBOTO_HOME: mkdtempSync(join(tmpdir(), "roboto-home-")) }, // never the real ~/.roboto: its machine cap would stop the run
      now: () => new Date(),
      sleep: (ms, signal) => new Promise<void>((r) => { const t = setTimeout(r, Math.min(ms, 20)); signal.addEventListener("abort", () => (clearTimeout(t), r()), { once: true }); }),
      columns: () => 100,
      rows: () => 40,
      detach: ({ dir: d }) => {
        detached.push(d);
        // stands in for the background process
        void runCommand({ dir: d, once: false, fake: true, now: () => new Date(), signal: new AbortController().signal, sleep: (ms, sig) => new Promise<void>((r) => { const t = setTimeout(r, Math.min(ms, 8000)); sig.addEventListener("abort", () => (clearTimeout(t), r()), { once: true }); }) }, { line: () => {} });
      },
    };
    return { io, out };
  };

  for (const name of ["run", "start"]) {
    it(`\`roboto ${name}\` in a terminal starts Roboto in the background; Ctrl-C only leaves`, async () => {
      const dir = project("push_after_merge = false\nstep_delay_seconds = 3600\n");
      const detached: string[] = [];
      const h = tty(dir, detached);
      const view = run([name, dir, "--fake"], h.io); // no --watch
      setTimeout(() => process.emit("SIGINT"), 1500);
      expect(await view).toBe(0);
      expect(detached).toHaveLength(1);
      expect(h.out.join("")).toContain("Roboto keeps running");
      expect(existsSync(join(dir, ".roboto", "instance.lock"))).toBe(true); // still going
      expect(existsSync(join(dir, ".roboto", "STOP"))).toBe(false);
      stopCommand(dir, { now: false }, new Date(), { line: () => {} });
      await new Promise((r) => setTimeout(r, 1500));
      expect(existsSync(join(dir, ".roboto", "instance.lock"))).toBe(false);
    }, 30_000);
  }

  it("--foreground, a single run, or no terminal keep it in this window", async () => {
    for (const args of [["--foreground", "--once"], ["--once"]]) {
      const dir = project("push_after_merge = false\n");
      const detached: string[] = [];
      const h = tty(dir, detached);
      expect(await run(["run", dir, "--fake", ...args], h.io)).toBe(0);
      expect(detached).toHaveLength(0);
      expect(h.out.join("")).toContain("✓ merged T1");
    }
  }, 30_000);
});

describe("tick_seconds = 0", () => {
  it("is allowed, and an idle Roboto waits only the short floor, quietly, never 0 (no tight loop)", async () => {
    const dir = project();
    setConfig(dir, "tick_seconds", "0", NOW(), sink().out);
    setConfig(dir, "step_delay_seconds", "0", NOW(), sink().out);
    const ctl = new AbortController();
    const s = sink();
    const rests = restsUntilWoken((n) => { if (n === 1) ctl.abort(); });
    await runCommand({ dir, once: false, fake: true, now: NOW, signal: ctl.signal, sleep: rests.sleep }, s.out);
    expect(rests.ms[0]).toBe(5_000);
    expect(s.text()).not.toContain("checking again soon");
    expect(s.text()).not.toContain("resting before");
  });
});

describe("an idle Roboto that keeps looking", () => {
  it("says why it is idle once, however many times it looks again", async () => {
    const dir = project("push_after_merge = false\nstep_delay_seconds = 0\ntick_seconds = 0\nimprove = true\n");
    writeFileSync(join(dir, "backlog.md"), "# Backlog\n- [x] D1 Already done\n- [!] H1 Needs a decision\n- [ ] T1 Waits on it (after: H1)\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "chore: blocked");
    const ctl = new AbortController();
    const s = sink();
    const ms: number[] = [];
    const sleep = async (m: number) => { ms.push(m); if (ms.length >= 4) ctl.abort(); };
    await runCommand({ dir, once: false, fake: true, now: NOW, signal: ctl.signal, sleep }, s.out);
    expect(ms.length).toBeGreaterThanOrEqual(4); // it did look again, every 5 s
    expect(s.text().match(/idle: audited the project and found nothing/g)).toHaveLength(1);
  });
});

describe("a used-up usage window", () => {
  it("is waited out for a quarter of an hour, said once, and never counts toward a stall", async () => {
    const dir = project("push_after_merge = false\nstep_delay_seconds = 0\ntick_seconds = 0\nstall_runs = 2\n");
    const ctl = new AbortController();
    const s = sink();
    const ms: number[] = [];
    const sleep = async (m: number) => { ms.push(m); if (ms.length >= 4) ctl.abort(); };
    const runner = new FakeAgent([{ type: "assistant.text", text: "You've hit your 5-hour limit · resets 12:40am (America/Sao_Paulo)" }]);
    await runCommand({ dir, once: false, fake: false, runner, now: NOW, signal: ctl.signal, sleep }, s.out);
    expect(ms.slice(0, 3)).toEqual([900_000, 900_000, 900_000]);
    expect(s.text()).not.toContain("stall");
    expect(s.text().match(/usage limit reached/g)!.length).toBeGreaterThanOrEqual(1);
  });
});

describe("a stall that ends", () => {
  it("is waited out and then tried again: after the wait the old failures no longer count", async () => {
    const dir = project("push_after_merge = false\nstep_delay_seconds = 0\ntick_seconds = 0\nstall_runs = 2\nimprove = false\n");
    const ctl = new AbortController();
    const s = sink();
    let t = 0;
    const clock = () => new Date(Date.parse("2026-11-27T12:00:00Z") + ++t * 1000); // time moves, as it does for real
    let naps = 0;
    const sleep = async () => { if (++naps >= 40) ctl.abort(); };
    const runner = new FakeAgent([{ type: "assistant.text", text: "no task line here" }]); // every dispatch fails: no merge, ever
    await runCommand({ dir, once: false, fake: false, runner, now: clock, signal: ctl.signal, sleep }, s.out);
    expect(s.text()).toContain("stall: not giving up");
    // Without the fix the second stall onwards makes no new attempt: the dispatcher is asked only until the first stall.
    const stalls = s.text().match(/stall: not giving up/g)!.length;
    expect(stalls).toBeGreaterThanOrEqual(2);
    expect(runner.requests.filter((r) => r.role === "dispatcher").length).toBeGreaterThan(2 * stalls - 1);
  }, 15_000);
});
