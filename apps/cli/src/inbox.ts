import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync } from "node:fs";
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
 * Reads everything in the inbox: a `taking` file left by an earlier take, plus any new lines. The inbox file is
 * renamed first, so a line appended while we read lands in a new inbox and is not lost. `inbox.taking` stays in
 * place until `commitInbox`, so a crash before the caller has saved the lines leaves them for the next take.
 */
export function takeInbox(dir: string): string {
  const state = join(resolve(dir), STATE_DIR);
  const inbox = join(state, INBOX);
  const taking = join(state, TAKING);
  if (existsSync(inbox)) {
    if (existsSync(taking)) {
      const left = readFileSync(taking, "utf8");
      // A left-over file may end mid-line (a crash while writing); never glue the new first line onto it.
      if (left !== "" && !left.endsWith("\n")) appendFileSync(taking, "\n");
      appendFileSync(taking, readFileSync(inbox, "utf8"));
      unlinkSync(inbox);
    } else renameSync(inbox, taking);
  }
  return existsSync(taking) ? readFileSync(taking, "utf8") : "";
}

/** Drops the lines `takeInbox` returned. Call it only once they are safely written elsewhere. */
export function commitInbox(dir: string): void {
  rmSync(join(resolve(dir), STATE_DIR, TAKING), { force: true });
}
