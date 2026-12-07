import { isAbsolute, relative, resolve } from "node:path";
import type { HookCallback, ModelUsage, Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { bashGuardHook } from "./bash-guard.js";
import type { McpServerConfig } from "@roboto/shared";
import { clip, estimateCost, matchesAny, type AgentRunner, type Price, type StepEventBody, type StepRequest, type StepResult, type TokenUsage } from "@roboto/core";

type Body = Exclude<StepEventBody, { type: "step.started" | "step.finished" }>;

export { bashGuardHook, checkBashCommand } from "./bash-guard.js";
export { NO_ANSWER, askOwner, type AskOwnerDeps, type AskOwnerInput, type OwnerAnswer } from "./ask-owner.js";

const WITHHELD_ENV = new Set(["GH_TOKEN", "GITHUB_TOKEN", "NPM_TOKEN", "SSH_AUTH_SOCK"]);

/** `env` without git, GitHub and npm credentials or other secrets. ANTHROPIC_API_KEY stays: the SDK needs it. */
export function agentEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    if (WITHHELD_ENV.has(name) || name.endsWith("_SECRET") || name.endsWith("_PASSWORD")) continue;
    out[name] = value;
  }
  return out;
}

const WRITE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/**
 * A PreToolUse hook that denies file writes outside `cwd` and, when `owns` is non-empty, outside those globs.
 * Paths are resolved lexically, so `..` and absolute paths are caught. Symlink escapes are out of scope.
 */
export function writeScopeHook(owns: readonly string[] | undefined, cwd: string): HookCallback {
  const deny = (reason: string) => ({
    hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "deny" as const, permissionDecisionReason: reason },
  });
  return async (input) => {
    if (input.hook_event_name !== "PreToolUse" || !WRITE_TOOLS.has(input.tool_name)) return {};
    const ti = (input.tool_input ?? {}) as { file_path?: unknown; notebook_path?: unknown };
    const target = input.tool_name === "NotebookEdit" ? ti.notebook_path : ti.file_path;
    if (typeof target !== "string" || target === "") return deny(`${input.tool_name} has no path to check`);
    const rel = relative(resolve(cwd), resolve(cwd, target));
    if (rel === ".." || rel.startsWith("../") || isAbsolute(rel)) return deny(`${target} is outside the working directory`);
    if (owns && owns.length > 0 && !matchesAny(rel, owns)) return deny(`${target} is outside this role's write scope (${owns.join(", ")})`);
    return {};
  };
}

export interface McpOptions {
  mcpServers: NonNullable<Options["mcpServers"]>;
  /** `mcp__<server>__<tool>` for each tool a server's allow-list names. */
  allowedTools: string[];
  /** Servers left out, and why. Never contains a header value. */
  skipped: { name: string; reason: string }[];
}

/**
 * The MCP servers one role may use. `env` is the original environment: header values are read from it and nowhere else.
 * A server whose header variable is unset is skipped, never an error.
 */
export function mcpOptionsFor(role: string, servers: readonly McpServerConfig[], env: NodeJS.ProcessEnv): McpOptions {
  const out: McpOptions = { mcpServers: {}, allowedTools: [], skipped: [] };
  for (const s of servers) {
    if (!(s.roles as readonly string[]).includes(role)) continue;
    if (s.type === "http") {
      const headers: Record<string, string> = {};
      const missing: string[] = [];
      for (const [header, variable] of Object.entries(s.headers_env)) {
        const v = env[variable];
        if (v === undefined || v === "") missing.push(variable);
        else headers[header] = v;
      }
      if (missing.length) {
        out.skipped.push({ name: s.name, reason: `environment variable ${missing.join(", ")} is not set` });
        continue;
      }
      out.mcpServers[s.name] = { type: "http", url: s.url!, ...(Object.keys(headers).length ? { headers } : {}) };
    } else {
      out.mcpServers[s.name] = { command: s.command!, args: s.args };
    }
    for (const t of s.tools) out.allowedTools.push(`mcp__${s.name}__${t}`);
  }
  return out;
}

/** The SDK `Options` for one step. Pure, so a test can check it without the SDK running. */
export function buildOptions(req: StepRequest, abort: AbortController, env: NodeJS.ProcessEnv, mcp: readonly McpServerConfig[] = []): Options {
  const { spec } = req;
  const opts: Options = {
    cwd: req.cwd,
    model: spec.model,
    maxTurns: spec.maxTurns,
    maxBudgetUsd: req.maxBudgetUsd,
    permissionMode: spec.permissionMode,
    allowedTools: spec.tools,
    disallowedTools: spec.disallowedTools,
    // The target repository's own CLAUDE.md and settings apply; the role prompt is appended to Claude Code's.
    settingSources: ["project"],
    systemPrompt: { type: "preset", preset: "claude_code", append: spec.prompt },
    abortController: abort,
    env: agentEnv(env),
    hooks: {
      PreToolUse: [
        { matcher: [...WRITE_TOOLS].join("|"), hooks: [writeScopeHook(spec.owns, req.cwd)] },
        { matcher: "Bash", hooks: [bashGuardHook(req.cwd)] },
      ],
    },
  };
  const m = mcpOptionsFor(req.role, mcp, env);
  if (Object.keys(m.mcpServers).length) {
    opts.mcpServers = m.mcpServers;
    opts.allowedTools = [...spec.tools, ...m.allowedTools];
  }
  if (spec.effort) opts.effort = spec.effort;
  if (req.resume) opts.resume = req.resume;
  // bypassPermissions needs this flag in the SDK; only roles that asked for it get it.
  if (spec.permissionMode === "bypassPermissions") opts.allowDangerouslySkipPermissions = true;
  return opts;
}

/** Turns one SDK message into zero or more Roboto events. The final result is handled by `run`. */
export function eventsFrom(msg: SDKMessage): Body[] {
  const out: Body[] = [];
  if (msg.type === "assistant") {
    for (const block of msg.message.content) {
      if (block.type === "text" && block.text.trim() !== "") out.push({ type: "assistant.text", text: clip(block.text) });
      else if (block.type === "tool_use") out.push({ type: "tool.call", tool: block.name, input: clip(JSON.stringify(block.input)) });
    }
  } else if (msg.type === "user") {
    const content = msg.message.content;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (typeof block === "object" && block !== null && "type" in block && block.type === "tool_result") {
          const b = block as { content?: unknown; is_error?: boolean };
          const text = typeof b.content === "string" ? b.content : JSON.stringify(b.content ?? "");
          out.push({ type: "tool.result", ok: !b.is_error, output: clip(text) });
        }
      }
    }
  }
  return out;
}

/** Tokens over every model the step called, subagents included (`modelUsage`, which the SDK says is the right field to account with). */
export function usageFrom(modelUsage: Record<string, ModelUsage> | undefined): TokenUsage | undefined {
  const all = Object.values(modelUsage ?? {});
  if (all.length === 0) return undefined;
  const sum = (f: (u: ModelUsage) => number | undefined) => all.reduce((n, u) => n + (f(u) ?? 0), 0);
  return {
    inputTokens: sum((u) => u.inputTokens),
    cachedInputTokens: sum((u) => u.cacheReadInputTokens),
    cacheWriteInputTokens: sum((u) => u.cacheCreationInputTokens),
    outputTokens: sum((u) => u.outputTokens),
    reasoningOutputTokens: sum((u) => u.thinkingTokens),
  };
}

export function resultFrom(msg: Extract<SDKMessage, { type: "result" }>): StepResult {
  const usage = usageFrom(msg.modelUsage);
  const base = { sessionId: msg.session_id, numTurns: msg.num_turns, costUsd: msg.total_cost_usd, ...(usage ? { usage } : {}) };
  if (msg.subtype === "success") return { ...base, outcome: "success", text: msg.result, errors: [] };
  return { ...base, outcome: msg.subtype, text: null, errors: msg.errors };
}

type AssistantUsage = Extract<SDKMessage, { type: "assistant" }>["message"]["usage"];

/** The tokens on the assistant messages seen so far, in the same convention as `usageFrom`. */
function usageSoFar(all: readonly AssistantUsage[]): TokenUsage | undefined {
  const known = all.filter(Boolean);
  if (known.length === 0) return undefined;
  const sum = (f: (u: AssistantUsage) => number | null | undefined) => known.reduce((n, u) => n + (f(u) ?? 0), 0);
  return {
    inputTokens: sum((u) => u.input_tokens),
    cachedInputTokens: sum((u) => u.cache_read_input_tokens),
    cacheWriteInputTokens: sum((u) => u.cache_creation_input_tokens),
    outputTokens: sum((u) => u.output_tokens),
    // Claude counts thinking inside the output tokens.
    reasoningOutputTokens: 0,
  };
}

/** The part of the SDK's `query` that `SdkRunner` uses. */
export type QueryFn = (params: { prompt: string; options: Options }) => AsyncIterable<SDKMessage>;

/** Runs a step as one Claude Agent SDK `query()`. */
export class SdkRunner implements AgentRunner {
  constructor(
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly mcp: readonly McpServerConfig[] = [],
    /** The SDK's `query`. Tests pass a fake; by default it is loaded on first use. */
    private readonly queryFn?: QueryFn,
    /** Used only to estimate the cost of an aborted step, which the SDK never reports. */
    private readonly prices: Readonly<Record<string, Price>> = {},
    private readonly unpricedStepUsd = 1,
  ) {}

  /** The result of a stopped step. `seen` holds the usage of each assistant message, by message id. */
  private aborted(req: StepRequest, sessionId: string | null, seen: ReadonlyMap<string, AssistantUsage>): StepResult {
    const base = { outcome: "aborted" as const, sessionId, numTurns: seen.size, text: null, errors: [] };
    if (seen.size === 0) return { ...base, costUsd: 0 };
    const usage = usageSoFar([...seen.values()]);
    // `estimateCost` wants cache reads inside the input tokens; Claude reports them apart.
    const billed = usage ? { ...usage, inputTokens: usage.inputTokens + usage.cachedInputTokens } : null;
    const priced = estimateCost(req.spec.model, billed, this.prices, 0).costUsd;
    // The agent has worked, so the step is never free.
    const costUsd = priced > 0 ? priced : Math.min(this.unpricedStepUsd || 1, req.maxBudgetUsd);
    return { ...base, costUsd, estimated: true, ...(usage ? { usage } : {}) };
  }

  async *run(req: StepRequest): AsyncGenerator<Body, StepResult> {
    // Loaded on first use, so commands that never run an agent do not need the SDK.
    const abort = new AbortController();
    // An already-aborted signal never fires "abort", so stop before the query can spend anything.
    if (req.signal?.aborted) {
      abort.abort();
      return this.aborted(req, null, new Map());
    }
    const query = this.queryFn ?? (await import("@anthropic-ai/claude-agent-sdk")).query;
    const onAbort = () => abort.abort();
    req.signal?.addEventListener("abort", onAbort, { once: true });
    let sessionId: string | null = null;
    // Keyed by message id: one message arrives once per content block, each time with the same usage.
    const seen = new Map<string, AssistantUsage>();
    try {
      for await (const msg of query({ prompt: req.prompt, options: buildOptions(req, abort, this.env, this.mcp) })) {
        if (msg.type === "result") return resultFrom(msg);
        if (msg.type === "assistant") {
          sessionId = msg.session_id;
          seen.set(msg.message.id, msg.message.usage);
        }
        yield* eventsFrom(msg);
      }
      if (abort.signal.aborted) return this.aborted(req, sessionId, seen);
      return { outcome: "error_during_execution", sessionId: null, numTurns: 0, costUsd: 0, text: null, errors: ["the SDK ended without a result"] };
    } catch (e) {
      if (abort.signal.aborted) return this.aborted(req, sessionId, seen);
      throw e;
    } finally {
      req.signal?.removeEventListener("abort", onAbort);
    }
  }
}
