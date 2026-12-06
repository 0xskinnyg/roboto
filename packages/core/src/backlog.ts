/**
 * backlog.md: the tasks a project still has. One task per list item, in priority order (first is first).
 *
 *   - [ ] W1 Title of the task (after: A, B)
 *     Any indented lines under it are the task's body.
 *   - [x] W2 A finished task
 *   - [!] W3 A task that needs a human
 */
export type TaskStatus = "open" | "done" | "human";

export interface Task {
  key: string;
  title: string;
  status: TaskStatus;
  deps: string[];
  body: string;
}

const LINE = /^- \[( |x|X|!)\] (\S+)(?:\s+(.*?))?(?:\s*\(after:\s*([^)]*)\))?\s*$/;
/** A body line: indented with at least one space or tab. */
export const INDENTED = /^[ \t]+\S/;
const MARK: Record<TaskStatus, string> = { open: " ", done: "x", human: "!" };

export function parseBacklog(text: string): Task[] {
  const tasks: Task[] = [];
  let current: Task | null = null;
  for (const line of text.split(/\r?\n/)) {
    const m = LINE.exec(line);
    if (m) {
      current = {
        key: m[2]!,
        title: (m[3] ?? "").trim(),
        status: m[1] === " " ? "open" : m[1] === "!" ? "human" : "done",
        deps: (m[4] ?? "").split(",").map((d) => d.trim()).filter(Boolean),
        body: "",
      };
      tasks.push(current);
    } else if (current && INDENTED.test(line)) {
      current.body += (current.body ? "\n" : "") + line.trim();
    } else if (/^\S/.test(line)) {
      current = null; // a heading or any other top-level text ends the task's body
    }
  }
  return tasks;
}

/** Open tasks whose dependencies are all done, in file order. A task whose key appeared earlier in the file is skipped. */
export function ready(tasks: readonly Task[]): Task[] {
  const done = new Set(tasks.filter((t) => t.status === "done").map((t) => t.key));
  const seen = new Set<string>();
  return tasks.filter((t) => {
    const repeat = seen.has(t.key);
    seen.add(t.key);
    return !repeat && t.status === "open" && t.deps.every((d) => done.has(d));
  });
}

export interface StuckDeps {
  /** Open tasks that wait on keys that are not in the backlog, in file order. */
  missing: { task: string; keys: string[] }[];
  /** Cycles among open tasks, each once, starting at the task that comes first in the file. */
  cycles: string[][];
}

/** Why open tasks can never start: `after` keys that are not in the backlog, and loops among open tasks. Pure. */
export function stuckDeps(tasks: readonly Task[]): StuckDeps {
  const all = new Set(tasks.map((t) => t.key));
  const open = new Map<string, Task>();
  for (const t of tasks) if (t.status === "open" && !open.has(t.key)) open.set(t.key, t);
  const order = [...open.keys()];
  const missing: StuckDeps["missing"] = [];
  for (const t of open.values()) {
    const keys = [...new Set(t.deps.filter((d) => !all.has(d)))];
    if (keys.length) missing.push({ task: t.key, keys });
  }
  const cycles: string[][] = [];
  const seenCycles = new Set<string>();
  const done = new Set<string>();
  const path: string[] = [];
  const visit = (key: string): void => {
    const at = path.indexOf(key);
    if (at >= 0) {
      const loop = path.slice(at);
      const first = loop.reduce((best, k, i) => (order.indexOf(k) < order.indexOf(loop[best]!) ? i : best), 0);
      const norm = [...loop.slice(first), ...loop.slice(0, first)];
      if (!seenCycles.has(norm.join("\0"))) {
        seenCycles.add(norm.join("\0"));
        cycles.push(norm);
      }
      return;
    }
    if (done.has(key)) return;
    path.push(key);
    for (const d of open.get(key)!.deps) if (open.has(d)) visit(d);
    path.pop();
    done.add(key);
  };
  for (const key of order) visit(key);
  return { missing, cycles };
}

/** One sentence per problem found by `stuckDeps`, joined with "; ". Empty when nothing is stuck. Pure. */
export function describeStuck(s: StuckDeps): string {
  const parts = s.missing.map((m) => `${m.task} waits for ${m.keys.join(", ")}, which ${m.keys.length > 1 ? "are" : "is"} not in the backlog`);
  for (const c of s.cycles) {
    parts.push(c.length === 1 ? `${c[0]} waits for itself` : `${c.join(" -> ")} -> ${c[0]} wait on each other in a loop`);
  }
  return parts.join("; ");
}

/** Keys that appear more than once, each listed once, in the order of their first repeat. Pure. */
export function duplicateKeys(tasks: readonly Task[]): string[] {
  const seen = new Set<string>();
  const dups = new Set<string>();
  for (const t of tasks) {
    if (seen.has(t.key)) dups.add(t.key);
    seen.add(t.key);
  }
  return [...dups];
}

export class BacklogError extends Error {
  override name = "BacklogError";
}

/** Change one task's status. `note` is added under the task, so a human sees why. Returns the new text. */
export function setStatus(text: string, key: string, status: TaskStatus, note?: string): string {
  const lines = text.split("\n");
  const i = lines.findIndex((l) => {
    const m = LINE.exec(l);
    return m !== null && m[2] === key;
  });
  if (i < 0) throw new BacklogError(`no task ${key} in the backlog`);
  lines[i] = lines[i]!.replace(/^- \[[ xX!]\]/, `- [${MARK[status]}]`);
  if (note) {
    const cr = lines[i]!.endsWith("\r") ? "\r" : "";
    const noteLine = `  Roboto: ${note.replace(/\s+/g, " ").trim()}${cr}`;
    // An older note directly under the task is replaced, so a re-marked task keeps one note.
    const older = /^[ \t]+Roboto:/.test(lines[i + 1] ?? "") ? 1 : 0;
    lines.splice(i + 1, older, noteLine);
  }
  return lines.join("\n");
}

/**
 * Which tasks jump the queue: the ones a person asked for. Priority is decided here, in one place.
 * Marker: the key of a `roboto ask` task (`ASK-<n>`, see `mergeInbox`), or, when the caller knows the
 * Jira project key, a key of that project (`<PROJECT>-<n>`, an imported ticket). Other keys never match.
 */
export const isPriorityTask = (t: Pick<Task, "key">, jiraProject?: string): boolean => {
  if (/^ASK-\d+$/.test(t.key)) return true;
  if (!jiraProject) return false;
  const prefix = `${jiraProject}-`;
  return t.key.startsWith(prefix) && /^\d+$/.test(t.key.slice(prefix.length));
};

/**
 * Put new task entries right after the last open task that `isPriority` accepts (with that task's indented
 * body), so priority work stays first in, first out. With no such task they go before the first open task;
 * with no open task at all they go at the end. An entry is a task line plus its indented body (lines joined
 * by "\n"). No other line is rewritten, and the text keeps its trailing newline. Pure.
 */
export function insertAfterPriority(text: string, entries: readonly string[], isPriority: (t: Task) => boolean = isPriorityTask): string {
  if (entries.length === 0) return text;
  const crlf = text.includes("\r\n");
  const block = entries.flatMap((e) => (crlf ? e.replace(/\r/g, "") : e).replace(/\n+$/, "").split("\n"));
  const lines = text.split("\n");
  const hadNewline = text.endsWith("\n");
  if (hadNewline) lines.pop();
  if (text === "") lines.length = 0;

  let firstOpen = -1;
  let afterPriority = -1;
  for (let i = 0; i < lines.length; i++) {
    const m = LINE.exec(lines[i]!);
    if (!m || m[1] !== " ") continue;
    if (firstOpen < 0) firstOpen = i;
    const task: Task = { key: m[2]!, title: (m[3] ?? "").trim(), status: "open", deps: (m[4] ?? "").split(",").map((d) => d.trim()).filter(Boolean), body: "" };
    if (!isPriority(task)) continue;
    let end = i + 1;
    for (;;) {
      if (end < lines.length && INDENTED.test(lines[end]!)) {
        end++;
        continue;
      }
      // A blank run belongs to the body only when more indented body follows it.
      let next = end;
      while (next < lines.length && lines[next]!.trim() === "") next++;
      if (next > end && next < lines.length && INDENTED.test(lines[next]!)) {
        end = next;
        continue;
      }
      break;
    }
    afterPriority = end;
  }
  const at = afterPriority >= 0 ? afterPriority : firstOpen >= 0 ? firstOpen : lines.length;
  if (!crlf) {
    lines.splice(at, 0, ...block);
    return lines.join("\n") + "\n";
  }
  // Existing lines already carry their "\r"; give the new ones the same, and end the file with "\r\n".
  // A last line with no newline gains one when entries follow it, so it needs its "\r" too.
  if (at === lines.length && lines.length > 0 && !lines[at - 1]!.endsWith("\r")) lines[at - 1] += "\r";
  lines.splice(at, 0, ...block.map((l) => `${l}\r`));
  const out = lines.join("\n");
  return out + (out.endsWith("\r") ? "\n" : "\r\n");
}

export function findTask(tasks: readonly Task[], key: string): Task | undefined {
  return tasks.find((t) => t.key === key);
}
