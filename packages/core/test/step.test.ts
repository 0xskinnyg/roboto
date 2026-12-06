import { parseAgentFile } from "@roboto/shared";
import { describe, expect, it } from "vitest";
import { FakeAgent, clip, executeStep, stopCodeFor, type StepEvent, type StepOutcome, type StepRequest } from "../src/index.js";

const spec = parseAgentFile("---\nname: dispatcher\nmodel: sonnet\n---\nPlan.", "dispatcher.md");
const req = (over: Partial<StepRequest> = {}): StepRequest => ({ role: "dispatcher", spec, prompt: "go", cwd: "/repo", maxBudgetUsd: 0.3, ...over });

function deps(runner: FakeAgent) {
  const events: StepEvent[] = [];
  let n = 0;
  return {
    events,
    d: { runner, emit: (e: StepEvent) => void events.push(e), now: () => new Date("2026-11-27T12:00:00Z"), newId: () => `step_${++n}` },
  };
}

describe("executeStep", () => {
  it("records started, the agent's events in order, and finished", async () => {
    const agent = new FakeAgent([
      { type: "assistant.text", text: "Looking." },
      { type: "tool.call", tool: "Read", input: "{}" },
      { type: "tool.result", ok: true, output: "file" },
      { type: "assistant.text", text: "TASK: W1" },
    ]);
    const { events, d } = deps(agent);
    const result = await executeStep(req(), d);
    expect(events.map((e) => e.type)).toEqual(["step.started", "assistant.text", "tool.call", "tool.result", "assistant.text", "step.finished"]);
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(new Set(events.map((e) => e.stepId))).toEqual(new Set(["step_1"]));
    expect(events[0]).toMatchObject({ type: "step.started", role: "dispatcher", model: "sonnet", maxBudgetUsd: 0.3 });
    expect(result).toMatchObject({ outcome: "success", text: "TASK: W1", costUsd: 0.01 });
    expect(agent.requests[0]?.prompt).toBe("go");
  });

  it("reports a runner that throws as a failed step, never as a crash", async () => {
    const { events, d } = deps(new FakeAgent([{ type: "assistant.text", text: "x" }], {}, new Error("network down")));
    const result = await executeStep(req(), d);
    expect(result).toMatchObject({ outcome: "error_during_execution", costUsd: 0, errors: ["network down"] });
    expect(events.at(-1)?.type).toBe("step.finished");
    expect(events.at(-1)).toMatchObject({ type: "step.finished", result: { outcome: "error_during_execution", errors: ["network down"] } });
    expect(stopCodeFor(result.outcome)).toBe("sdk_error");
  });

  it.each([
    ["undefined", undefined],
    ["a string", "boom"],
    ["an object", { code: 42 }],
    ["an object with no prototype", Object.create(null)],
    ["an empty string", ""],
  ])("reports a runner that throws %s as a failed step", async (_name, thrown) => {
    const runner = {
      // eslint-disable-next-line require-yield
      async *run(): AsyncGenerator<never, never> {
        throw thrown;
      },
    };
    const events: StepEvent[] = [];
    const result = await executeStep(req(), { runner, emit: (e) => void events.push(e), now: () => new Date("2026-11-27T12:00:00Z"), newId: () => "step_1" });
    expect(result.outcome).toBe("error_during_execution");
    expect(result.errors[0]).toBeTruthy();
    expect(events.at(-1)).toMatchObject({ type: "step.finished", result: { outcome: "error_during_execution" } });
  });

  it("stops when aborted", async () => {
    const ctl = new AbortController();
    ctl.abort();
    const { d } = deps(new FakeAgent());
    expect((await executeStep(req({ signal: ctl.signal }), d)).outcome).toBe("aborted");
  });
});

describe("stop codes for outcomes", () => {
  it("maps every outcome", () => {
    const table: Record<StepOutcome, string | null> = {
      success: null,
      error_max_turns: "max_turns",
      error_max_budget_usd: "budget_step",
      error_during_execution: "sdk_error",
      error_max_structured_output_retries: "sdk_error",
      aborted: "paused",
    };
    for (const [outcome, code] of Object.entries(table)) expect(stopCodeFor(outcome as StepOutcome)).toBe(code);
  });
});

describe("clip", () => {
  it("keeps short text and cuts long text with a note", () => {
    expect(clip("abc", 10)).toBe("abc");
    expect(clip("x".repeat(15), 10)).toBe("xxxxxxxxxx… [5 more characters]");
  });
});
