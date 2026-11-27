import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { STATE_DIR } from "./commands.js";

const INBOX = "inbox.md";
const TAKING = "inbox.taking";

/** Adds one line to the inbox: a task for Roboto, or `@reopen KEY`. Several people and processes may append at once. */
export function appendInbox(dir: string, text: string): void {
  const state = join(resolve(dir), STATE_DIR);
  mkdirSync(state, { recursive: true });
  appendFileSync(join(state, INBOX), text.replace(/\s+/g, " ").trim() + "\n");
}

/**
 * Takes everything in the inbox, leaving it empty. The file is renamed first, so a line appended while
 * we read lands in a new inbox and is not lost; a crash after the rename leaves the lines for the next call.
 */
export function takeInbox(dir: string): string {
  const state = join(resolve(dir), STATE_DIR);
  const inbox = join(state, INBOX);
  const taking = join(state, TAKING);
  if (existsSync(inbox)) {
    if (existsSync(taking)) {
      appendFileSync(taking, readFileSync(inbox, "utf8"));
      unlinkSync(inbox);
    } else renameSync(inbox, taking);
  }
  if (!existsSync(taking)) return "";
  const text = readFileSync(taking, "utf8");
  unlinkSync(taking);
  return text;
}
