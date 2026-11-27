import { spawnSync } from "node:child_process";
import type { ChecksPort } from "@roboto/core";

/** Runs the project's own commands through the shell, in order, and stops at the first failure. */
export class ShellChecks implements ChecksPort {
  constructor(private readonly timeoutMs = 15 * 60_000) {}

  async run(cwd: string, commands: readonly string[]): Promise<{ ok: boolean; output: string }> {
    let output = "";
    for (const cmd of commands) {
      const r = spawnSync("sh", ["-c", cmd], { cwd, encoding: "utf8", timeout: this.timeoutMs, maxBuffer: 64 * 1024 * 1024 });
      output += `$ ${cmd}\n${r.stdout ?? ""}${r.stderr ?? ""}`;
      if (r.error) output += `\n(${r.error.message})\n`;
      if (r.status !== 0) return { ok: false, output: output + `\nexit code ${r.status ?? "none (timed out or killed)"}\n` };
    }
    return { ok: true, output };
  }
}
