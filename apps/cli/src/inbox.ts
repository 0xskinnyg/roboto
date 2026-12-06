import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { STATE_DIR } from "./commands.js";
import { appendLine } from "./store.js";

const INBOX = "inbox.md";
const TAKING = "inbox.taking";
const MERGING = "inbox.merging-";
let counter = 0;

/** Adds one line to the inbox: a task for Roboto, or `@reopen KEY`. Several people and processes may append at once. */
export function appendInbox(dir: string, text: string): void {
  const line = text.replace(/\s+/g, " ").trim();
  if (line === "") return;
  const state = join(resolve(dir), STATE_DIR);
  mkdirSync(state, { recursive: true });
  appendLine(join(state, INBOX), line);
}

/**
 * Reads everything in the inbox: a `taking` file left by an earlier take, plus any new lines. The inbox file is
 * renamed first, so a line appended while we read lands in a new inbox and is not lost. `inbox.taking` stays in
 * place until `commitInbox`, so a crash before the caller has saved the lines leaves them for the next take.
 */
export function takeInbox(dir: string, afterRename?: () => void): string {
  const state = join(resolve(dir), STATE_DIR);
  const inbox = join(state, INBOX);
  const taking = join(state, TAKING);
  // Files a crashed take left half-merged come first, oldest name first.
  const pending = existsSync(state) ? readdirSync(state).filter((n) => n.startsWith(MERGING)).sort() : [];
  const todo = pending.map((n) => join(state, n));
  if (existsSync(inbox)) {
    // Rename first: a line appended from now on lands in a fresh inbox, and is not lost by the merge below.
    const merging = join(state, `${MERGING}${process.pid}-${counter++}`);
    renameSync(inbox, merging);
    todo.push(merging);
  }
  afterRename?.();
  for (const file of todo) {
    if (!existsSync(taking)) renameSync(file, taking);
    else {
      const left = readFileSync(taking, "utf8");
      // A left-over file may end mid-line (a crash while writing); never glue the new first line onto it.
      if (left !== "" && !left.endsWith("\n")) appendFileSync(taking, "\n");
      appendFileSync(taking, readFileSync(file, "utf8"));
      unlinkSync(file);
    }
  }
  if (!existsSync(taking)) return "";
  // Hand-edited or old files may hold blank lines; each would become a task with an empty title.
  const lines = readFileSync(taking, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim() !== "");
  return lines.length ? lines.join("\n") + "\n" : "";
}

/** Drops the lines `takeInbox` returned. Call it only once they are safely written elsewhere. */
export function commitInbox(dir: string): void {
  rmSync(join(resolve(dir), STATE_DIR, TAKING), { force: true });
}
