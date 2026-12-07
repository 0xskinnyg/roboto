import type { Codex, ThreadEvent, ThreadOptions, Usage } from "@openai/codex-sdk";
import { clip, estimateCost, type AgentRunner, type Price, type StepEventBody, type StepRequest, type StepResult } from "@roboto/core";
import type { AgentSpec } from "@roboto/shared";

type Body = Exclude<StepEventBody, { type: "step.started" | "step.finished" }>;
type SandboxMode = NonNullable<ThreadOptions["sandboxMode"]>;

const WRITE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/** How far a Codex agent may reach: what its file says, else read-only for a role that cannot write. */
export function sandboxFor(spec: AgentSpec): SandboxMode {
  if (spec.sandbox) return spec.sandbox;
  const canWrite = spec.tools.some((t) => WRITE_TOOLS.has(t)) && spec.permissionMode !== "plan" && spec.permissionMode !== "dontAsk";
  return canWrite ? "workspace-write" : "read-only";
}

/** The Codex thread options for one step. Pure, so a test can check them without Codex running. */
export function buildThreadOptions(req: StepRequest): ThreadOptions {
  const o: ThreadOptions = {
    model: req.spec.model,
    workingDirectory: req.cwd,
    sandboxMode: sandboxFor(req.spec),
    approvalPolicy: "never", // nobody is there to approve anything
  };
  if (req.spec.effort) o.modelReasoningEffort = req.spec.effort;
  return o;
}

/** Codex has no system prompt: the role prompt goes in front of the task. Later rounds on a resumed thread need only the task. */
export function inputFor(req: StepRequest): string {
  return req.resume ? req.prompt : `${req.spec.prompt}\n\n---\n\n${req.prompt}`;
}

/** One Codex event as zero or more Roboto events. */
export function eventsFrom(e: ThreadEvent): Body[] {
  if (e.type !== "item.completed") return [];
  const item = e.item;
  switch (item.type) {
    case "agent_message":
      return item.text.trim() === "" ? [] : [{ type: "assistant.text", text: clip(item.text) }];
    case "command_execution":
      return [
        { type: "tool.call", tool: "Bash", input: clip(JSON.stringify({ command: item.command })) },
        { type: "tool.result", ok: item.exit_code === 0, output: clip(item.aggregated_output) },
      ];
    case "file_change":
      return [
        { type: "tool.call", tool: "FileChange", input: clip(JSON.stringify(item.changes)) },
        { type: "tool.result", ok: item.status === "completed", output: item.status },
      ];
    case "mcp_tool_call":
      return [
        { type: "tool.call", tool: `${item.server}.${item.tool}`, input: clip(JSON.stringify(item.arguments ?? {})) },
        { type: "tool.result", ok: item.status === "completed" && !item.error, output: clip(item.error?.message ?? JSON.stringify(item.result?.structured_content ?? item.result?.content ?? "")) },
      ];
    default:
      return []; // reasoning, web searches, to-do lists: not shown
  }
}

export interface CodexRunnerOptions {
  env?: NodeJS.ProcessEnv;
  /** Prices per model, from `[pricing]` in roboto.toml. */
  prices?: Readonly<Record<string, Price>>;
  /** What a step of an unpriced model is charged. */
  unpricedStepUsd?: number;
  /** Loads the SDK. Replaced in tests. */
  load?: () => Promise<{ Codex: typeof Codex }>;
}

const toUsage = (u: Usage | null) =>
  u && { inputTokens: u.input_tokens, cachedInputTokens: u.cached_input_tokens, cacheWriteInputTokens: u.cache_write_input_tokens, outputTokens: u.output_tokens, reasoningOutputTokens: u.reasoning_output_tokens };

/**
 * Runs a step as one Codex thread (GPT models). Codex reports tokens, not dollars, so cost is estimated
 * from the prices in roboto.toml. It has no turn or budget limit of its own: a runaway step is bounded
 * by the step timeout, and `maxBudgetUsd` is checked against the estimate after the step, not during it.
 */
export class CodexRunner implements AgentRunner {
  constructor(private readonly opts: CodexRunnerOptions = {}) {}

  async *run(req: StepRequest): AsyncGenerator<Body, StepResult> {
    const env = this.opts.env ?? process.env;
    const { Codex } = await (this.opts.load ?? (() => import("@openai/codex-sdk")))();
    const apiKey = env.CODEX_API_KEY ?? env.OPENAI_API_KEY;
    const clean = Object.fromEntries(Object.entries(env).filter((kv): kv is [string, string] => typeof kv[1] === "string"));
    const codex = new Codex({ env: clean, ...(apiKey ? { apiKey } : {}) }); // no key: Codex uses its own `codex login`
    const options = buildThreadOptions(req);
    const thread = req.resume ? codex.resumeThread(req.resume, options) : codex.startThread(options);

    let sessionId: string | null = req.resume ?? null;
    let usage: Usage | null = null;
    let turns = 0;
    let text: string | null = null;
    const errors: string[] = [];
    try {
      const { events } = await thread.runStreamed(inputFor(req), { signal: req.signal });
      for await (const e of events) {
        if (e.type === "thread.started") sessionId = e.thread_id;
        else if (e.type === "turn.started") turns++;
        else if (e.type === "turn.completed") usage = e.usage;
        else if (e.type === "turn.failed") errors.push(e.error.message);
        else if (e.type === "error") errors.push(e.message);
        else if (e.type === "item.completed" && e.item.type === "agent_message") text = e.item.text;
        yield* eventsFrom(e);
      }
    } catch (err) {
      if (!req.signal?.aborted) errors.push((err as Error).message);
    }

    const est = estimateCost(req.spec.model, toUsage(usage), this.opts.prices ?? {}, this.opts.unpricedStepUsd ?? 1);
    // Stopped, whether the stream threw or just ended. Once a turn has started, money was spent: never record it as free.
    if (req.signal?.aborted) {
      return {
        outcome: "aborted",
        sessionId,
        numTurns: turns,
        costUsd: turns === 0 ? 0 : est.costUsd,
        ...(turns === 0 ? {} : { estimated: true }),
        ...(usage ? { usage: toUsage(usage)! } : {}),
        text: null,
        errors: [],
      };
    }
    const failed = errors.length > 0 || text === null;
    // A flat charge is a guess, not a measure of the step: with 0 for it, only a cost priced from tokens can be over the cap.
    const priced = estimateCost(req.spec.model, toUsage(usage), this.opts.prices ?? {}, 0).costUsd;
    const overCap = !failed && priced > req.maxBudgetUsd;
    if (overCap) errors.push(`estimated cost $${priced} is over the step cap of $${req.maxBudgetUsd}`);
    return {
      outcome: failed ? "error_during_execution" : overCap ? "error_max_budget_usd" : "success",
      sessionId,
      numTurns: Math.max(1, turns),
      costUsd: failed && usage === null ? 0 : est.costUsd,
      estimated: true,
      ...(usage ? { usage: toUsage(usage)! } : {}),
      text: failed || overCap ? null : text,
      errors: failed && errors.length === 0 ? ["Codex finished without an answer"] : errors,
    };
  }
}
