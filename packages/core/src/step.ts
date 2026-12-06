import type { AgentSpec, StopCode } from "@roboto/shared";
import type { TokenUsage } from "./cost.js";

/** How an agent step ended. Mirrors the SDK's result subtypes, plus `aborted`. */
export type StepOutcome =
  | "success"
  | "error_max_turns"
  | "error_during_execution"
  | "error_max_budget_usd"
  | "error_max_structured_output_retries"
  | "aborted";

export interface StepResult {
  outcome: StepOutcome;
  sessionId: string | null;
  numTurns: number;
  costUsd: number;
  /** The agent's final answer, when it gave one. */
  text: string | null;
  errors: string[];
  /** True when `costUsd` is worked out from tokens and a price list rather than reported by the provider. */
  estimated?: boolean;
  /** What the step used, when the provider said. This is what efficiency is measured from. */
  usage?: TokenUsage;
}

/** The stop code a failed outcome maps to, or null for a step that succeeded. SPEC.md section 5. */
export function stopCodeFor(outcome: StepOutcome): StopCode | null {
  switch (outcome) {
    case "success":
      return null;
    case "error_max_turns":
      return "max_turns";
    case "error_max_budget_usd":
      return "budget_step";
    case "aborted":
      return "paused";
    case "error_during_execution":
    case "error_max_structured_output_retries":
      return "sdk_error";
  }
}

/** What a runner reports while a step runs. */
export type StepEventBody =
  | { type: "step.started"; role: string; model: string; cwd: string; maxBudgetUsd: number }
  | { type: "assistant.text"; text: string }
  | { type: "tool.call"; tool: string; input: string }
  | { type: "tool.result"; ok: boolean; output: string }
  | { type: "step.finished"; result: StepResult };

export type StepEvent = StepEventBody & { seq: number; at: string; stepId: string };

export interface StepRequest {
  role: string;
  spec: AgentSpec;
  prompt: string;
  cwd: string;
  /** The budget this step actually gets: its own limit, capped by what is left today. */
  maxBudgetUsd: number;
  signal?: AbortSignal;
  /** Continue an earlier session (a review round resumes the executor). */
  resume?: string;
}

/** Runs one agent step. The SDK runner and the FakeAgent both implement it. */
export interface AgentRunner {
  run(req: StepRequest): AsyncGenerator<Exclude<StepEventBody, { type: "step.started" | "step.finished" }>, StepResult>;
}

export const MAX_FIELD_CHARS = 2000;

/** Keeps events small: long tool inputs and outputs are cut, with a note of how much was dropped. */
export function clip(s: string, max = MAX_FIELD_CHARS): string {
  if (s.length <= max) return s;
  return `${s.slice(0, max)}… [${s.length - max} more characters]`;
}

export interface StepRunDeps {
  runner: AgentRunner;
  /** Called for every event, in order. The caller stores it. */
  emit: (e: StepEvent) => void;
  now: () => Date;
  newId: () => string;
}

/**
 * Runs one step through a runner and records it. Never throws for an agent failure:
 * a runner that throws is reported as `error_during_execution`, with the message.
 */
export async function executeStep(req: StepRequest, deps: StepRunDeps): Promise<StepResult> {
  const stepId = deps.newId();
  let seq = 0;
  const emit = (body: StepEventBody) => deps.emit({ ...body, seq: ++seq, at: deps.now().toISOString(), stepId });
  emit({ type: "step.started", role: req.role, model: req.spec.model, cwd: req.cwd, maxBudgetUsd: req.maxBudgetUsd });

  let result: StepResult;
  try {
    const gen = deps.runner.run(req);
    for (;;) {
      const next = await gen.next();
      if (next.done) {
        result = next.value;
        break;
      }
      emit(next.value);
    }
  } catch (e) {
    result = { outcome: "error_during_execution", sessionId: null, numTurns: 0, costUsd: 0, text: null, errors: [errorText(e)] };
  }
  emit({ type: "step.finished", result });
  return result;
}

const NON_ERROR_TEXT = "runner threw a non-Error value";

/** Text for anything a runner may throw. Never throws and is never empty. */
function errorText(e: unknown): string {
  let text: string;
  try {
    text = e instanceof Error ? e.message : String(e);
  } catch {
    return NON_ERROR_TEXT;
  }
  return text === "" ? NON_ERROR_TEXT : text;
}
