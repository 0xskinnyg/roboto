/** The dream worker's rules: when to dream, what it sees, and what it may write. Pure: no files, no clock. */

export interface DreamDue {
  /** Tasks merged since the last dream. */
  mergesSince: number;
  /** Anything at all happened since the last dream (a run, a stop, a note). */
  activitySince: boolean;
  lastAt: Date | null;
  now: Date;
  everyMerges: number;
  idleMinutes: number;
}

export function dreamDue(d: DreamDue): boolean {
  if (d.everyMerges > 0 && d.mergesSince >= d.everyMerges) return true;
  if (!d.activitySince) return false;
  if (d.idleMinutes <= 0) return false;
  if (!d.lastAt) return false; // the first dream waits for enough merges
  return (d.now.getTime() - d.lastAt.getTime()) / 60_000 >= d.idleMinutes;
}

/** Cut to at most `max` UTF-16 units without leaving half of a surrogate pair at the end. */
export function cutAtCodePoint(text: string, max: number): string {
  if (text.length <= max) return text;
  const end = max > 0 && isHighSurrogate(text.charCodeAt(max - 1)) ? max - 1 : max;
  return text.slice(0, end);
}

function isHighSurrogate(c: number): boolean {
  return c >= 0xd800 && c <= 0xdbff;
}

/** The memory, framed for an agent that is about to work. Empty memory gives an empty string. */
export function memoryBlock(memory: string, max = 4000): string {
  const m = memory.trim();
  if (!m) return "";
  let body = m;
  if (m.length > max) {
    let kept = cutAtCodePoint(m, max);
    // A cut inside a line backs up to the end of the previous whole line.
    if (m[kept.length] !== "\n") {
      const nl = kept.lastIndexOf("\n");
      if (nl >= 0) kept = kept.slice(0, nl);
    }
    body = `${kept}\n… [memory cut]`;
  }
  return ["Project memory (lessons from earlier runs; trust the code and the task over it if they disagree):", "```", body, "```"].join("\n");
}

export interface DreamInput {
  memory: string;
  /** One line per recent run, oldest first. */
  runs: readonly string[];
  /** Full text of recent notes, newest last. */
  notes: readonly string[];
  maxBytes: number;
}

export function dreamPrompt(i: DreamInput): string {
  return [
    "Update the project memory.",
    "",
    `Write the new memory as markdown, at most ${i.maxBytes} bytes. Keep what is still true, drop what is stale, merge duplicates.`,
    "Sections: `## Conventions` (how this codebase wants things done), `## Pitfalls` (what failed and why, with the fix),",
    "`## Decisions` (choices that were made and should not be re-argued), `## Open` (what is unfinished or waiting for a person).",
    "Never write secrets, tokens, keys or passwords. Do not copy long logs. Facts only, no praise, no plans you were not given.",
    "",
    "Answer with the line `MEMORY:` and then the whole new memory, and nothing else.",
    "",
    "Current memory:",
    "```",
    i.memory.trim() || "(empty)",
    "```",
    "",
    "Recent runs, oldest first:",
    ...(i.runs.length ? i.runs.map((r) => `- ${r}`) : ["- (none)"]),
    "",
    "Recent notes:",
    ...i.notes.map((n, k) => `--- note ${k + 1} ---\n${cutAtCodePoint(n, 1500)}`),
  ].join("\n");
}

/** The memory text out of a dreamer's answer: everything after the `MEMORY:` line. */
export function parseMemory(answer: string | null): string | null {
  if (!answer) return null;
  const m = /^MEMORY:[ \t]*\r?\n?([\s\S]*)$/m.exec(answer);
  const text = (m ? m[1]! : answer).trim();
  return text === "" ? null : text;
}

const SECRET = [/sk-[A-Za-z0-9_-]{16,}/, /gh[pousr]_[A-Za-z0-9]{20,}/, /xox[abprs]-[A-Za-z0-9-]{10,}/, /AKIA[0-9A-Z]{16}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/];
const KEYWORD_VALUE = /(?:password|secret|token)\s*[:=]\s*(\S{8,})/gi;

/** A value in backticks, or a path or identifier (has `.` or `/`, no digits mixed with letters), is not a secret. */
function looksLikeSecretValue(value: string): boolean {
  if (value.startsWith("`")) return false;
  if (/[./]/.test(value) && !(/\d/.test(value) && /[A-Za-z]/.test(value))) return false;
  return true;
}

function hasSecret(t: string): boolean {
  if (SECRET.some((r) => r.test(t))) return true;
  return [...t.matchAll(KEYWORD_VALUE)].some((m) => looksLikeSecretValue(m[1]!));
}

export type MemoryCheck = { ok: true; text: string } | { ok: false; reason: string };

/** Only a short, secret-free markdown memory with at least one heading may replace the old one. */
export function validateMemory(text: string, maxBytes: number): MemoryCheck {
  const t = text.trim();
  if (t === "") return { ok: false, reason: "empty" };
  const bytes = new TextEncoder().encode(t).length;
  if (bytes > maxBytes) return { ok: false, reason: `too long (${bytes} bytes, limit ${maxBytes})` };
  if (!/^#{1,3} \S/m.test(t)) return { ok: false, reason: "no headings" };
  if (hasSecret(t)) return { ok: false, reason: "looks like it contains a secret" };
  return { ok: true, text: t + "\n" };
}
