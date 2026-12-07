import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { StepEvent } from "@roboto/core";
import { requireConfigFile, STATE_DIR, type Out } from "./commands.js";
import { show } from "./step.js";
import { Tail } from "./watch.js";

export interface LogsOptions {
  dir: string;
  /** How many of the latest events to print. */
  count: number;
  /** Keep printing new events until `signal` aborts. */
  follow?: boolean;
  signal?: AbortSignal;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  pollMs?: number;
  /** First window read from the end of the file. Default 1 MiB. */
  windowBytes?: number;
}

export const LOGS_WINDOW_BYTES = 1024 * 1024;
export const LOGS_MAX_WINDOW_BYTES = 64 * 1024 * 1024;

/** A step's event, or undefined for a blank, corrupt or non-event (activity) line. */
function parse(line: string): StepEvent | undefined {
  try {
    const v = JSON.parse(line) as { type?: unknown };
    return v && typeof v.type === "string" && v.type !== "activity" ? (v as StepEvent) : undefined;
  } catch {
    return undefined;
  }
}

/** Reads a window from the end of the file, and doubles it (up to a limit) while it holds fewer than `count` events and the file is larger. */
function lastEvents(tail: Tail, file: string, count: number, windowBytes: number): StepEvent[] {
  let window = Math.max(1, windowBytes);
  for (;;) {
    const events = tail.tail(window).flatMap((l) => parse(l) ?? []);
    const size = existsSync(file) ? statSync(file).size : 0;
    if (events.length >= count || window >= size || window >= LOGS_MAX_WINDOW_BYTES) return events;
    window = Math.min(window * 2, LOGS_MAX_WINDOW_BYTES);
  }
}

/** roboto logs: the last events in `.roboto/events.jsonl`, in the format `roboto step` prints. */
export async function logsCommand(o: LogsOptions, out: Out): Promise<void> {
  const root = resolve(o.dir);
  const file = join(root, STATE_DIR, "events.jsonl");
  // Recorded events are enough to read; without them the folder must be a workspace.
  if (!existsSync(file)) requireConfigFile(root);
  const tail = new Tail(file);
  const events = lastEvents(tail, file, o.count, o.windowBytes ?? LOGS_WINDOW_BYTES);
  if (events.length === 0 && !o.follow) {
    out.line("no events yet.");
    return;
  }
  for (const e of o.count > 0 ? events.slice(-o.count) : []) show(e, out);
  if (!o.follow) return;

  const signal = o.signal ?? new AbortController().signal;
  const sleep = o.sleep ?? ((ms: number, s: AbortSignal) => new Promise<void>((done) => {
    if (s.aborted) return done();
    const t = setTimeout(done, ms);
    s.addEventListener("abort", () => (clearTimeout(t), done()), { once: true });
  }));
  while (!signal.aborted) {
    await sleep(o.pollMs ?? 500, signal);
    for (const l of tail.poll()) {
      const e = parse(l);
      if (e) show(e, out);
    }
  }
}
