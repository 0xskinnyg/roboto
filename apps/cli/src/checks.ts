import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import type { ChecksPort } from "@roboto/core";

const MAX_OUTPUT = 16 * 1024 * 1024;
const STOPPED = "stopped: the run was aborted";
/** How long output may still arrive after the shell has exited, before what it left running is killed. */
const EXIT_GRACE_MS = 1000;

/** Keeps the first half and the last half of the cap; what falls between is counted and dropped. */
class OutputBuffer {
  private head: Buffer[] = [];
  private headLen = 0;
  private tail: Buffer[] = [];
  private tailLen = 0;
  private headClosed = false;
  private dropped = 0;
  private readonly headMax: number;
  private readonly tailMax: number;

  constructor(max: number) {
    this.headMax = Math.floor(max / 2);
    this.tailMax = max - this.headMax;
  }

  /** Takes decoded text. Cuts land on character boundaries: a character that would straddle a cut is dropped whole (and counted). */
  add(text: string): void {
    let chunk = Buffer.from(text, "utf8");
    if (!this.headClosed) {
      const room = this.headMax - this.headLen;
      if (chunk.length <= room) {
        this.head.push(chunk);
        this.headLen += chunk.length;
        return;
      }
      let end = room;
      while (end > 0 && (chunk[end]! & 0xc0) === 0x80) end--;
      this.head.push(chunk.subarray(0, end));
      this.headLen += end;
      this.headClosed = true;
      chunk = chunk.subarray(end);
    }
    if (chunk.length === 0) return;
    this.tail.push(chunk);
    this.tailLen += chunk.length;
    while (this.tailLen > this.tailMax) {
      const first = this.tail[0]!;
      let cut = Math.min(this.tailLen - this.tailMax, first.length);
      while (cut < first.length && (first[cut]! & 0xc0) === 0x80) cut++;
      if (cut >= first.length) this.tail.shift();
      else this.tail[0] = first.subarray(cut);
      this.tailLen -= cut;
      this.dropped += cut;
    }
  }

  toString(): string {
    const head = Buffer.concat(this.head).toString("utf8");
    const tail = Buffer.concat(this.tail).toString("utf8");
    return this.dropped > 0 ? `${head}\n(output cut: ${this.dropped} bytes dropped)\n${tail}` : head + tail;
  }
}

/** Runs one shell command without blocking the process: the heartbeat, the Discord listener and `--watch` keep going while it runs. */
function sh(cmd: string, cwd: string, timeoutMs: number, maxOutput: number, signal?: AbortSignal): Promise<{ status: number | null; output: string; error?: string }> {
  return new Promise((done) => {
    // Its own process group, so a timeout kills the whole tree (a test runner and what it started), not just the shell.
    const child = spawn("sh", ["-c", cmd], { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const buf = new OutputBuffer(maxOutput);
    let error: string | undefined;
    // One decoder per stream: it holds back the bytes of a character split between two chunks.
    const out = new StringDecoder("utf8");
    const err = new StringDecoder("utf8");
    child.stdout.on("data", (d: Buffer) => buf.add(out.write(d)));
    child.stderr.on("data", (d: Buffer) => buf.add(err.write(d)));
    const flush = () => buf.add(out.end() + err.end());
    const killGroup = () => {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    const kill = (why: string) => {
      error = why;
      killGroup();
    };
    const timer = setTimeout(() => kill(`timed out after ${Math.round(timeoutMs / 1000)}s`), timeoutMs);
    const abort = () => (clearTimeout(timer), kill(STOPPED));
    signal?.addEventListener("abort", abort, { once: true });
    let grace: NodeJS.Timeout | undefined;
    let settled = false;
    const settle = (status: number | null, failure: string | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      signal?.removeEventListener("abort", abort);
      flush();
      done({ status, output: buf.toString(), error: failure });
    };
    child.on("error", (e) => settle(null, e.message));
    // `close` waits for every holder of the pipes, so a background process the shell left behind would hold it back.
    child.on("exit", () => {
      clearTimeout(timer);
      grace = setTimeout(() => {
        killGroup();
        // A process that left the group survives the kill: drop the pipes so `close` still fires.
        // setImmediate lets output already waiting in them be read first.
        setImmediate(() => (child.stdout.destroy(), child.stderr.destroy()));
      }, EXIT_GRACE_MS);
    });
    child.on("close", (status) => settle(status, error));
  });
}

/** Runs the project's own commands through the shell, in order, and stops at the first failure or when the signal aborts. */
export class ShellChecks implements ChecksPort {
  constructor(
    private readonly timeoutMs = 15 * 60_000,
    private readonly maxOutput = MAX_OUTPUT,
    private readonly signal?: AbortSignal,
  ) {}

  async run(cwd: string, commands: readonly string[]): Promise<{ ok: boolean; output: string }> {
    let output = "";
    for (const cmd of commands) {
      if (this.signal?.aborted) return { ok: false, output: output + `\n(${STOPPED})\n` };
      const r = await sh(cmd, cwd, this.timeoutMs, this.maxOutput, this.signal);
      output += `$ ${cmd}\n${r.output}`;
      if (r.error) output += `\n(${r.error})\n`;
      // A shell that had already exited 0 (something it started still held the output) was stopped all the same.
      if (this.signal?.aborted) return { ok: false, output: r.error === STOPPED ? output : output + `\n(${STOPPED})\n` };
      if (r.status !== 0) return { ok: false, output: output + `\nexit code ${r.status ?? "none (timed out or killed)"}\n` };
    }
    return { ok: true, output };
  }
}
