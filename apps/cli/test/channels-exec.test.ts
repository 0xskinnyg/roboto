import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { realExec } from "../src/channels.js";

const dir = () => mkdtempSync(join(tmpdir(), "roboto-exec-"));

/** Runs `command` after starting a `sleep 60` that holds stderr open. The sleep is killed afterwards. */
const withBackground = async (command: string, timeoutMs: number) => {
  const pidFile = join(dir(), "pid");
  const started = Date.now();
  let pid = 0;
  try {
    const err = await realExec(`sleep 60 & echo $! > '${pidFile}'; ${command}`, "", {}, timeoutMs).then(
      () => undefined,
      (e: Error) => e,
    );
    const ms = Date.now() - started;
    pid = Number(readFileSync(pidFile, "utf8").trim());
    expect(pid).toBeGreaterThan(0);
    // Throws if the background process is gone: only a timeout may kill it.
    process.kill(pid, 0);
    return { err, ms };
  } finally {
    pid ||= existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8").trim()) : 0;
    if (pid > 0) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already gone
      }
    }
  }
};

describe("realExec", () => {
  it("rejects with the exit code and the end of stderr", async () => {
    const err = await realExec("echo first >&2; echo last-line >&2; exit 3", "", {}).then(
      () => undefined,
      (e: Error) => e,
    );
    expect(err?.message).toContain("exited 3");
    expect(err?.message).toContain("last-line");
  });

  it("keeps the message short when a command prints 1 MB to stderr", async () => {
    const err = await realExec("head -c 1048576 /dev/zero | tr '\\0' x >&2; echo END >&2; exit 1", "", {}).then(
      () => undefined,
      (e: Error) => e,
    );
    expect(err?.message).toContain("exited 1");
    expect(err?.message).toContain("END");
    expect(err!.message.length).toBeLessThan(300);
  });

  it("resolves when the command exits 0", async () => {
    await expect(realExec("cat >/dev/null", "hello", {})).resolves.toBeUndefined();
  });

  it("resolves soon after the shell exits, leaving a background process running", async () => {
    const { err, ms } = await withBackground("exit 0", 10_000);
    expect(err).toBeUndefined();
    expect(ms).toBeLessThan(5000);
  }, 15_000);

  it("rejects with the end of stderr when a failing command leaves a background process", async () => {
    const { err, ms } = await withBackground("echo boom >&2; exit 3", 10_000);
    expect(err?.message).toContain("exited 3");
    expect(err?.message).toContain("boom");
    expect(ms).toBeLessThan(5000);
  }, 15_000);

  it("does not time out a shell that exited just before the deadline", async () => {
    // The shell exits at about 2.2s, so the grace period runs past the 3s timeout.
    const { err } = await withBackground("sleep 2.2; exit 0", 3000);
    expect(err).toBeUndefined();
  }, 15_000);

  it("kills the whole process tree on timeout", async () => {
    const marker = join(dir(), "survived");
    // The inner shell would create the marker after 1s if it were left running.
    const err = await realExec(`(sleep 1; touch '${marker}') & wait`, "", {}, 200).then(
      () => undefined,
      (e: Error) => e,
    );
    expect(err?.message).toContain("timed out");
    await new Promise((r) => setTimeout(r, 1500));
    expect(existsSync(marker)).toBe(false);
  });

  it("leaves no child process running after a timeout", async () => {
    const pidFile = join(dir(), "pid");
    let pid = 0;
    try {
      const err = await realExec(`sleep 30 & echo $! > '${pidFile}'; wait`, "", {}, 200).then(
        () => undefined,
        (e: Error) => e,
      );
      expect(err?.message).toContain("timed out");
      pid = Number(readFileSync(pidFile, "utf8").trim());
      expect(pid).toBeGreaterThan(0);
      let gone = false;
      for (let i = 0; i < 20 && !gone; i++) {
        try {
          process.kill(pid, 0);
          await new Promise((r) => setTimeout(r, 50));
        } catch (e) {
          gone = (e as NodeJS.ErrnoException).code === "ESRCH";
          if (!gone) throw e;
        }
      }
      expect(gone).toBe(true);
    } finally {
      if (pid > 0) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // already gone
        }
      }
    }
  }, 5000);
});
