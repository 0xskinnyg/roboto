import type { Codex, ThreadEvent, ThreadOptions } from "@openai/codex-sdk";
import { parseAgentFile } from "@roboto/shared";
import type { StepRequest } from "@roboto/core";
import { describe, expect, it } from "vitest";
import { CodexRunner, buildThreadOptions, eventsFrom, inputFor, sandboxFor } from "../src/index.js";

const spec = (front: string) => parseAgentFile(`---\nname: executor\nprovider: codex\nmodel: gpt-example\n${front}\n---\nYou implement.`, "executor.md");
const req = (front = "tools: [Read, Edit, Bash]", extra: Partial<StepRequest> = {}): StepRequest => ({ role: "executor", spec: spec(front), prompt: "do the task", cwd: "/repo/wt", maxBudgetUsd: 1, ...extra });

describe("thread options", () => {
  it("a role that can write gets a workspace sandbox, a read-only one cannot write", () => {
    expect(sandboxFor(spec("tools: [Read, Edit, Bash]"))).toBe("workspace-write");
    expect(sandboxFor(spec("tools: [Read, Glob, Grep, Bash]"))).toBe("read-only");
    expect(sandboxFor(spec("tools: [Read, Edit]\npermissionMode: dontAsk"))).toBe("read-only");
    expect(sandboxFor(spec("tools: [Read]\nsandbox: danger-full-access"))).toBe("danger-full-access");
  });
  it("is unattended: it never waits for approval, and works where the step says", () => {
    expect(buildThreadOptions(req("tools: [Edit]\neffort: high"))).toEqual({ model: "gpt-example", workingDirectory: "/repo/wt", sandboxMode: "workspace-write", approvalPolicy: "never", modelReasoningEffort: "high" });
  });
  it("puts the role prompt in front of the first task, and sends only the task when resuming", () => {
    expect(inputFor(req())).toBe("You implement.\n\n---\n\ndo the task");
    expect(inputFor(req("tools: [Edit]", { resume: "t1" }))).toBe("do the task");
  });
});

describe("eventsFrom", () => {
  const done = (item: unknown) => ({ type: "item.completed", item }) as unknown as ThreadEvent;
  it("shows messages, commands and file changes", () => {
    expect(eventsFrom(done({ id: "1", type: "agent_message", text: "Working." }))).toEqual([{ type: "assistant.text", text: "Working." }]);
    expect(eventsFrom(done({ id: "2", type: "command_execution", command: "pnpm test", aggregated_output: "ok", exit_code: 0, status: "completed" }))).toEqual([
      { type: "tool.call", tool: "Bash", input: '{"command":"pnpm test"}' },
      { type: "tool.result", ok: true, output: "ok" },
    ]);
    expect(eventsFrom(done({ id: "3", type: "command_execution", command: "false", aggregated_output: "", exit_code: 1, status: "failed" }))[1]).toMatchObject({ ok: false });
    expect(eventsFrom(done({ id: "4", type: "file_change", changes: [{ path: "a.ts", kind: "add" }], status: "completed" }))[0]).toEqual({ type: "tool.call", tool: "FileChange", input: '[{"path":"a.ts","kind":"add"}]' });
  });
  it("hides reasoning and anything that is not finished", () => {
    expect(eventsFrom(done({ id: "5", type: "reasoning", text: "hmm" }))).toEqual([]);
    expect(eventsFrom({ type: "item.started", item: { id: "6", type: "agent_message", text: "x" } } as ThreadEvent)).toEqual([]);
    expect(eventsFrom(done({ id: "7", type: "agent_message", text: "  " }))).toEqual([]);
  });
});

/** A Codex that replays scripted events, and records how it was used. */
function fakeCodex(events: ThreadEvent[], opts: { throws?: Error } = {}) {
  const log = { ctor: undefined as unknown, started: undefined as ThreadOptions | undefined, resumed: undefined as { id: string; options?: ThreadOptions } | undefined, input: undefined as unknown, signal: undefined as unknown };
  class FakeCodex {
    constructor(o?: unknown) {
      log.ctor = o;
    }
    private thread() {
      return {
        runStreamed: async (input: unknown, turn?: { signal?: AbortSignal }) => {
          log.input = input;
          log.signal = turn?.signal;
          if (opts.throws) throw opts.throws;
          return { events: (async function* () { yield* events; })() };
        },
      };
    }
    startThread(o?: ThreadOptions) {
      log.started = o;
      return this.thread();
    }
    resumeThread(id: string, o?: ThreadOptions) {
      log.resumed = { id, options: o };
      return this.thread();
    }
  }
  return { log, load: async () => ({ Codex: FakeCodex as unknown as typeof Codex }) };
}

const usage = { input_tokens: 1_000_000, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 100_000, reasoning_output_tokens: 0 };
const GOOD: ThreadEvent[] = [
  { type: "thread.started", thread_id: "thr_1" },
  { type: "turn.started" },
  { type: "item.completed", item: { id: "a", type: "agent_message", text: "CHANGED: a.ts" } },
  { type: "turn.completed", usage },
];
const drain = async (g: AsyncGenerator<unknown, unknown>) => {
  const seen: unknown[] = [];
  let r = await g.next();
  while (!r.done) (seen.push(r.value), (r = await g.next()));
  return { seen, result: r.value as Record<string, unknown> };
};

describe("CodexRunner", () => {
  it("runs a step, reports the session, and prices the tokens from roboto.toml", async () => {
    const f = fakeCodex(GOOD);
    const runner = new CodexRunner({ load: f.load, env: { PATH: "/bin", OPENAI_API_KEY: "sk-test" }, prices: { "gpt-example": { input_per_mtok: 2, output_per_mtok: 10 } } });
    const { seen, result } = await drain(runner.run(req()));
    expect(seen).toEqual([{ type: "assistant.text", text: "CHANGED: a.ts" }]);
    expect(result).toMatchObject({ outcome: "success", sessionId: "thr_1", numTurns: 1, text: "CHANGED: a.ts", estimated: true });
    expect(result.costUsd).toBeCloseTo(2 + 1, 6);
    expect(result.usage).toEqual({ inputTokens: 1_000_000, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 100_000, reasoningOutputTokens: 0 });
    expect(f.log.started).toMatchObject({ model: "gpt-example", sandboxMode: "workspace-write", approvalPolicy: "never", workingDirectory: "/repo/wt" });
    expect(f.log.input).toBe("You implement.\n\n---\n\ndo the task");
    expect(f.log.ctor).toEqual({ env: { PATH: "/bin", OPENAI_API_KEY: "sk-test" }, apiKey: "sk-test" });
  });

  it("uses Codex's own login when no key is set", async () => {
    const f = fakeCodex(GOOD);
    await drain(new CodexRunner({ load: f.load, env: { PATH: "/bin" } }).run(req()));
    expect(f.log.ctor).toEqual({ env: { PATH: "/bin" } });
  });

  it("an unpriced model is charged the flat estimate, never nothing", async () => {
    const { result } = await drain(new CodexRunner({ load: fakeCodex(GOOD).load, env: {}, unpricedStepUsd: 0.6 }).run(req()));
    expect(result).toMatchObject({ outcome: "success", costUsd: 0.6, estimated: true });
  });

  it("resumes a session for a later review round", async () => {
    const f = fakeCodex(GOOD);
    await drain(new CodexRunner({ load: f.load, env: {} }).run(req("tools: [Edit]", { resume: "thr_9", prompt: "fix the feedback" })));
    expect(f.log.resumed?.id).toBe("thr_9");
    expect(f.log.started).toBeUndefined();
    expect(f.log.input).toBe("fix the feedback");
  });

  it("a failed turn is a failed step, with the cost of what was used", async () => {
    const f = fakeCodex([{ type: "thread.started", thread_id: "t" }, { type: "turn.started" }, { type: "turn.failed", error: { message: "rate limited" } }]);
    const { result } = await drain(new CodexRunner({ load: f.load, env: {} }).run(req()));
    expect(result).toMatchObject({ outcome: "error_during_execution", text: null, errors: ["rate limited"], costUsd: 0 });
  });

  it("an error thrown by the SDK is a failed step, and a missing answer is called out", async () => {
    const thrown = await drain(new CodexRunner({ load: fakeCodex([], { throws: new Error("codex binary not found") }).load, env: {} }).run(req()));
    expect(thrown.result).toMatchObject({ outcome: "error_during_execution", errors: ["codex binary not found"] });
    const silent = await drain(new CodexRunner({ load: fakeCodex([{ type: "turn.started" }, { type: "turn.completed", usage }]).load, env: {} }).run(req()));
    expect(silent.result).toMatchObject({ outcome: "error_during_execution", errors: ["Codex finished without an answer"] });
    expect(silent.result.costUsd).toBe(1); // it used tokens: that is paid for
  });

  it("is aborted when the step is stopped", async () => {
    const ctl = new AbortController();
    ctl.abort();
    const { result } = await drain(new CodexRunner({ load: fakeCodex([], { throws: new Error("aborted") }).load, env: {} }).run(req("tools: [Edit]", { signal: ctl.signal })));
    expect(result.outcome).toBe("aborted");
  });
});
