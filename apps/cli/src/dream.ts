import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { checkBudgets, dayKey, dreamDue, dreamPrompt, executeStep, memoryBlock, parseMemory, stepCap, validateMemory, type AgentRunner, type StepRequest } from "@roboto/core";
import type { RobotoConfig } from "@roboto/shared";
import { FileStore, writeFileAtomic } from "./store.js";
import { bundledAgentsDir, loadAgent } from "./step.js";
import { STATE_DIR } from "./commands.js";

export const MEMORY_FILE = "memory.md";
const STATE_FILE = "dream.json";
const KEEP_NOTES = 200;

export interface DreamState {
  mergesSince: number;
  lastAt: string | null;
}

const stateDir = (dir: string) => join(dir, STATE_DIR);

export function readDreamState(dir: string): DreamState {
  try {
    const s = JSON.parse(readFileSync(join(stateDir(dir), STATE_FILE), "utf8")) as Partial<DreamState>;
    const n = s.mergesSince;
    return { mergesSince: typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : 0, lastAt: typeof s.lastAt === "string" ? s.lastAt : null };
  } catch {
    return { mergesSince: 0, lastAt: null };
  }
}

function writeAtomic(file: string, text: string): void {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileAtomic(file, text);
}

export function writeDreamState(dir: string, s: DreamState): void {
  writeAtomic(join(stateDir(dir), STATE_FILE), JSON.stringify(s) + "\n");
}

export function noteMerge(dir: string): void {
  const s = readDreamState(dir);
  writeDreamState(dir, { ...s, mergesSince: s.mergesSince + 1 });
}

export function readMemory(dir: string): string {
  try {
    return readFileSync(join(stateDir(dir), MEMORY_FILE), "utf8");
  } catch {
    return "";
  }
}

/** Keeps the newest `keep` notes. Names start with a timestamp, so name order is age order. */
export function pruneNotes(dir: string, keep = KEEP_NOTES): number {
  const nd = join(stateDir(dir), "notes");
  if (!existsSync(nd)) return 0;
  const names = readdirSync(nd).filter((n) => n.endsWith(".md")).sort();
  const drop = names.slice(0, Math.max(0, names.length - keep));
  let removed = 0;
  for (const n of drop) {
    try {
      unlinkSync(join(nd, n));
      removed++;
    } catch {
      // gone already (another instance pruned) or cannot be removed: skip it
    }
  }
  return removed;
}

/** Gives the planning roles the memory in front of their prompt. The reviewer and the dreamer judge without it. */
export function withMemory(inner: AgentRunner, dir: string): AgentRunner {
  const roles = new Set(["dispatcher", "executor", "planner"]);
  return {
    run(req: StepRequest) {
      const block = roles.has(req.role) ? memoryBlock(readMemory(dir)) : "";
      return inner.run(block ? { ...req, prompt: `${block}\n\n${req.prompt}` } : req);
    },
  };
}

export interface DreamOptions {
  dir: string;
  cfg: RobotoConfig;
  runner: AgentRunner;
  now: () => Date;
  agentsDir?: string;
  signal?: AbortSignal;
  /** Dream even if it is not due. */
  force?: boolean;
  log?: (s: string) => void;
  /** What the other instances on this machine spent today, for the machine-wide cap. */
  othersSpentToday?: () => number;
}

export type DreamResult = { kind: "skipped" } | { kind: "dreamed"; bytes: number; costUsd: number } | { kind: "rejected"; reason: string };

/** Dreams if due. Old notes are pruned on every call, however it ends, and only after a dream has read them. */
export async function maybeDream(o: DreamOptions): Promise<DreamResult> {
  try {
    return await dream(o);
  } finally {
    try {
      pruneNotes(o.dir);
    } catch {
      // pruning is housekeeping: it must not replace the dream's result or its error
    }
  }
}

async function dream(o: DreamOptions): Promise<DreamResult> {
  const { dir, cfg } = o;
  if (!cfg.dream.enabled && !o.force) return { kind: "skipped" };
  const store = new FileStore(dir);
  const state = readDreamState(dir);
  const runs = store.recentRuns(30).reverse();
  const activitySince = state.lastAt === null ? runs.length > 0 : runs.some((r) => r.at > state.lastAt!);
  const due = dreamDue({ mergesSince: state.mergesSince, activitySince, lastAt: state.lastAt ? new Date(state.lastAt) : null, now: o.now(), everyMerges: cfg.dream.every_merges, idleMinutes: cfg.dream.idle_minutes });
  if (!due && !o.force) return { kind: "skipped" };

  const day = dayKey(o.now());
  const verdict = checkBudgets({
    spentTodayUsd: store.spentOn(day),
    capUsd: cfg.budget.daily_usd,
    othersSpentTodayUsd: o.othersSpentToday?.() ?? 0,
    globalCapUsd: cfg.budget.global_daily_usd,
  });
  if (!verdict.ok) return { kind: "skipped" };

  const spec = loadAgent("dreamer", [o.agentsDir ?? join(stateDir(dir), "agents"), bundledAgentsDir()], cfg.roles);
  const nd = join(stateDir(dir), "notes");
  const notes = existsSync(nd) ? readdirSync(nd).filter((n) => n.endsWith(".md")).sort().slice(-6).map((n) => readFileSync(join(nd, n), "utf8")) : [];
  const prompt = dreamPrompt({
    memory: readMemory(dir),
    runs: runs.map((r) => `${r.at} ${r.kind}${r.taskKey ? ` ${r.taskKey}` : ""}${r.code ? ` (${r.code})` : ""}`),
    notes,
    maxBytes: cfg.dream.memory_max_bytes,
  });

  let stepId = "";
  const result = await executeStep(
    { role: spec.name, spec, prompt, cwd: dir, maxBudgetUsd: stepCap(spec.maxBudgetUsd, verdict.remainingUsd), signal: o.signal },
    { runner: o.runner, now: o.now, newId: () => randomUUID(), emit: (e) => { stepId = e.stepId; store.appendEvent(e); } },
  );
  store.appendLedger({ at: o.now().toISOString(), stepId, role: spec.name, provider: spec.provider, model: spec.model, outcome: result.outcome, costUsd: result.costUsd, ...(result.estimated ? { estimated: true } : {}), ...(result.usage ? { usage: result.usage } : {}) });

  // A failed or rejected dream changes nothing but the clock, so it does not run again at once.
  const settle = () => writeDreamState(dir, { mergesSince: 0, lastAt: o.now().toISOString() });
  if (result.outcome !== "success") {
    settle();
    return { kind: "rejected", reason: `the dream step ended with ${result.outcome}` };
  }
  const text = parseMemory(result.text);
  const check = text === null ? ({ ok: false, reason: "no memory in the answer" } as const) : validateMemory(text, cfg.dream.memory_max_bytes);
  settle();
  if (!check.ok) {
    o.log?.(`  dream rejected: ${check.reason}`);
    return { kind: "rejected", reason: check.reason };
  }
  writeAtomic(join(stateDir(dir), MEMORY_FILE), check.text);
  o.log?.(`  memory updated (${check.text.length} bytes)`);
  return { kind: "dreamed", bytes: check.text.length, costUsd: result.costUsd };
}
