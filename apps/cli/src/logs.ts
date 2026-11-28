import { join, resolve } from "node:path";
import type { StepEvent } from "@roboto/core";
import { STATE_DIR, type Out } from "./commands.js";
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
}

/** A step's event, or undefined for a blank, corrupt or non-event (activity) line. */
function parse(line: string): StepEvent | undefined {
  try {
    const v = JSON.parse(line) as { type?: unknown };
    return v && typeof v.type === "string" && v.type !== "activity" ? (v as StepEvent) : undefined;
  } catch {
    return undefined;
  }
}

/** roboto logs: the last events in `.roboto/events.jsonl`, in the format `roboto step` prints. */
export async function logsCommand(o: LogsOptions, out: Out): Promise<void> {
  const tail = new Tail(join(resolve(o.dir), STATE_DIR, "events.jsonl"));
  const events = tail.tail(Number.MAX_SAFE_INTEGER).flatMap((l) => parse(l) ?? []);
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
