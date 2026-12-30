import { appendFileSync, chmodSync, closeSync, existsSync, fstatSync, openSync, readSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { dayKey, type StepEvent, type TokenUsage } from "@roboto/core";

let tmpCounter = 0;

/**
 * Write `text` to a temp file beside `file`, then rename it over `file`, so a crash never leaves a truncated file.
 * The temp name is unique per call, so two writes to the same file never share one.
 */
export function writeFileAtomic(file: string, text: string, mode?: number): void {
  const tmp = `${file}.${process.pid}.${tmpCounter++}.tmp`;
  try {
    writeFileSync(tmp, text, mode === undefined ? "utf8" : { encoding: "utf8", mode });
    // writeFileSync applies `mode` only when it creates the file, so a stale temp file keeps its old mode.
    if (mode !== undefined) chmodSync(tmp, mode);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** A temp file must be this old before `sweepTmp` removes it, so a live writer between write and rename is safe. */
export const TMP_MIN_AGE_MS = 60_000;

/**
 * Removes temp files that a crashed `writeFileAtomic` left in `dir` (`<file>.<pid>.<n>.tmp`).
 * Only regular files matching that name and older than `minAgeMs` (by mtime) go; anything else is untouched.
 * Never throws: a missing directory, a vanished file or one that cannot be removed is skipped.
 * Returns how many files were removed.
 */
export function sweepTmp(dir: string, now: number = Date.now(), minAgeMs: number = TMP_MIN_AGE_MS): number {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    if (!/^.+\.\d+\.\d+\.tmp$/.test(name)) continue;
    const file = join(dir, name);
    try {
      const st = lstatSync(file);
      if (!st.isFile() || now - st.mtimeMs < minAgeMs) continue;
      unlinkSync(file);
      removed++;
    } catch {
      // vanished or not removable: skip
    }
  }
  return removed;
}

export interface LedgerEntry {
  at: string;
  day: string;
  stepId: string;
  role: string;
  provider?: string;
  model?: string;
  outcome: string;
  costUsd: number;
  /** True when the cost is computed from token prices in roboto.toml, not reported by the provider. */
  estimated?: boolean;
  /** Tokens, when the provider reported them. */
  usage?: TokenUsage;
}

/** What Roboto is doing between and around agent steps, for `roboto watch`. Stored beside the step events. */
export interface Activity {
  type: "activity";
  at: string;
  /** info: a phase. result: how a run ended. wait: resting until `until`. */
  kind: "info" | "result" | "wait";
  text: string;
  until?: string;
  /** Where the whole text is, when it is too long for one line (relative to the project). */
  file?: string;
}

/** Text that does not fit on one watch line is kept whole in `.roboto/notes/`. */
export const needsNote = (text: string): boolean => text.includes("\n") || text.length > 80;

export interface RunEntry {
  at: string;
  /** The task, or "" when the run chose none. */
  taskKey: string;
  merged: boolean;
  kind: "idle" | "merged" | "stopped";
  code?: string;
}

/** True for a plain object with a string `at` and `taskKey`, a boolean `merged` and a known `kind`. */
function isRunEntry(v: unknown): v is RunEntry {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  return typeof r.at === "string" && typeof r.taskKey === "string" && typeof r.merged === "boolean" && (r.kind === "idle" || r.kind === "merged" || r.kind === "stopped");
}

/** Appends `line` plus a newline. If the file ends in an unfinished line, a newline goes first, so the line is never glued onto it. Reads only the last byte. */
export function appendLine(file: string, line: string): void {
  let prefix = "";
  try {
    const fd = openSync(file, "r");
    try {
      const size = fstatSync(fd).size;
      if (size > 0) {
        const b = Buffer.alloc(1);
        readSync(fd, b, 0, 1, size - 1);
        if (b[0] !== 0x0a) prefix = "\n";
      }
    } finally {
      closeSync(fd);
    }
  } catch {
    // missing file: nothing to protect
  }
  appendFileSync(file, prefix + line + "\n");
}

/** Appends one JSON record as a line, never glued onto an unfinished last line. */
export function appendJsonLine(file: string, obj: unknown): void {
  appendLine(file, JSON.stringify(obj));
}

/** Events and the cost ledger of one project, as JSON lines under `.roboto/`. A database replaces this in a later milestone. */
export class FileStore {
  readonly dir: string;
  constructor(projectDir: string) {
    this.dir = join(projectDir, ".roboto");
  }

  private file(name: string): string {
    mkdirSync(this.dir, { recursive: true });
    return join(this.dir, name);
  }

  private notes = 0;
  /** Unique per object, so two stores in one process (same pid, counters at 0) never pick the same note name. */
  private readonly noteId = randomBytes(3).toString("hex");

  /** Writes the full text to a numbered file and returns its path, relative to the project. */
  private note(title: string, text: string): string {
    mkdirSync(join(this.dir, "notes"), { recursive: true });
    const name = `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}-${this.noteId}-${String(++this.notes).padStart(3, "0")}.md`;
    writeFileAtomic(join(this.dir, "notes", name), `# ${title}\n\n${text}\n`);
    return join(".roboto", "notes", name);
  }

  appendEvent(e: StepEvent): void {
    const out: StepEvent & { file?: string } = { ...e };
    if (e.type === "assistant.text" && needsNote(e.text)) out.file = this.note("What the agent said", e.text);
    appendJsonLine(this.file("events.jsonl"), out);
  }

  appendActivity(a: Activity): void {
    // The same file as the steps' events, so a watcher sees everything in the order it happened.
    const out = a.kind !== "wait" && needsNote(a.text) ? { ...a, file: this.note(a.text.split("\n")[0]!.slice(0, 80), a.text) } : a;
    appendJsonLine(this.file("events.jsonl"), out);
  }

  appendLedger(entry: Omit<LedgerEntry, "day">): void {
    // A NaN or Infinity cost would serialize as `null`, and a negative one is refused by `ledger()`; either
    // way the line would read back as damaged and the step would vanish from the budget. We keep the step
    // on the ledger with cost 0 and warn on stderr every time, so the unknown spend is never silent.
    let costUsd = entry.costUsd;
    if (!Number.isFinite(costUsd) || costUsd < 0) {
      process.stderr.write(`roboto: step ${entry.stepId} had an invalid cost (${String(costUsd)}); recorded $0 in the ledger\n`);
      costUsd = 0;
    }
    const full: LedgerEntry = { ...entry, costUsd, day: dayKey(new Date(entry.at)) };
    appendJsonLine(this.file("ledger.jsonl"), full);
  }

  /** What the planner last decided, and at which commit, so an empty backlog is not planned again for nothing. */
  lastPlan(): { head: string; done: boolean; at?: string; auditGoal?: string; auditTasks?: number } | null {
    const file = join(this.dir, "last-plan.json");
    if (!existsSync(file)) return null;
    try {
      const v = JSON.parse(readFileSync(file, "utf8")) as { head?: unknown; done?: unknown; at?: unknown; auditGoal?: unknown; auditTasks?: unknown };
      return typeof v.head === "string" && typeof v.done === "boolean" ? { head: v.head, done: v.done, ...(typeof v.at === "string" ? { at: v.at } : {}), ...(typeof v.auditGoal === "string" && Number.isSafeInteger(v.auditTasks) && Number(v.auditTasks) >= 0 ? { auditGoal: v.auditGoal, auditTasks: Number(v.auditTasks) } : {}) } : null;
    } catch {
      return null;
    }
  }

  saveLastPlan(p: { head: string; done: boolean; at?: string; auditGoal?: string; auditTasks?: number }): void {
    writeFileAtomic(this.file("last-plan.json"), JSON.stringify(p) + "\n");
  }

  /** Why the planner's last answer was refused, kept until a plan is accepted. Null when there is none. */
  lastPlanError(): string | null {
    try {
      const s = readFileSync(join(this.dir, "last-plan-error.txt"), "utf8").trim();
      return s === "" ? null : s;
    } catch {
      return null;
    }
  }

  /** Saves the refusal text, or clears it with `null`. */
  saveLastPlanError(msg: string | null): void {
    const file = join(this.dir, "last-plan-error.txt");
    if (msg === null) {
      rmSync(file, { force: true });
      return;
    }
    writeFileAtomic(this.file("last-plan-error.txt"), msg + "\n");
  }

  /** Saves the planner answer that was refused, or clears it with `null`. */
  saveRefusedPlan(text: string | null): void {
    if (text === null) {
      rmSync(join(this.dir, "last-plan-refused.txt"), { force: true });
      return;
    }
    writeFileAtomic(this.file("last-plan-refused.txt"), text);
  }

  /** How many damaged lines the last `ledger()` read skipped. */
  skippedLedgerLines = 0;
  private warnedLedger = false;

  /** Every good ledger entry. A line that does not parse, or lacks a numeric, non-negative `costUsd` or a string `day`, is skipped and counted. */
  ledger(): LedgerEntry[] {
    const f = join(this.dir, "ledger.jsonl");
    this.skippedLedgerLines = 0;
    if (!existsSync(f)) return [];
    const out: LedgerEntry[] = [];
    for (const l of readFileSync(f, "utf8").split("\n")) {
      if (l.trim() === "") continue;
      try {
        const v = JSON.parse(l) as Partial<LedgerEntry> | null;
        if (v && typeof v === "object" && typeof v.costUsd === "number" && Number.isFinite(v.costUsd) && v.costUsd >= 0 && typeof v.day === "string") {
          out.push(v as LedgerEntry);
          continue;
        }
      } catch {
        // fall through: damaged line
      }
      this.skippedLedgerLines++;
    }
    if (this.skippedLedgerLines > 0 && !this.warnedLedger) {
      this.warnedLedger = true;
      process.stderr.write(`roboto: skipped ${this.skippedLedgerLines} damaged line(s) in ${f}\n`);
    }
    return out;
  }

  appendRun(run: RunEntry): void {
    appendJsonLine(this.file("runs.jsonl"), run);
  }

  /** How many lines the last `runs()` read skipped. */
  skippedRunLines = 0;

  /** Every valid run, oldest first. A line that does not parse, or is not a run record, is skipped and counted. */
  runs(): RunEntry[] {
    const f = join(this.dir, "runs.jsonl");
    this.skippedRunLines = 0;
    if (!existsSync(f)) return [];
    const out: RunEntry[] = [];
    for (const l of readFileSync(f, "utf8").split("\n")) {
      if (l.trim() === "") continue;
      try {
        const v: unknown = JSON.parse(l);
        if (isRunEntry(v)) {
          out.push(v);
          continue;
        }
      } catch {
        // fall through: damaged line
      }
      this.skippedRunLines++;
    }
    return out;
  }

  /** Earlier runs, newest first. */
  recentRuns(n: number): RunEntry[] {
    return this.runs().slice(-n).reverse();
  }

  spentOn(day: string): number {
    const sum = this.ledger().filter((l) => l.day === day).reduce((a, l) => a + l.costUsd, 0);
    return Math.round(sum * 1e6) / 1e6;
  }
}
