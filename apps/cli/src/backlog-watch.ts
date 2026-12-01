import { readFileSync, watch as fsWatch, writeFileSync, type FSWatcher } from "node:fs";
import { appendFile, readFile } from "node:fs/promises";
import { insertAfterPriority } from "@roboto/core";
import { startWorker, type JiraClient, type SyncReport, type Worker } from "@roboto/backlog-worker";

/** The part of `fs.watch` this adapter uses. Injected so tests need no real files. */
export type RawWatch = (path: string, listener: (event: string) => void) => { close(): void };

const realWatch: RawWatch = (path, listener) => {
  const w: FSWatcher = fsWatch(path, (event) => listener(event));
  // A watch error (the file is gone for a moment) must not crash the process.
  w.on("error", () => undefined);
  return w;
};

export interface WatchFileOptions {
  watch?: RawWatch;
  /** Wait before re-arming after a rename, when the editor is still swapping the file in. Default 50. */
  rearmDelayMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/**
 * Watch one file and call `onChange` on every event. Editors save by writing a new file and renaming it
 * over the old one, which drops the watch on the old inode. So after a `rename` the watch is opened again.
 * Returns a function that stops watching. After it is called, nothing fires.
 */
export function watchFile(path: string, onChange: () => void, opts: WatchFileOptions = {}): () => void {
  const raw = opts.watch ?? realWatch;
  const delay = opts.rearmDelayMs ?? 50;
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let closed = false;
  let current: { close(): void } | undefined;
  let rearm: unknown;

  const arm = (): void => {
    if (closed) return;
    try {
      current = raw(path, (event) => {
        if (closed) return;
        onChange();
        if (event === "rename") {
          current?.close();
          current = undefined;
          if (rearm !== undefined) clearTimer(rearm);
          rearm = setTimer(() => {
            rearm = undefined;
            arm();
          }, delay);
        }
      });
    } catch {
      // The file is missing right now. Try again; the next save brings it back.
      current = undefined;
      rearm = setTimer(() => {
        rearm = undefined;
        arm();
      }, delay);
    }
  };
  arm();

  return () => {
    if (closed) return;
    closed = true;
    if (rearm !== undefined) clearTimer(rearm);
    rearm = undefined;
    current?.close();
    current = undefined;
  };
}

/**
 * Append whole task entries to the end of a file. Existing bytes are never rewritten: a human editing
 * backlog.md at the same moment cannot lose a line to this. A file that does not end in a newline gets one first.
 */
export async function appendEntries(path: string, entries: string[], read: (p: string) => Promise<string> = (p) => readFile(p, "utf8")): Promise<void> {
  if (entries.length === 0) return;
  let existing = "";
  try {
    existing = await read(path);
  } catch {
    existing = "";
  }
  const lead = existing === "" || existing.endsWith("\n") ? "" : "\n";
  await appendFile(path, lead + entries.map((e) => `${e}\n`).join(""), "utf8");
}

/**
 * Put whole task entries after the last priority task (see `insertAfterPriority`). Reads and writes in one
 * synchronous step, so the window for losing a concurrent human edit is as small as it can be.
 */
export function insertEntries(path: string, entries: string[]): void {
  if (entries.length === 0) return;
  let existing = "";
  try {
    existing = readFileSync(path, "utf8");
  } catch {
    existing = "";
  }
  writeFileSync(path, insertAfterPriority(existing, entries), "utf8");
}

export interface BacklogSyncOptions {
  backlogPath: string;
  client: JiraClient;
  now: () => Date;
  debounceMs?: number;
  /** Check Jira again this often (milliseconds). */
  pollMs?: number;
  onSync?: (report: SyncReport | { error: string }) => void;
  /** Adds task entries to the end of the backlog. Default: `appendEntries` on `backlogPath`. */
  appendTasks?: (entries: string[]) => Promise<void>;
  /** The task Roboto is working on now; its ticket moves to In Progress. */
  activeTask?: () => string | undefined;
  /** How a person unblocks a blocked task, for the ticket description. */
  unblockHelp?: (taskKey: string) => string | undefined;
  /** Injection points for tests. The defaults use node:fs. */
  readFile?: (path: string) => Promise<string>;
  watch?: WatchFileOptions["watch"];
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/**
 * Start the backlog worker on a real file: one sync now (a ticket for every task that has none),
 * then one sync after each quiet period that follows a change. Returns the worker; call `stop()` to end it.
 */
export function startBacklogSync(opts: BacklogSyncOptions): Worker {
  const timers = { setTimer: opts.setTimer, clearTimer: opts.clearTimer };
  return startWorker({
    backlogPath: opts.backlogPath,
    client: opts.client,
    now: opts.now,
    debounceMs: opts.debounceMs,
    pollMs: opts.pollMs,
    onSync: opts.onSync,
    activeTask: opts.activeTask,
    unblockHelp: opts.unblockHelp,
    appendTasks: opts.appendTasks ?? ((entries) => appendEntries(opts.backlogPath, entries)),
    readFile: opts.readFile ?? ((p) => readFile(p, "utf8")),
    watch: (p, onChange) => watchFile(p, onChange, { watch: opts.watch, ...timers }),
    ...timers,
  });
}
