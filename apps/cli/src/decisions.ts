import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { applyAnswer, parseBacklog, setStatus, type TaskStatus } from "@roboto/core";
import type { Decision } from "@roboto/shared";
import { writeFileAtomic } from "./store.js";
import { STATE_DIR, UserError, loadConfig, requireConfigFile, type Out } from "./commands.js";
import { formatDecision } from "@roboto/core";

const DIR = "decisions";

/** A decision as stored: the question, and once answered, who answered and how. */
export interface StoredDecision extends Decision {
  /** The Discord message that asked it, so a reply to that message answers it. */
  discordMessageId?: string;
  answer?: { by: string; at: string; choice: string; action: string; text?: string };
}

const folder = (dir: string) => join(resolve(dir), STATE_DIR, DIR);
const fileOf = (dir: string, id: string) => join(folder(dir), `${id}.json`);

export function saveDecision(dir: string, d: StoredDecision): void {
  mkdirSync(folder(dir), { recursive: true });
  writeFileAtomic(fileOf(dir, d.id), JSON.stringify(d, null, 2) + "\n");
}

/** Why a parsed value is not a decision, or undefined when it is one. The one place that defines the shape. */
function shapeProblem(v: unknown): string | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return "not a JSON object";
  const r = v as Record<string, unknown>;
  const missing = ["id", "status", "createdAt"].find((k) => typeof r[k] !== "string");
  if (missing) return `missing field ${missing}`;
  if (!Array.isArray(r.options)) return "missing field options";
  if (!r.options.every((o) => typeof o === "object" && o !== null && typeof (o as Record<string, unknown>).key === "string")) {
    return "options must be objects with a key";
  }
  return undefined;
}

/** True only for an object with string `id`, `status` and `createdAt`, and `options` that are objects with a `key`; anything else is a damaged file. */
export function isDecisionShape(v: unknown): v is StoredDecision {
  return shapeProblem(v) === undefined;
}

export function readDecision(dir: string, id: string): StoredDecision | undefined {
  if (!/^[\w.-]+$/.test(id)) return undefined; // an id is a file name; never a path
  const file = fileOf(dir, id);
  if (!existsSync(file)) return undefined;
  try {
    const v: unknown = JSON.parse(readFileSync(file, "utf8"));
    return isDecisionShape(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** Open questions, oldest first. Damaged files are skipped. */
export function listOpen(dir: string): StoredDecision[] {
  const d = folder(dir);
  if (!existsSync(d)) return [];
  return readdirSync(d)
    .filter((f) => f.endsWith(".json"))
    .map((f) => readDecision(dir, f.slice(0, -5)))
    .filter((x): x is StoredDecision => x !== undefined && x.status === "open")
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** Every decision, answered or not, oldest first. */
export function listAll(dir: string): StoredDecision[] {
  const d = folder(dir);
  if (!existsSync(d)) return [];
  return readdirSync(d)
    .filter((f) => f.endsWith(".json"))
    .map((f) => readDecision(dir, f.slice(0, -5)))
    .filter((x): x is StoredDecision => x !== undefined)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** Decision files that cannot be read as a decision, with the reason. Read-only; a missing folder gives none. */
export function damagedDecisions(dir: string): { file: string; reason: string }[] {
  const d = folder(dir);
  if (!existsSync(d)) return [];
  const bad: { file: string; reason: string }[] = [];
  for (const f of readdirSync(d).filter((n) => n.endsWith(".json")).sort()) {
    try {
      const v: unknown = JSON.parse(readFileSync(join(d, f), "utf8"));
      const reason = shapeProblem(v);
      if (reason) bad.push({ file: f, reason });
    } catch (e) {
      bad.push({ file: f, reason: (e as Error).message });
    }
  }
  return bad;
}

/** What the answer does to the task in the backlog; undefined leaves it alone. */
function backlogChange(action: string, text: string | undefined): { status: TaskStatus; note: string } | undefined {
  switch (action) {
    case "skip":
      return { status: "human", note: "skipped by the owner" };
    case "reword":
      return { status: "human", note: "the owner will reword this task" };
    case "retry_with_feedback":
      return { status: "open", note: "retry with the reviewer's feedback" };
    case "retry_after_signin":
      return { status: "open", note: "retry after sign-in" };
    case "other":
      return { status: "open", note: `the owner says: ${text}` };
    default:
      return undefined;
  }
}

/**
 * Record an owner's answer and do what it says. Answering twice, an unknown id and an unknown choice are errors
 * and change nothing. Protected files are never edited: widening a scope only writes `<id>.patch` for the owner to apply.
 */
export function answerDecision(dir: string, id: string, input: string, who: string, now: Date): StoredDecision {
  const d = readDecision(dir, id);
  if (!d) throw new UserError(`no decision ${id}. Open ones: roboto decide ${dir}`);
  if (d.status !== "open") throw new UserError(`decision ${id} is already ${d.status}`);
  let picked;
  try {
    picked = applyAnswer(d, input);
  } catch (e) {
    throw new UserError((e as Error).message);
  }
  const { option, text } = picked;
  if (option.action === "show_scope_patch") {
    writeFileAtomic(      join(folder(dir), `${id}.patch`),
      `# Roboto never edits protected files. To widen the scope, change the guard in roboto.toml yourself.\n# ${d.question}\n`,
    );
  }
  const change = d.task ? backlogChange(option.action, text) : undefined;
  if (change && d.task) {
    const file = join(resolve(dir), loadConfig(dir).backlog);
    const old = existsSync(file) ? readFileSync(file, "utf8") : "";
    if (parseBacklog(old).some((t) => t.key === d.task)) writeFileAtomic(file, setStatus(old, d.task, change.status, change.note));
  }
  const done: StoredDecision = {
    ...d,
    status: "answered",
    answer: { by: who, at: now.toISOString(), choice: option.key, action: option.action, ...(text !== undefined ? { text } : {}) },
  };
  saveDecision(dir, done);
  return done;
}

/** One line saying what an answer did, so the owner is never left with only the label. */
export function followUp(dir: string, d: StoredDecision): string {
  const action = d.answer?.action ?? "";
  if (action === "show_scope_patch") {
    return `wrote ${STATE_DIR}/${DIR}/${d.id}.patch. The task stays [!] until you edit the guard in roboto.toml yourself.`;
  }
  if (action === "raise_cap") return "nothing changed in the backlog. Raise the cap in roboto.toml, then run again.";
  if (action === "wait_utc") return "nothing changed in the backlog. The run can continue after 00:00 UTC.";
  const change = backlogChange(action, d.answer?.text);
  if (!change) return "nothing changed in the backlog.";
  let found = false;
  if (d.task) {
    try {
      const file = join(resolve(dir), loadConfig(dir).backlog);
      found = existsSync(file) && parseBacklog(readFileSync(file, "utf8")).some((t) => t.key === d.task);
    } catch {
      found = false;
    }
  }
  if (!found) return "nothing changed in the backlog: the task was not found.";
  if (action === "skip") return `${d.task} skipped: marked [!] in the backlog.`;
  if (action === "reword") return `${d.task} marked [!]: reword it in the backlog, then it can run.`;
  return `${d.task} reopened: marked [ ] in the backlog, ready to run again.`;
}

/** `roboto decide [dir]` lists open questions; `roboto decide <id> <answer>` answers one. */
export function decideCommand(dir: string, id: string | undefined, answer: string | undefined, who: string, now: Date, out: Out): void {
  requireConfigFile(resolve(dir));
  const warn = () => {
    for (const b of damagedDecisions(dir)) out.line(`warning: damaged decision file ${b.file}: ${b.reason}`);
  };
  if (id !== undefined && answer !== undefined) {
    warn();
    const d = answerDecision(dir, id, answer, who, now);
    out.line(`answered ${d.id}: ${d.answer?.text ?? d.options.find((o) => o.key === d.answer?.choice)?.label}`);
    out.line(followUp(dir, d));
    return;
  }
  if (id !== undefined) {
    warn();
    const d = readDecision(dir, id);
    if (!d) throw new UserError(`no decision ${id}`);
    out.line(d.status === "open" ? formatDecision(d) : `decision ${id} is already ${d.status}`);
    return;
  }
  const open = listOpen(dir);
  warn();
  if (!open.length) out.line("no open decisions.");
  for (const d of open) out.line(formatDecision(d) + "\n");
}
