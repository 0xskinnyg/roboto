import { spawn } from "node:child_process";
import type { ChecksPort } from "@roboto/core";

const MAX_OUTPUT = 16 * 1024 * 1024;

/** Runs one shell command without blocking the process: the heartbeat, the Discord listener and `--watch` keep going while it runs. */
function sh(cmd: string, cwd: string, timeoutMs: number): Promise<{ status: number | null; output: string; error?: string }> {
  return new Promise((done) => {
    // Its own process group, so a timeout kills the whole tree (a test runner and what it started), not just the shell.
    const child = spawn("sh", ["-c", cmd], { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let error: string | undefined;
    const take = (d: Buffer) => {
      if (output.length < MAX_OUTPUT) output += d.toString("utf8");
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    const timer = setTimeout(() => {
      error = `timed out after ${Math.round(timeoutMs / 1000)}s`;
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, timeoutMs);
    child.on("error", (e) => (clearTimeout(timer), done({ status: null, output, error: e.message })));
    child.on("close", (status) => (clearTimeout(timer), done({ status, output, error })));
  });
}

/** Runs the project's own commands through the shell, in order, and stops at the first failure. */
export class ShellChecks implements ChecksPort {
  constructor(private readonly timeoutMs = 15 * 60_000) {}

  async run(cwd: string, commands: readonly string[]): Promise<{ ok: boolean; output: string }> {
    let output = "";
    for (const cmd of commands) {
      const r = await sh(cmd, cwd, this.timeoutMs);
      output += `$ ${cmd}\n${r.output}`;
      if (r.error) output += `\n(${r.error})\n`;
      if (r.status !== 0) return { ok: false, output: output + `\nexit code ${r.status ?? "none (timed out or killed)"}\n` };
    }
    return { ok: true, output };
  }
}
