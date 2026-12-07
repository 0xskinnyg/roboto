import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { parseAgentFile, parseConfig } from "@roboto/shared";
import { describe, expect, it, vi } from "vitest";
import { SdkRunner, type QueryFn, agentEnv, buildOptions, mcpOptionsFor, writeScopeHook, eventsFrom, resultFrom, usageFrom } from "../src/index.js";

const agent = (front: string) => parseAgentFile(`---\nname: a\nmodel: sonnet\n${front}\n---\nDo the work.`, "a.md");
const req = (front = "", extra = {}) => ({ role: "a", spec: agent(front), prompt: "go", cwd: "/repo", maxBudgetUsd: 0.25, ...extra });
const msg = (m: unknown) => m as SDKMessage;

describe("buildOptions", () => {
  it("passes the role's limits and the step's budget cap to the SDK", () => {
    const o = buildOptions(req("maxTurns: 12\ntools: [Read]\ndisallowedTools: [Write]\neffort: low"), new AbortController(), { PATH: "/bin" });
    expect(o).toMatchObject({ cwd: "/repo", model: "sonnet", maxTurns: 12, maxBudgetUsd: 0.25, allowedTools: ["Read"], disallowedTools: ["Write"], effort: "low", settingSources: ["project"] });
    expect(o.systemPrompt).toEqual({ type: "preset", preset: "claude_code", append: "Do the work." });
    expect(o.env).toEqual({ PATH: "/bin" });
  });

  it("gives the agent no GitHub token but keeps the API key", () => {
    const o = buildOptions(req(), new AbortController(), { GH_TOKEN: "x", ANTHROPIC_API_KEY: "k" });
    expect(o.env).toEqual({ ANTHROPIC_API_KEY: "k" });
  });

  it("only a role that asks for bypassPermissions skips permission prompts", () => {
    expect(buildOptions(req("permissionMode: dontAsk"), new AbortController(), {}).allowDangerouslySkipPermissions).toBeUndefined();
    const b = buildOptions(req("permissionMode: bypassPermissions"), new AbortController(), {});
    expect(b.permissionMode).toBe("bypassPermissions");
    expect(b.allowDangerouslySkipPermissions).toBe(true);
  });

  it("resumes a session when asked", () => {
    expect(buildOptions(req("", { resume: "sess-1" }), new AbortController(), {}).resume).toBe("sess-1");
    expect(buildOptions(req(), new AbortController(), {}).resume).toBeUndefined();
  });
});

describe("agentEnv", () => {
  it("removes git, GitHub and npm credentials", () => {
    const env = { GH_TOKEN: "a", GITHUB_TOKEN: "b", NPM_TOKEN: "c", SSH_AUTH_SOCK: "/s", PATH: "/bin" };
    expect(agentEnv(env)).toEqual({ PATH: "/bin" });
  });

  it("removes names ending in _SECRET or _PASSWORD", () => {
    expect(agentEnv({ FOO_SECRET: "a", DB_PASSWORD: "b", HOME: "/h" })).toEqual({ HOME: "/h" });
  });

  it("keeps ANTHROPIC_API_KEY, PATH and names that merely contain SECRET", () => {
    const env = { ANTHROPIC_API_KEY: "k", PATH: "/bin", SECRET_FOO: "v" };
    expect(agentEnv(env)).toEqual(env);
  });

  it("does not change its input", () => {
    const env = { GH_TOKEN: "a", PATH: "/bin" };
    agentEnv(env);
    expect(env).toEqual({ GH_TOKEN: "a", PATH: "/bin" });
  });
});

describe("eventsFrom", () => {
  it("maps assistant text and tool calls", () => {
    const evs = eventsFrom(
      msg({
        type: "assistant",
        message: { content: [{ type: "text", text: "Reading." }, { type: "text", text: "  " }, { type: "tool_use", id: "t1", name: "Read", input: { file_path: "a.ts" } }] },
      }),
    );
    expect(evs).toEqual([
      { type: "assistant.text", text: "Reading." },
      { type: "tool.call", tool: "Read", input: '{"file_path":"a.ts"}' },
    ]);
  });

  it("maps tool results, ok and failed", () => {
    const evs = eventsFrom(
      msg({
        type: "user",
        message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "42 lines" }, { type: "tool_result", tool_use_id: "t2", content: "denied", is_error: true }] },
      }),
    );
    expect(evs).toEqual([
      { type: "tool.result", ok: true, output: "42 lines" },
      { type: "tool.result", ok: false, output: "denied" },
    ]);
  });

  it("clips a huge tool output", () => {
    const evs = eventsFrom(msg({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t", content: "y".repeat(5000) }] } }));
    expect(evs[0]?.type === "tool.result" && evs[0].output.length).toBeLessThan(2100);
  });

  it("ignores messages it does not show", () => {
    expect(eventsFrom(msg({ type: "system", subtype: "init" }))).toEqual([]);
    expect(eventsFrom(msg({ type: "user", message: { content: "plain text" } }))).toEqual([]);
  });
});

describe("resultFrom", () => {
  const base = { type: "result", session_id: "s1", num_turns: 4, total_cost_usd: 0.1234 };
  it("reads a success", () => {
    expect(resultFrom(msg({ ...base, subtype: "success", result: "TASK: W1" }) as never)).toEqual({ outcome: "success", sessionId: "s1", numTurns: 4, costUsd: 0.1234, text: "TASK: W1", errors: [] });
  });
  it("reads each failure with its cost, because a failed step still spent money", () => {
    for (const subtype of ["error_max_turns", "error_max_budget_usd", "error_during_execution"] as const) {
      expect(resultFrom(msg({ ...base, subtype, errors: ["boom"] }) as never)).toEqual({ outcome: subtype, sessionId: "s1", numTurns: 4, costUsd: 0.1234, text: null, errors: ["boom"] });
    }
  });
});

describe("usageFrom", () => {
  const u = (o: object) => ({ inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, ...o });
  it("adds up every model the step called, subagents included", () => {
    expect(usageFrom({ sonnet: u({ inputTokens: 100, outputTokens: 20, cacheReadInputTokens: 400, cacheCreationInputTokens: 50, thinkingTokens: 5 }), haiku: u({ inputTokens: 10, outputTokens: 2 }) } as never)).toEqual({
      inputTokens: 110, cachedInputTokens: 400, cacheWriteInputTokens: 50, outputTokens: 22, reasoningOutputTokens: 5,
    });
  });
  it("says nothing when the SDK reported nothing", () => {
    expect(usageFrom(undefined)).toBeUndefined();
    expect(usageFrom({})).toBeUndefined();
  });
  it("is part of a step's result when present", () => {
    const base = { type: "result", subtype: "success", result: "ok", session_id: "s", num_turns: 1, total_cost_usd: 0.1 };
    expect(resultFrom(msg({ ...base, modelUsage: { m: u({ inputTokens: 7 }) } }) as never).usage).toMatchObject({ inputTokens: 7 });
  });
});

describe("writeScopeHook", () => {
  const call = (owns: string[] | undefined, tool: string, tool_input: unknown) =>
    writeScopeHook(owns, "/repo")({ hook_event_name: "PreToolUse", tool_name: tool, tool_input, tool_use_id: "t" } as never, "t", { signal: new AbortController().signal });
  const denied = async (r: ReturnType<typeof call>) => (await r as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput?.permissionDecision === "deny";

  it("allows a path inside cwd", async () => {
    expect(await denied(call([], "Edit", { file_path: "/repo/src/a.ts" }))).toBe(false);
    expect(await denied(call(undefined, "Write", { file_path: "src/a.ts" }))).toBe(false);
  });

  it("denies .., absolute paths outside cwd and sneaky traversal", async () => {
    for (const p of ["../x", "/etc/passwd", "sub/../../x", "/repo/../x"]) expect(await denied(call([], "Write", { file_path: p }))).toBe(true);
  });

  it("checks notebook_path for NotebookEdit and MultiEdit's file_path", async () => {
    expect(await denied(call([], "NotebookEdit", { notebook_path: "/tmp/n.ipynb" }))).toBe(true);
    expect(await denied(call([], "NotebookEdit", { notebook_path: "n.ipynb" }))).toBe(false);
    expect(await denied(call([], "MultiEdit", { file_path: "../x" }))).toBe(true);
  });

  it("denies a write with no path", async () => {
    expect(await denied(call([], "Edit", {}))).toBe(true);
  });

  it("limits writes to owns globs when listed", async () => {
    expect(await denied(call(["src/**"], "Edit", { file_path: "/repo/src/a.ts" }))).toBe(false);
    expect(await denied(call(["src/**"], "Edit", { file_path: "docs/a.md" }))).toBe(true);
  });

  it("passes other tools through", async () => {
    expect(await denied(call(["src/**"], "Read", { file_path: "/etc/passwd" }))).toBe(false);
    expect(await denied(call(["src/**"], "Bash", { command: "rm -rf /" }))).toBe(false);
  });

  it("is wired into buildOptions", () => {
    const o = buildOptions(req("owns: [\"src/**\"]"), new AbortController(), {});
    expect(o.hooks?.PreToolUse?.[0]?.matcher).toBe("Edit|Write|MultiEdit|NotebookEdit");
    expect(o.hooks?.PreToolUse?.[0]?.hooks).toHaveLength(1);
    expect(o.hooks?.PreToolUse?.[1]?.matcher).toBe("Bash");
    expect(o.hooks?.PreToolUse?.[1]?.hooks).toHaveLength(1);
  });
});

describe("mcpOptionsFor", () => {
  const servers = (toml: string) => parseConfig(toml).mcp.server;
  const HTTP = `[[mcp.server]]\nname = "docs"\ntype = "http"\nurl = "https://mcp.example.com"\nheaders_env = { Authorization = "DOCS_TOKEN" }\nroles = ["executor"]\ntools = ["search", "fetch"]\n`;
  const STDIO = `[[mcp.server]]\nname = "local"\ntype = "stdio"\ncommand = "npx"\nargs = ["-y", "some-mcp"]\nroles = ["executor", "planner"]\n`;

  it("builds an http server with headers read from the environment", () => {
    const m = mcpOptionsFor("executor", servers(HTTP), { DOCS_TOKEN: "Bearer t" });
    expect(m.mcpServers).toEqual({ docs: { type: "http", url: "https://mcp.example.com", headers: { Authorization: "Bearer t" } } });
    expect(m.skipped).toEqual([]);
  });

  it("builds a stdio server", () => {
    expect(mcpOptionsFor("planner", servers(STDIO), {}).mcpServers).toEqual({ local: { command: "npx", args: ["-y", "some-mcp"] } });
  });

  it("allows exactly the tools on the allow-list, as mcp__<name>__<tool>", () => {
    expect(mcpOptionsFor("executor", servers(HTTP), { DOCS_TOKEN: "x" }).allowedTools).toEqual(["mcp__docs__search", "mcp__docs__fetch"]);
  });

  it("an empty allow-list pre-approves no tool", () => {
    expect(mcpOptionsFor("executor", servers(STDIO), {}).allowedTools).toEqual([]);
  });

  it("gives a role only the servers that list it", () => {
    const all = servers(HTTP + STDIO);
    expect(Object.keys(mcpOptionsFor("planner", all, { DOCS_TOKEN: "x" }).mcpServers)).toEqual(["local"]);
    expect(mcpOptionsFor("observer", all, { DOCS_TOKEN: "x" }).mcpServers).toEqual({});
  });

  it("skips a server whose variable is missing, and says why without any value", () => {
    const m = mcpOptionsFor("executor", servers(HTTP), {});
    expect(m.mcpServers).toEqual({});
    expect(m.allowedTools).toEqual([]);
    expect(m.skipped).toEqual([{ name: "docs", reason: "environment variable DOCS_TOKEN is not set" }]);
  });

  it("buildOptions passes servers and merges allowed tools; the header comes from the original env, not agentEnv", () => {
    const o = buildOptions(req("tools: [Read]", { role: "executor" }), new AbortController(), { DOCS_TOKEN: "Bearer t", FOO_SECRET: "s" }, servers(HTTP));
    expect(o.mcpServers).toMatchObject({ docs: { headers: { Authorization: "Bearer t" } } });
    expect(o.allowedTools).toEqual(["Read", "mcp__docs__search", "mcp__docs__fetch"]);
    expect(o.env).toEqual({ DOCS_TOKEN: "Bearer t" });
  });

  it("buildOptions without servers leaves mcpServers unset", () => {
    expect(buildOptions(req(), new AbortController(), {}).mcpServers).toBeUndefined();
  });
});

describe("SdkRunner.run with a fake query", () => {
  const success = msg({ type: "result", subtype: "success", result: "done", session_id: "s1", num_turns: 2, total_cost_usd: 0.1, errors: [] });

  /** Runs the step to its end and returns the result, or the error it threw. */
  async function drive(queryFn: QueryFn, signal: AbortSignal, prices = {}, unpricedStepUsd?: number) {
    const gen = new SdkRunner({}, [], queryFn, prices, unpricedStepUsd).run(req("", { signal }));
    try {
      for (;;) {
        const n = await gen.next();
        if (n.done) return { result: n.value };
      }
    } catch (error) {
      return { error };
    }
  }

  function watched() {
    const ctl = new AbortController();
    const add = vi.spyOn(ctl.signal, "addEventListener");
    const remove = vi.spyOn(ctl.signal, "removeEventListener");
    const listenerRemoved = () => {
      const added = add.mock.calls.find((c) => c[0] === "abort")?.[1];
      expect(added).toBeDefined();
      expect(remove).toHaveBeenCalledWith("abort", added);
    };
    return { ctl, listenerRemoved };
  }

  it("returns resultFrom for a result message", async () => {
    const { ctl, listenerRemoved } = watched();
    const out = await drive(async function* () { yield success; }, ctl.signal);
    expect(out.result).toEqual(resultFrom(success as Extract<SDKMessage, { type: "result" }>));
    expect(out.result?.outcome).toBe("success");
    listenerRemoved();
  });

  it("returns error_during_execution when the stream ends without a result", async () => {
    const { ctl, listenerRemoved } = watched();
    const out = await drive(async function* () {}, ctl.signal);
    expect(out.result).toMatchObject({ outcome: "error_during_execution", errors: ["the SDK ended without a result"] });
    listenerRemoved();
  });

  it("returns aborted when the stream throws after the signal aborted", async () => {
    const { ctl, listenerRemoved } = watched();
    const out = await drive(async function* () {
      ctl.abort();
      throw new Error("boom");
    }, ctl.signal);
    expect(out.result).toMatchObject({ outcome: "aborted", errors: [] });
    listenerRemoved();
  });

  it("returns aborted without calling query when the signal is already aborted", async () => {
    const ctl = new AbortController();
    ctl.abort();
    const spy = vi.fn(async function* () { yield success; });
    const out = await drive(spy as unknown as QueryFn, ctl.signal);
    expect(out.result).toMatchObject({ outcome: "aborted", costUsd: 0, errors: [] });
    expect(spy).not.toHaveBeenCalled();
  });

  it("rethrows an error the stream throws with no abort", async () => {
    const { ctl, listenerRemoved } = watched();
    const err = new Error("sdk exploded");
    const out = await drive(async function* () {
      throw err;
    }, ctl.signal);
    expect(out.error).toBe(err);
    listenerRemoved();
  });

  const usage = { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 4000, cache_creation_input_tokens: 500 };
  const said = (id: string, u: object | undefined = usage) =>
    msg({ type: "assistant", session_id: "s1", message: { id, usage: u, content: [{ type: "text", text: "Working." }] } });
  const price = { sonnet: { input_per_mtok: 10, output_per_mtok: 50, cached_input_per_mtok: 1 } };

  /** A query that yields `messages`, aborts, then throws or just ends. */
  const stopped = (ctl: AbortController, messages: SDKMessage[], end: "throws" | "ends"): QueryFn =>
    async function* () {
      yield* messages;
      ctl.abort();
      if (end === "throws") throw new Error("aborted by user");
    };

  for (const end of ["throws", "ends"] as const) {
    it(`charges nothing for an abort before any message (stream ${end})`, async () => {
      const ctl = new AbortController();
      const out = await drive(stopped(ctl, [msg({ type: "system", subtype: "init", session_id: "s1" })], end), ctl.signal, price);
      expect(out.result).toEqual({ outcome: "aborted", sessionId: null, numTurns: 0, costUsd: 0, text: null, errors: [] });
    });

    it(`estimates the cost of an abort after an assistant message (stream ${end})`, async () => {
      const ctl = new AbortController();
      const out = await drive(stopped(ctl, [said("m1")], end), ctl.signal, price);
      // 1000 fresh + 500 cache write at $10, 4000 cached at $1, 200 out at $50, per million.
      expect(out.result).toEqual({
        outcome: "aborted", sessionId: "s1", numTurns: 1, costUsd: 0.029, estimated: true, text: null, errors: [],
        usage: { inputTokens: 1000, cachedInputTokens: 4000, cacheWriteInputTokens: 500, outputTokens: 200, reasoningOutputTokens: 0 },
      });
    });
  }

  it("counts a message split across several blocks once", async () => {
    const ctl = new AbortController();
    const out = await drive(stopped(ctl, [said("m1"), said("m1"), said("m2")], "throws"), ctl.signal, price);
    expect(out.result).toMatchObject({ numTurns: 2, costUsd: 0.058, usage: { inputTokens: 2000, outputTokens: 400 } });
  });

  it("charges a flat amount, no higher than the step cap, when there is no price or no usage", async () => {
    // `req` caps the step at $0.25.
    const cases = [
      { prices: {}, flat: undefined, message: said("m1"), cost: 0.25 },
      { prices: {}, flat: 0.1, message: said("m1"), cost: 0.1 },
      { prices: {}, flat: 0, message: said("m1"), cost: 0.25 },
      { prices: price, flat: 0.1, message: said("m1", {}), cost: 0.1 },
      { prices: price, flat: 0.1, message: msg({ type: "assistant", session_id: "s1", message: { id: "m1", content: [] } }), cost: 0.1 },
    ];
    for (const c of cases) {
      const ctl = new AbortController();
      const out = await drive(stopped(ctl, [c.message], "ends"), ctl.signal, c.prices, c.flat);
      expect(out.result).toMatchObject({ outcome: "aborted", costUsd: c.cost, estimated: true });
    }
  });
});
