import { insertAfterPriority, parseBacklog, setStatus } from "./backlog.js";

export interface InboxResult {
  text: string;
  /** Keys of the new ASK tasks. */
  added: string[];
  reopened: string[];
  /** `@reopen` lines that named a task that is not in the backlog. */
  unknown: string[];
}

const ROBOTO_NOTE = /^\s+Roboto:/;
const MAX_ASK = 500;

/** One line of free text becomes one task title; it cannot smuggle in a dependency. */
const oneLine = (s: string) => s.replace(/\s+/g, " ").replace(/\(after:/gi, "(after -").trim().slice(0, MAX_ASK);

/**
 * Turns what a person sent (`roboto ask`, Discord) into backlog changes.
 *   some text        a new open task ASK-<n> at the top, so it is picked first
 *   @reopen KEY      the task is open again, and Roboto's old notes under it are removed
 * Pure: the caller reads and writes the files.
 */
export function mergeInbox(backlogText: string, inboxText: string): InboxResult {
  let text = backlogText;
  const added: string[] = [];
  const reopened: string[] = [];
  const unknown: string[] = [];
  const asks: string[] = [];
  const tasks = parseBacklog(backlogText);
  const known = new Set(tasks.map((t) => t.key));
  const openAsks = new Set(tasks.filter((t) => t.status === "open" && /^ASK-\d+$/.test(t.key)).map((t) => t.title));

  for (const raw of inboxText.split(/\r?\n/)) {
    const line = raw.replace(/^\s*[-*]\s+/, "").trim();
    if (!line) continue;
    const re = /^@reopen\s+(\S+)\s*$/i.exec(line);
    if (!re) {
      // After a crash between the backlog write and the inbox commit, the same lines come back.
      const ask = oneLine(line);
      if (!openAsks.has(ask)) asks.push(ask);
      continue;
    }
    const key = re[1]!;
    if (!known.has(key)) {
      unknown.push(key);
      continue;
    }
    text = setStatus(text, key, "open");
    const lines = text.split("\n");
    const i = lines.findIndex((l) => new RegExp(`^- \\[[ xX!]\\] ${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} `).test(l));
    while (ROBOTO_NOTE.test(lines[i + 1] ?? "")) lines.splice(i + 1, 1);
    text = lines.join("\n");
    reopened.push(key);
  }

  if (asks.length) {
    const highest = parseBacklog(text).reduce((n, t) => Math.max(n, Number(/^ASK-(\d+)$/.exec(t.key)?.[1] ?? 0)), 0);
    const items = asks.map((a, i) => {
      const key = `ASK-${highest + i + 1}`;
      added.push(key);
      return `- [ ] ${key} ${a}`;
    });
    text = insertAfterPriority(text, items);
  }
  return { text, added, reopened, unknown };
}
