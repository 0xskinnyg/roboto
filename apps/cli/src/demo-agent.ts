import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import type { AgentRunner, StepEventBody, StepRequest, StepResult } from "@roboto/core";

type Body = Exclude<StepEventBody, { type: "step.started" | "step.finished" }>;

const ok = (text: string): StepResult => ({ outcome: "success", sessionId: "demo", numTurns: 1, costUsd: 0.01, text, errors: [] });

/**
 * `roboto run --fake`: stands in for all three agents but really edits and commits a file,
 * so the whole pipeline (worktree, checks, review, merge, push) can be watched for free.
 */
export class DemoAgent implements AgentRunner {
  async *run(req: StepRequest): AsyncGenerator<Body, StepResult> {
    if (req.role === "dispatcher") {
      const first = /ready to start[^:]*: ([^\s,.]+)/.exec(req.prompt)?.[1] ?? "none";
      yield { type: "assistant.text", text: `Picking ${first}.` };
      return ok(`TASK: ${first}\nWHY: the demo agent takes the first ready task\nPLAN: 1. add a line to DEMO.md\nCHECKS: none\nRISK: low`);
    }
    if (req.role === "executor") {
      appendFileSync(join(req.cwd, "DEMO.md"), `Demo change at ${new Date().toISOString()}\n`);
      yield { type: "tool.call", tool: "Write", input: '{"file_path":"DEMO.md"}' };
      for (const args of [["add", "-A"], ["commit", "-q", "-m", "feat: demo change"]]) {
        const r = spawnSync("git", args, { cwd: req.cwd, encoding: "utf8" });
        if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr}. Set your git identity (roboto doctor).`);
      }
      return ok("CHANGED: DEMO.md, one line added\nCHECKS: none\nDOUBTS: none");
    }
    yield { type: "assistant.text", text: "Reading the diff." };
    return ok("VERDICT: approve\nREASONS: - it is a demo change\nFEEDBACK: none");
  }
}
