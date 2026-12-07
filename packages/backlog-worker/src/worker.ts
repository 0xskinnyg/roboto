import type { JiraClient } from "./jira-client.js";
import { changedSince, parseTasks, signature } from "./diff.js";
import { syncOnce, type SyncReport } from "./sync.js";

export interface WorkerDeps {
  backlogPath: string;
  client: JiraClient;
  readFile: (path: string) => Promise<string>;
  /** Start watching `path`. Call `onChange` on every change. Returns a function that stops the watch. */
  watch: (path: string, onChange: () => void) => () => void;
  now: () => Date;
  /** Adds whole task entries to the end of backlog.md. Without it, Jira tickets are not imported. */
  appendTasks?: (entries: string[]) => Promise<void>;
  /** The task Roboto is working on right now. Its ticket is moved to In Progress. Read on every pass. */
  activeTask?: () => string | undefined;
  /** How a person unblocks a blocked task, for the ticket description. */
  unblockHelp?: (taskKey: string) => string | undefined;
  /** Quiet time before a burst of events becomes one sync. Default 300. */
  debounceMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** Look at Jira again this often even when the backlog did not change, so tickets made in Jira arrive by themselves. 0 or unset: never. */
  pollMs?: number;
  /** Called after each sync pass, and with an error when reading or listing fails. */
  onSync?: (report: SyncReport | { error: string }) => void;
}

export interface Worker {
  stop(): void;
  /** Sync now even if the backlog has not changed, to pick up new Jira tickets. */
  refresh(): void;
  /** Resolves when no sync is running or queued. For tests and shutdown. */
  idle(): Promise<void>;
}

/** Sync once now (the initial sync: every task without a ticket gets one), then again after each debounced change. Errors never end the worker. */
export function startWorker(deps: WorkerDeps): Worker {
  const debounceMs = deps.debounceMs ?? 300;
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let stopped = false;
  let timer: unknown;
  let last: string | undefined;
  let running: Promise<void> | undefined;
  let again = false;
  let forced = false; // a refresh or poll is waiting: the next pass syncs even if the backlog did not change
  let poll: unknown;
  const pollMs = deps.pollMs ?? 0;

  const pass = async (): Promise<void> => {
    // Taken before the first await, so a pass already running cannot cancel a later request.
    if (forced) {
      forced = false;
      last = undefined; // forget what was synced: the point is to look at Jira again
    }
    try {
      const active = deps.activeTask?.();
      const tasks = parseTasks(await deps.readFile(deps.backlogPath)).map((t) => (active && t.key === active && t.status === "open" ? { ...t, active: true } : t));
      if (!changedSince(last, tasks)) return;
      const report = await syncOnce({ tasks, client: deps.client, now: deps.now(), appendTasks: deps.appendTasks, unblockHelp: deps.unblockHelp });
      if (report.failed.length === 0) last = signature(tasks);
      deps.onSync?.(report);
    } catch (e) {
      deps.onSync?.({ error: e instanceof Error ? e.message : String(e) });
    }
  };

  const run = (): void => {
    if (stopped) return;
    if (running) {
      again = true;
      return;
    }
    running = (async () => {
      do {
        again = false;
        await pass();
      } while (again && !stopped);
    })().finally(() => {
      running = undefined;
    });
  };

  const unwatch = deps.watch(deps.backlogPath, () => {
    if (stopped) return;
    if (timer !== undefined) clearTimer(timer);
    timer = setTimer(() => {
      timer = undefined;
      run();
    }, debounceMs);
  });
  const arm = (): void => {
    if (stopped || pollMs <= 0) return;
    poll = setTimer(() => {
      poll = undefined;
      if (stopped) return;
      forced = true;
      run();
      arm();
    }, pollMs);
  };
  run();
  arm();

  return {
    refresh() {
      if (stopped) return;
      forced = true;
      run();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      if (timer !== undefined) clearTimer(timer);
      timer = undefined;
      if (poll !== undefined) clearTimer(poll);
      poll = undefined;
      unwatch();
    },
    async idle() {
      while (running) await running;
    },
  };
}
