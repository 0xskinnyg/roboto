import { parseAgentFile, applyRoleOverride, parseConfig } from "@roboto/shared";
import { describe, expect, it } from "vitest";
import { FakeAgent, RoutingRunner, estimateCost, type StepRequest } from "../src/index.js";

const agent = (front: string) => parseAgentFile(`---\nname: executor\nmodel: m\n${front}\n---\nPrompt.`, "executor.md");
const req = (front = ""): StepRequest => ({ role: "executor", spec: agent(front), prompt: "go", cwd: "/r", maxBudgetUsd: 1 });
const drain = async (g: AsyncGenerator<unknown, unknown>) => {
  let r = await g.next();
  while (!r.done) r = await g.next();
  return r.value;
};

describe("estimateCost", () => {
  const usage = { inputTokens: 1_000_000, cachedInputTokens: 400_000, outputTokens: 100_000, reasoningOutputTokens: 50_000 };
  it("prices tokens, charging cached input at its own price, and counts reasoning as output", () => {
    const e = estimateCost("gpt-x", usage, { "gpt-x": { input_per_mtok: 2, cached_input_per_mtok: 0.5, output_per_mtok: 10 } }, 1);
    // 600k fresh * $2 + 400k cached * $0.5 + 150k out * $10, per million
    expect(e.costUsd).toBeCloseTo(1.2 + 0.2 + 1.5, 6);
    expect(e.estimated).toBe(true);
  });
  it("charges cached input like fresh input when no cached price is given", () => {
    expect(estimateCost("m", usage, { m: { input_per_mtok: 2, output_per_mtok: 0 } }, 1).costUsd).toBeCloseTo(2, 6);
  });
  it("never lets an unpriced model run for free", () => {
    const e = estimateCost("mystery", usage, {}, 0.75);
    expect(e.costUsd).toBe(0.75);
    expect(e.basis).toContain('pricing."mystery"');
  });
  it("falls back to the flat estimate when the provider reported no usage", () => {
    expect(estimateCost("m", null, { m: { input_per_mtok: 1, output_per_mtok: 1 } }, 0.4).costUsd).toBe(0.4);
  });
});

describe("RoutingRunner", () => {
  it("sends each step to the runner of its agent's provider, creating each only once and only when used", async () => {
    const claude = new FakeAgent([{ type: "assistant.text", text: "from claude" }]);
    const codex = new FakeAgent([{ type: "assistant.text", text: "from codex" }]);
    const made: string[] = [];
    const router = new RoutingRunner({ claude: () => (made.push("claude"), claude), codex: () => (made.push("codex"), codex) });
    expect(made).toEqual([]);
    expect(((await drain(router.run(req("provider: claude")))) as { text: string }).text).toBe("from claude");
    expect(((await drain(router.run(req("provider: codex")))) as { text: string }).text).toBe("from codex");
    await drain(router.run(req("provider: codex")));
    expect(made).toEqual(["claude", "codex"]);
    expect(codex.requests).toHaveLength(2);
    expect(claude.requests).toHaveLength(1);
  });

  it("says so when a provider has no runner", async () => {
    await expect(drain(new RoutingRunner({}).run(req("provider: codex")))).rejects.toThrow('no runner for provider "codex"');
  });

  it("defaults to claude", async () => {
    const claude = new FakeAgent();
    await drain(new RoutingRunner({ claude: () => claude }).run(req()));
    expect(claude.requests).toHaveLength(1);
  });
});

describe("roles in roboto.toml", () => {
  it("changes the provider and model of one role without touching its agent file", () => {
    const cfg = parseConfig('[roles.executor]\nprovider = "codex"\nmodel = "gpt-example"\neffort = "high"\n[roles.dispatcher]\nmodel = "opus"\n');
    const executor = applyRoleOverride(agent("permissionMode: bypassPermissions"), cfg.roles.executor);
    expect(executor).toMatchObject({ provider: "codex", model: "gpt-example", effort: "high", permissionMode: "bypassPermissions", prompt: "Prompt." });
    expect(applyRoleOverride(agent(""), cfg.roles.dispatcher)).toMatchObject({ provider: "claude", model: "opus" });
    expect(applyRoleOverride(agent(""), undefined).model).toBe("m");
  });
  it("refuses an unknown role, provider or key", () => {
    expect(() => parseConfig('[roles.boss]\nmodel = "x"')).toThrow(/roles/);
    expect(() => parseConfig('[roles.executor]\nprovider = "gemini"')).toThrow(/provider/);
    expect(() => parseConfig('[roles.executor]\ntypo = 1')).toThrow(/roles/);
  });
  it("reads prices, keyed by model name", () => {
    const cfg = parseConfig('unpriced_step_usd = 0.5\n[pricing."gpt-example"]\ninput_per_mtok = 2\noutput_per_mtok = 8\n');
    expect(cfg.pricing["gpt-example"]).toEqual({ input_per_mtok: 2, output_per_mtok: 8 });
    expect(cfg.unpriced_step_usd).toBe(0.5);
  });
});
