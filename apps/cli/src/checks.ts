import { spawn } from "node:child_process";
import type { ChecksPort } from "@roboto/core";

const MAX_OUTPUT = 16 * 1024 * 1024;

/** Keeps the first half and the last half of the cap; what falls between is counted and dropped. */
class OutputBuffer {
  private head: Buffer[] = [];
  private headLen = 0;
  private tail: Buffer[] = [];
  private tailLen = 0;
  private dropped = 0;
  private readonly headMax: number;
  private readonly tailMax: number;

  constructor(max: number) {
    this.headMax = Math.floor(max / 2);
    this.tailMax = max - this.headMax;
  }

  add(chunk: Buffer): void {
    if (this.headLen < this.headMax) {
      const room = this.headMax - this.headLen;
      this.head.push(chunk.subarray(0, room));
      this.headLen += Math.min(room, chunk.length);
      chunk = chunk.subarray(room);
    }
    if (chunk.length === 0) return;
    this.tail.push(chunk);
    this.tailLen += chunk.length;
    while (this.tailLen > this.tailMax) {
      const first = this.tail[0]!;
      const over = this.tailLen - this.tailMax;
      if (first.length <= over) {
        this.tail.shift();
        this.tailLen -= first.length;
        this.dropped += first.length;
      } else {
        this.tail[0] = first.subarray(over);
        this.tailLen -= over;
        this.dropped += over;
      }
    }
  }

  toString(): string {
    const head = Buffer.concat(this.head).toString("utf8");
    const tail = Buffer.concat(this.tail).toString("utf8");
    return this.dropped > 0 ? `${head}\n(output cut: ${this.dropped} bytes dropped)\n${tail}` : head + tail;
  }
}

/** Runs one shell command without blocking the process: the heartbeat, the Discord listener and `--watch` keep going while it runs. */
function sh(cmd: string, cwd: string, timeoutMs: number, maxOutput: number): Promise<{ status: number | null; output: string; error?: string }> {
  return new Promise((done) => {
    // Its own process group, so a timeout kills the whole tree (a test runner and what it started), not just the shell.
    const child = spawn("sh", ["-c", cmd], { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const buf = new OutputBuffer(maxOutput);
    let error: string | undefined;
    const take = (d: Buffer) => buf.add(d);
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
    child.on("error", (e) => (clearTimeout(timer), done({ status: null, output: buf.toString(), error: e.message })));
    child.on("close", (status) => (clearTimeout(timer), done({ status, output: buf.toString(), error })));
  });
}

/** Runs the project's own commands through the shell, in order, and stops at the first failure. */
export class ShellChecks implements ChecksPort {
  constructor(
    private readonly timeoutMs = 15 * 60_000,
    private readonly maxOutput = MAX_OUTPUT,
  ) {}

  async run(cwd: string, commands: readonly string[]): Promise<{ ok: boolean; output: string }> {
    let output = "";
    for (const cmd of commands) {
      const r = await sh(cmd, cwd, this.timeoutMs, this.maxOutput);
      output += `$ ${cmd}\n${r.output}`;
      if (r.error) output += `\n(${r.error})\n`;
      if (r.status !== 0) return { ok: false, output: output + `\nexit code ${r.status ?? "none (timed out or killed)"}\n` };
    }
    return { ok: true, output };
  }
}
