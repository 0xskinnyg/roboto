import type { BacklogTask } from "./plan.js";

const LINE = /^- \[( |x|X|!)\] (\S+) (.*?)(?:\s*\(after:\s*([^)]*)\))?\s*$/;

/** Parse backlog.md into the tasks the worker syncs. Same format as core's backlog, kept here so the worker does not depend on core. */
export function parseTasks(text: string): BacklogTask[] {
  const tasks: BacklogTask[] = [];
  let current: BacklogTask | null = null;
  for (const line of text.split(/\r?\n/)) {
    const m = LINE.exec(line);
    if (m) {
      current = { key: m[2]!, title: m[3]!.trim(), status: m[1] === " " ? "open" : m[1] === "!" ? "human" : "done", body: "" };
      tasks.push(current);
    } else if (current && /^\s{2,}\S/.test(line)) {
      current.body += (current.body ? "\n" : "") + line.trim();
    } else if (/^\S/.test(line)) {
      current = null;
    }
  }
  return tasks;
}

/** A stable string for what the worker syncs. Equal signatures mean nothing to do. */
export function signature(tasks: readonly BacklogTask[]): string {
  return JSON.stringify(tasks.map((t) => [t.key, t.title, t.status, t.body, t.active ?? false]));
}

/** True when the backlog differs from the last synced one. `last` is undefined before the first successful sync. */
export function changedSince(last: string | undefined, tasks: readonly BacklogTask[]): boolean {
  return last === undefined || last !== signature(tasks);
}
