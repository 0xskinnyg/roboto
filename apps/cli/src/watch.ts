import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { dayKey, parseBacklog, type StepEvent } from "@roboto/core";
import { loadConfig, STATE_DIR } from "./commands.js";
import { instanceView, realPidAlive, type PidAlive } from "./instance.js";
import type { Paint } from "./status.js";
import { FileStore, type Activity } from "./store.js";
import { emptyState, reduce, renderFrame, type WatchInput, type WatchState } from "./watch-view.js";

type Line = StepEvent | Activity;

/** Reads what a file gained since last time, one complete line at a time. */
/** The longest unfinished line kept between polls. A longer one is dropped. */
export const MAX_PARTIAL = 1024 * 1024;

export class Tail {
  private offset = 0;
  private ino: number | undefined;
  /** True while we are inside an oversized line that was dropped, until its newline. */
  private skipping = false;
  private partial: Buffer = Buffer.alloc(0);
  constructor(private readonly file: string) {}

  /** Skips what is already there. */
  seekToEnd(): void {
    if (!existsSync(this.file)) {
      this.offset = 0;
      return;
    }
    const st = statSync(this.file);
    this.offset = st.size;
    this.ino = st.ino;
  }

  /** The last `bytes` of the file as lines, and moves to the end. The first line may be cut, so it is dropped when we did not start at 0. */
  tail(bytes: number): string[] {
    if (!existsSync(this.file)) return [];
    const st = statSync(this.file);
    const size = st.size;
    this.ino = st.ino;
    this.skipping = false;
    const start = Math.max(0, size - bytes);
    // Read one byte before the window, to tell whether it starts exactly at a line start.
    const raw = this.readRange(start > 0 ? start - 1 : 0, size);
    const buf = start > 0 ? raw.subarray(1) : raw;
    this.offset = start + buf.length;
    this.partial = Buffer.alloc(0);
    const lines = this.split(buf);
    if (start > 0 && raw[0] !== 0x0a) lines.shift();
    return lines.filter((l) => l.trim());
  }

  /** New complete lines. A file that shrank or was replaced (new inode) started over. */
  poll(): string[] {
    if (!existsSync(this.file)) return [];
    const st = statSync(this.file);
    const size = st.size;
    if (size < this.offset || (this.ino !== undefined && st.ino !== this.ino)) {
      this.offset = 0;
      this.partial = Buffer.alloc(0);
      this.skipping = false;
    }
    this.ino = st.ino;
    if (size === this.offset) return [];
    const buf = this.readRange(this.offset, size);
    this.offset += buf.length;
    return this.split(Buffer.concat([this.partial, buf])).filter((l) => l.trim());
  }

  /** Splits on the newline byte, keeps the unfinished last line as bytes, and decodes only whole lines. */
  private split(buf: Buffer): string[] {
    const lines: string[] = [];
    let from = 0;
    if (this.skipping) {
      const nl = buf.indexOf(0x0a);
      if (nl === -1) {
        this.partial = Buffer.alloc(0);
        return lines;
      }
      from = nl + 1;
      this.skipping = false;
    }
    for (let i = buf.indexOf(0x0a, from); i !== -1; i = buf.indexOf(0x0a, from)) {
      lines.push(buf.subarray(from, i).toString("utf8"));
      from = i + 1;
    }
    if (buf.length - from > MAX_PARTIAL) {
      this.partial = Buffer.alloc(0);
      this.skipping = true;
    } else {
      this.partial = Buffer.from(buf.subarray(from));
    }
    return lines;
  }

  /** The bytes actually read, which can be fewer than asked for. */
  private readRange(from: number, to: number): Buffer {
    const fd = openSync(this.file, "r");
    try {
      const buf = Buffer.alloc(to - from);
      const n = readSync(fd, buf, 0, buf.length, from);
      return buf.subarray(0, n);
    } finally {
      closeSync(fd);
    }
  }
}

/** What each line of the file means: a step's event, or something Roboto did between steps. */
const inputs = (lines: string[]): WatchInput[] =>
  lines.flatMap((l): WatchInput[] => {
    try {
      const v = JSON.parse(l) as unknown;
      if (typeof v !== "object" || v === null || Array.isArray(v)) return [];
      if (typeof (v as { type?: unknown }).type !== "string") return [];
      const line = v as Line;
      return line.type === "activity" ? [{ src: "activity", a: line }] : [{ src: "event", e: line as StepEvent }];
    } catch {
      return [];
    }
  });

export interface WatchOptions {
  dir: string;
  now: () => Date;
  signal: AbortSignal;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  write: (s: string) => void;
  paint: Paint;
  /** Show one frame and leave. */
  once?: boolean;
  /** Redraw the screen with animation. False prints one line per event. */
  animate: boolean;
  width: () => number;
  /** The terminal's height; a short one gets the compact spider. */
  rows?: () => number;
  pidAlive?: PidAlive;
  /** What the last line of the screen says Ctrl-C does. */
  footer?: () => string;
}

const FRAME_MS = 125;
export const ENTER = "\u001b[?1049h\u001b[?25l";
export const LEAVE = "\u001b[?25h\u001b[?1049l";

export async function watchCommand(o: WatchOptions): Promise<void> {
  const dir = resolve(o.dir);
  const cfg = loadConfig(dir);
  const store = new FileStore(dir);
  const log = new Tail(join(dir, STATE_DIR, "events.jsonl"));
  const project = basename(dir);

  // What has happened lately, so watching a run that is already going is not a blank screen.
  let state: WatchState = emptyState();
  for (const i of inputs(log.tail(300_000)).slice(-120)) state = reduce(state, i);

  // The task's title and description, read from the backlog once each time the task changes.
  let info: { task?: string; value?: { title: string; description: string } } = {};
  const taskInfo = () => {
    if (info.task !== state.task) {
      let value: { title: string; description: string } | undefined;
      try {
        const t = state.task ? parseBacklog(readFileSync(join(dir, cfg.backlog), "utf8")).find((x) => x.key === state.task) : undefined;
        if (t) value = { title: t.title, description: t.body };
      } catch {
        /* no backlog file: show no description */
      }
      info = { task: state.task, value };
    }
    return info.value;
  };

  const view = (tick: number) => ({
    tick,
    now: o.now(),
    width: o.width(),
    rows: o.rows?.() || undefined,
    instance: instanceView(dir, o.now(), o.pidAlive ?? realPidAlive),
    project,
    spentTodayUsd: store.spentOn(dayKey(o.now())),
    dailyUsd: cfg.budget.daily_usd,
    paint: o.paint,
    art: o.animate,
    footer: o.footer?.(),
    taskInfo: taskInfo(),
  });
  const frame = (tick: number) => renderFrame(state, view(tick));
  /** Takes in what is new, and returns the lines it added to the recent list. */
  const advance = (): string[] => {
    const before = state.count;
    for (const i of inputs(log.poll())) state = reduce(state, i);
    return state.count > before ? state.recent.slice(-(state.count - before)) : [];
  };

  if (o.once) {
    o.write(frame(0).join("\n") + "\n");
    return;
  }

  if (!o.animate) {
    // A pipe or a log: say what changes, one line each.
    const v = view(0);
    o.write(`${v.instance.running ? (v.instance.paused ? "paused" : "running") : "not running"}: ${project}. ${state.doing}\n`);
    while (!o.signal.aborted) {
      await o.sleep(FRAME_MS * 2, o.signal);
      for (const line of advance()) o.write(`${o.now().toISOString().slice(11, 19)} ${line}\n`);
    }
    return;
  }

  o.write(ENTER);
  let tick = 0;
  try {
    while (!o.signal.aborted) {
      if (tick % 2 === 0) advance();
      // no newline after the last line: at the bottom row it would scroll the screen and leave the top line behind
      o.write("\u001b[H" + frame(tick).map((l) => l + "\u001b[K").join("\n") + "\u001b[J");
      tick++;
      await o.sleep(FRAME_MS, o.signal);
    }
  } finally {
    o.write(LEAVE);
  }
}
