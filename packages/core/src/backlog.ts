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

const LINE = /^- \[( |x|X|!)\] (\S+) (.*?)(?:\s*\(after:\s*([^)]*)\))?\s*$/;
const MARK: Record<TaskStatus, string> = { open: " ", done: "x", human: "!" };

export function parseBacklog(text: string): Task[] {
  const tasks: Task[] = [];
  let current: Task | null = null;
  for (const line of text.split(/\r?\n/)) {
    const m = LINE.exec(line);
    if (m) {
      current = {
        key: m[2]!,
        title: m[3]!.trim(),
        status: m[1] === " " ? "open" : m[1] === "!" ? "human" : "done",
        deps: (m[4] ?? "").split(",").map((d) => d.trim()).filter(Boolean),
        body: "",
      };
      tasks.push(current);
    } else if (current && /^\s{2,}\S/.test(line)) {
      current.body += (current.body ? "\n" : "") + line.trim();
    } else if (/^\S/.test(line)) {
      current = null; // a heading or any other top-level text ends the task's body
    }
  }
  return tasks;
}

/** Open tasks whose dependencies are all done, in file order. */
export function ready(tasks: readonly Task[]): Task[] {
  const done = new Set(tasks.filter((t) => t.status === "done").map((t) => t.key));
  return tasks.filter((t) => t.status === "open" && t.deps.every((d) => done.has(d)));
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
  if (note) lines.splice(i + 1, 0, `  Roboto: ${note.replace(/\s+/g, " ").trim()}`);
  return lines.join("\n");
}

export function findTask(tasks: readonly Task[], key: string): Task | undefined {
  return tasks.find((t) => t.key === key);
}
