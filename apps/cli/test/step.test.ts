import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeAgent } from "@roboto/core";
import { parseAgentFile } from "@roboto/shared";
import { describe, expect, it } from "vitest";
import { run, type Env } from "../src/main.js";
import { bundledAgentsDir } from "../src/step.js";

function setup(config = "") {
  const dir = mkdtempSync(join(tmpdir(), "roboto-step-"));
  execFileSync("git", ["init", "-q", dir]);
  writeFileSync(join(dir, "roboto.toml"), config);
  return dir;
}

function harness(over: Partial<Env> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const io: Env = { stdout: { write: (s) => out.push(s) }, stderr: { write: (s) => err.push(s) }, env: {}, now: () => new Date("2026-11-27T12:00:00Z"), ...over };
  return { io, out: () => out.join(""), err: () => err.join("") };
}

const events = (dir: string) => readFileSync(join(dir, ".roboto", "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { type: string });
const ledger = (dir: string) => readFileSync(join(dir, ".roboto", "ledger.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { costUsd: number; role: string; outcome: string; day: string; stepId: string });

describe("the bundled agents", () => {
  it("dispatcher, dreamer, executor, observer and planner are valid agent files", () => {
    const dir = bundledAgentsDir();
    expect(readdirSync(dir).sort()).toEqual(["dispatcher.md", "dreamer.md", "executor.md", "observer.md", "planner.md"]);
    for (const f of readdirSync(dir)) expect(() => parseAgentFile(readFileSync(join(dir, f), "utf8"), f)).not.toThrow();
  });

  it("the read-only roles cannot write, and only the executor runs unprompted", () => {
    const load = (n: string) => parseAgentFile(readFileSync(join(bundledAgentsDir(), `${n}.md`), "utf8"), `${n}.md`);
    expect(load("dispatcher").tools).toEqual(["Read", "Glob", "Grep"]);
    expect(load("planner").tools).toEqual(["Read", "Glob", "Grep"]); // it reads; the plan is written by code, after checking
    expect(load("planner").permissionMode).toBe("dontAsk");
    expect(load("dreamer").tools).toEqual(["Read", "Glob", "Grep"]);
    expect(load("dreamer").disallowedTools).toEqual(expect.arrayContaining(["Edit", "Write", "Bash"]));
    expect(load("observer").disallowedTools).toEqual(expect.arrayContaining(["Edit", "Write"]));
    expect(load("executor").permissionMode).toBe("bypassPermissions");
    expect(load("dispatcher").permissionMode).toBe("dontAsk");
    expect(load("observer").permissionMode).toBe("dontAsk");
    expect(load("executor").disallowedTools).toEqual(expect.arrayContaining(["Bash(git push*)"]));
  });
});

describe("roboto step", () => {
  it("runs the fake agent, stores the events and the cost, and status shows it", async () => {
    const dir = setup();
    const h = harness();
    expect(await run(["step", dir, "--fake", "-p", "what next?"], h.io)).toBe(0);
    expect(h.out()).toContain("▶ dispatcher");
    expect(h.out()).toContain("Hello from FakeAgent.");
    expect(h.out()).toContain("✓ success, 1 turns, $0.0100");
    expect(events(dir).map((e) => e.type)).toEqual(["step.started", "assistant.text", "step.finished"]);
    const [entry] = ledger(dir);
    expect(entry).toMatchObject({ role: "dispatcher", outcome: "success", costUsd: 0.01, day: "2026-11-27" });
    expect(entry?.stepId).not.toBe("");

    const s = harness();
    expect(await run(["status", dir], s.io)).toBe(0);
    expect(s.out()).toContain("$0.01 of $5.00 on 2026-11-27 UTC");
    expect(s.out()).toContain("last step    dispatcher, success");
  });

  it("gives a step no more than what is left of the day", async () => {
    const dir = setup("[budget]\ndaily_usd = 0.30\n");
    const agent = new FakeAgent([{ type: "assistant.text", text: "ok" }], { costUsd: 0.2 });
    await run(["step", dir, "-p", "x"], harness({ runner: agent }).io);
    expect(agent.requests[0]?.maxBudgetUsd).toBe(0.3); // dispatcher's own limit is 0.30, 0.30 left
    const second = new FakeAgent();
    await run(["step", dir, "-p", "y"], harness({ runner: second }).io);
    expect(second.requests[0]?.maxBudgetUsd).toBe(0.1); // 0.30 - 0.20 spent
  });

  it("refuses to start once the daily budget is spent", async () => {
    const dir = setup("[budget]\ndaily_usd = 0.30\n");
    await run(["step", dir, "-p", "x"], harness({ runner: new FakeAgent([{ type: "assistant.text", text: "ok" }], { costUsd: 0.31 }) }).io);
    const agent = new FakeAgent();
    const h = harness({ runner: agent });
    expect(await run(["step", dir, "-p", "again"], h.io)).toBe(1);
    expect(h.err()).toContain("daily budget is spent");
    expect(agent.requests).toHaveLength(0);
    // the next UTC day it runs again
    const tomorrow = harness({ runner: agent, now: () => new Date("2026-11-28T00:05:00Z") });
    expect(await run(["step", dir, "-p", "again"], tomorrow.io)).toBe(0);
  });

  it("a failed step still records its cost, shows its stop code, and exits 1", async () => {
    const dir = setup();
    const h = harness({ runner: new FakeAgent([], { outcome: "error_max_budget_usd", costUsd: 0.3, errors: ["limit"] }) });
    expect(await run(["step", dir, "-p", "x"], h.io)).toBe(1);
    expect(h.out()).toContain("stop: budget_step");
    expect(h.out()).toContain("may retry this on its own");
    expect(ledger(dir)[0]).toMatchObject({ outcome: "error_max_budget_usd", costUsd: 0.3 });
  });

  it("a runner that throws is a failed step, not a crash", async () => {
    const dir = setup();
    const h = harness({ runner: new FakeAgent([], {}, new Error("no network")) });
    expect(await run(["step", dir, "-p", "x"], h.io)).toBe(1);
    expect(h.out()).toContain("stop: sdk_error");
    expect(h.out()).toContain("no network");
  });

  it("explains an unknown agent, and a project agent overrides the bundled one", async () => {
    const dir = setup();
    const h = harness({ runner: new FakeAgent() });
    expect(await run(["step", dir, "-a", "ghost", "-p", "x"], h.io)).toBe(1);
    expect(h.err()).toContain('no agent "ghost"');

    execFileSync("mkdir", ["-p", join(dir, ".roboto", "agents")]);
    writeFileSync(join(dir, ".roboto", "agents", "dispatcher.md"), "---\nname: dispatcher\nmodel: opus\nmaxBudgetUsd: 0.05\n---\nMine.");
    const agent = new FakeAgent();
    await run(["step", dir, "-p", "x"], harness({ runner: agent }).io);
    expect(agent.requests[0]?.spec).toMatchObject({ model: "opus", prompt: "Mine." });
    expect(agent.requests[0]?.maxBudgetUsd).toBe(0.05);
  });

  it("needs a prompt", async () => {
    const h = harness();
    expect(await run(["step", setup(), "--fake"], h.io)).toBe(1);
    expect(h.err()).toContain("--prompt");
  });
});

describe("tokens in the ledger", () => {
  it("a step's token usage is written to its ledger line, for measuring efficiency", async () => {
    const dir = setup();
    const usage = { inputTokens: 1000, cachedInputTokens: 400, outputTokens: 200, reasoningOutputTokens: 50 };
    const h = harness({ runner: new FakeAgent(undefined, { usage }) });
    expect(await run(["step", dir, "-a", "dispatcher", "-p", "go"], h.io)).toBe(0);
    expect(ledger(dir)[0]).toMatchObject({ usage });
  });
  it("a step that reported none has no usage field, so nothing is invented", async () => {
    const dir = setup();
    await run(["step", dir, "--fake", "-p", "go"], harness().io);
    expect(ledger(dir)[0]).not.toHaveProperty("usage");
  });
});
