import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ShellChecks } from "../src/checks.js";

const dir = () => mkdtempSync(join(tmpdir(), "roboto-checks-"));

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (ready: () => boolean) => {
  const end = Date.now() + 4000;
  while (!ready()) {
    if (Date.now() > end) throw new Error("waited too long");
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe("ShellChecks", () => {
  it("runs commands in order and reports their output", async () => {
    const r = await new ShellChecks().run(dir(), ["echo one", "echo two >&2"]);
    expect(r.ok).toBe(true);
    expect(r.output).toBe("$ echo one\none\n$ echo two >&2\ntwo\n");
  });
  it("stops at the first failure and says the exit code", async () => {
    const r = await new ShellChecks().run(dir(), ["echo a", "echo bad; exit 3", "echo never"]);
    expect(r.ok).toBe(false);
    expect(r.output).toContain("bad");
    expect(r.output).toContain("exit code 3");
    expect(r.output).not.toContain("never");
  });
  it("runs in the folder it is given", async () => {
    const d = dir();
    expect((await new ShellChecks().run(d, ["pwd"])).output).toContain(d.replace(/^\/private/, ""));
  });
  it("does not freeze the process while a command runs: timers, heartbeats and animations keep going", async () => {
    let ticks = 0;
    const timer = setInterval(() => ticks++, 20);
    await new ShellChecks().run(dir(), ["sleep 0.4"]);
    clearInterval(timer);
    expect(ticks).toBeGreaterThanOrEqual(10);
  });
  it("kills a command that takes too long, and what it started", async () => {
    const started = Date.now();
    const r = await new ShellChecks(300).run(dir(), ["sleep 30 & sleep 30"]);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(r.ok).toBe(false);
    expect(r.output).toContain("timed out");
  });
  it.each([
    { end: "echo ok", ok: true, says: "\nok\n" },
    { end: "exit 1", ok: false, says: "exit code 1" },
  ])("does not wait for a background process once the shell has exited ($end)", async ({ end, ok, says }) => {
    const d = dir();
    const started = Date.now();
    const r = await new ShellChecks(60_000).run(d, [`sleep 30 & echo $! > pid; ${end}`]);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(r.ok).toBe(ok);
    expect(r.output).toContain(says);
    expect(r.output).not.toContain("timed out");
    const pid = Number(readFileSync(join(d, "pid"), "utf8"));
    await until(() => !alive(pid));
  });
  it("does not wait for a background process that left the process group", async () => {
    const d = dir();
    // The sleeper starts its own session and holds on to the output, so the group kill cannot reach it.
    const escape = `perl -MPOSIX -e 'if (my $p = fork) { open F, ">", "pid"; print F $p; close F; print "ok\\n"; exit } POSIX::setsid(); exec "sleep", "30"'`;
    const started = Date.now();
    const r = await new ShellChecks(60_000).run(d, [escape]);
    const pid = Number(readFileSync(join(d, "pid"), "utf8"));
    try {
      expect(Date.now() - started).toBeLessThan(5000);
      expect(r.ok).toBe(true);
      expect(r.output).toContain("\nok\n");
      expect(r.output).not.toContain("timed out");
      expect(alive(pid)).toBe(true);
    } finally {
      if (alive(pid)) process.kill(pid, "SIGKILL");
    }
  });
  it("on abort kills the command and what it started, and runs nothing more", async () => {
    const d = dir();
    const ctl = new AbortController();
    const pidFile = join(d, "pids");
    const running = new ShellChecks(60_000, undefined, ctl.signal).run(d, ["sleep 30 & echo $$ $! > tmp; mv tmp pids; sleep 30", "touch next-ran"]);
    await until(() => existsSync(pidFile));
    const started = Date.now();
    ctl.abort();
    const r = await running;
    expect(Date.now() - started).toBeLessThan(5000);
    expect(r.ok).toBe(false);
    expect(r.output).toContain("stopped");
    expect(r.output).not.toContain("timed out");
    expect(existsSync(join(d, "next-ran"))).toBe(false);
    const pids = readFileSync(pidFile, "utf8").trim().split(" ").map(Number);
    expect(pids).toHaveLength(2);
    await until(() => pids.every((pid) => !alive(pid)));
  });
  it("starts nothing when the signal is already aborted", async () => {
    const d = dir();
    const r = await new ShellChecks(60_000, undefined, AbortSignal.abort()).run(d, ["touch ran"]);
    expect(r.ok).toBe(false);
    expect(r.output).toContain("stopped");
    expect(existsSync(join(d, "ran"))).toBe(false);
  });
  it("an abort is not a success, even when the shell had already exited 0", async () => {
    const d = dir();
    const ctl = new AbortController();
    const running = new ShellChecks(60_000, undefined, ctl.signal).run(d, ["sleep 30 & echo $$ > tmp; mv tmp pid"]);
    await until(() => existsSync(join(d, "pid")) && !alive(Number(readFileSync(join(d, "pid"), "utf8"))));
    ctl.abort();
    const r = await running;
    expect(r.ok).toBe(false);
    expect(r.output).toContain("stopped");
  });
  it("keeps the start and the end of a long output, and says how much was cut", async () => {
    const r = await new ShellChecks(60_000, 200).run(dir(), ["i=0; while [ $i -lt 500 ]; do echo line-$i; i=$((i+1)); done; echo FAILED-MARKER; exit 1"]);
    expect(r.ok).toBe(false);
    expect(r.output).toContain("line-0");
    expect(r.output).toContain("FAILED-MARKER");
    expect(r.output).toMatch(/\(output cut: \d+ bytes dropped\)/);
    expect(r.output).not.toContain("line-250");
    expect(r.output.length).toBeLessThan(500);
  });
  it("does not split a multi-byte character between output chunks", async () => {
    const r = await new ShellChecks().run(dir(), ["i=0; while [ $i -lt 200000 ]; do printf '\\342\\202\\254'; i=$((i+1)); done"]);
    expect(r.ok).toBe(true);
    expect(r.output).not.toContain("\uFFFD");
    expect(r.output.split("€").length - 1).toBe(200000);
  });
  it("keeps characters whole when a cut lands inside one", async () => {
    for (const max of [199, 200, 201]) {
      const r = await new ShellChecks(60_000, max).run(dir(), ["i=0; while [ $i -lt 500 ]; do printf '\\342\\202\\254\\342\\202\\254\\342\\202\\254\\n'; i=$((i+1)); done"]);
      expect(r.output).not.toContain("\uFFFD");
      expect(r.output).toMatch(/\(output cut: \d+ bytes dropped\)/);
    }
  });
  it("a command that cannot start is a failure, not a crash", async () => {
    const r = await new ShellChecks().run("/nonexistent-folder-for-roboto", ["echo hi"]);
    expect(r.ok).toBe(false);
  });
});
