import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkBudget, dayKey, executeStep, FakeAgent, secondsUntilReset, stepCap, stopCodeFor, STOPS, type AgentRunner, type StepEvent } from "@roboto/core";
import { AgentFileError, applyRoleOverride, parseAgentFile, type AgentSpec, type RobotoConfig } from "@roboto/shared";
import { realRunner } from "./runner.js";
import { loadConfig, STATE_DIR, UserError, type Out } from "./commands.js";
import { FileStore } from "./store.js";

/** Roboto's own agents folder: <repo>/agents, next to apps/cli whether run from src or from the bundle. */
export function bundledAgentsDir(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "../../../agents");
}

/** An agent file in the project's `.roboto/agents` wins over Roboto's own. */
export function loadAgent(name: string, dirs: readonly string[], roles: RobotoConfig["roles"] = {}): AgentSpec {
  for (const dir of dirs) {
    const file = join(dir, `${name}.md`);
    if (!existsSync(file)) continue;
    try {
      const spec = parseAgentFile(readFileSync(file, "utf8"), `${name}.md`);
      return applyRoleOverride(spec, (roles as Record<string, Parameters<typeof applyRoleOverride>[1]>)[name]);
    } catch (e) {
      if (e instanceof AgentFileError) throw new UserError(e.message);
      throw e;
    }
  }
  throw new UserError(`no agent "${name}". Looked in: ${dirs.join(", ")}`);
}

export interface StepOptions {
  dir: string;
  agent: string;
  prompt: string;
  fake: boolean;
  agentsDir?: string;
  runner?: AgentRunner;
  now: () => Date;
  signal?: AbortSignal;
}

const short = (s: string, n = 110) => (s.length > n ? s.slice(0, n - 1) + "…" : s).replace(/\s+/g, " ");

export function show(e: StepEvent, out: Out): void {
  switch (e.type) {
    case "step.started":
      out.line(`▶ ${e.role} (${e.model}, up to $${e.maxBudgetUsd.toFixed(2)})`);
      break;
    case "assistant.text":
      out.line(e.text.trimEnd());
      break;
    case "tool.call":
      out.line(`  · ${e.tool} ${short(e.input)}`);
      break;
    case "tool.result":
      if (!e.ok) out.line(`  ✗ ${short(e.output)}`);
      break;
    case "step.finished":
      break;
  }
}

/** roboto step: run one agent on a repository, record the events and the cost. Returns the exit code. */
export async function stepCommand(opts: StepOptions, out: Out): Promise<number> {
  const dir = resolve(opts.dir);
  const cfg = loadConfig(dir);
  const spec = loadAgent(opts.agent, [opts.agentsDir ?? join(dir, STATE_DIR, "agents"), bundledAgentsDir()], cfg.roles);
  const store = new FileStore(dir);

  const day = dayKey(opts.now());
  const verdict = checkBudget({ spentTodayUsd: store.spentOn(day), capUsd: cfg.budget.daily_usd });
  if (!verdict.ok) {
    throw new UserError(`${STOPS.budget_day.message} Spent today (${day} UTC) is over the $${cfg.budget.daily_usd.toFixed(2)} cap; it resets in ${Math.round(secondsUntilReset(opts.now()) / 3600)}h.`);
  }
  const cap = stepCap(spec.maxBudgetUsd, verdict.remainingUsd);

  let runner = opts.runner;
  if (!runner) {
    if (opts.fake) runner = new FakeAgent();
    else runner = await realRunner(cfg);
  }

  let stepId = "";
  const result = await executeStep(
    { role: spec.name, spec, prompt: opts.prompt, cwd: dir, maxBudgetUsd: cap, signal: opts.signal },
    {
      runner,
      now: opts.now,
      newId: () => randomUUID(),
      emit: (e) => {
        stepId = e.stepId;
        store.appendEvent(e);
        show(e, out);
      },
    },
  );

  store.appendLedger({ at: opts.now().toISOString(), stepId, role: spec.name, provider: spec.provider, model: spec.model, outcome: result.outcome, costUsd: result.costUsd, ...(result.estimated ? { estimated: true } : {}), ...(result.usage ? { usage: result.usage } : {}) });
  out.line();
  out.line(`${result.outcome === "success" ? "✓" : "✗"} ${result.outcome}, ${result.numTurns} turns, $${result.costUsd.toFixed(4)}${result.estimated ? " (estimated)" : ""}${result.sessionId ? `, session ${result.sessionId}` : ""}`);
  const code = stopCodeFor(result.outcome);
  if (code) {
    out.line(`  stop: ${code}. ${STOPS[code].message}${STOPS[code].autoRestart ? " Roboto may retry this on its own." : ""}`);
    for (const err of result.errors) out.line(`  ${short(err, 200)}`);
  }
  return code ? 1 : 0;
}
