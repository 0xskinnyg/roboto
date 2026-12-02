import type { StepEvent } from "@roboto/core";
import type { Activity } from "./store.js";
import type { InstanceView } from "./instance.js";
import type { Paint } from "./status.js";
import { spiderScene } from "./spider-art.js";

export type Mood = "dispatching" | "building" | "reviewing" | "planning" | "checking" | "resting" | "celebrating" | "stopped" | "away";

export interface WatchState {
  mood: Mood;
  role?: string;
  model?: string;
  task?: string;
  /** What it is doing right now, in words. */
  doing: string;
  stepStartedAt?: string;
  restUntil?: string;
  /** The last few things that happened, oldest first. */
  recent: string[];
  steps: number;
  stepCostUsd: number;
  /** A merge or a stop is shown for a few seconds, even when Roboto goes straight to resting. */
  moment?: { mood: "celebrating" | "stopped"; at: string };
  /** How many lines have ever been added to `recent`. */
  count: number;
}

export const emptyState = (): WatchState => ({ mood: "away", doing: "waiting for Roboto to start", recent: [], steps: 0, stepCostUsd: 0, count: 0 });

export type WatchInput = { src: "event"; e: StepEvent } | { src: "activity"; a: Activity };

const KEEP = 7;
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const firstLine = (s: string) => s.split("\n").find((l) => l.trim())?.trim() ?? "";

const VERB: Record<string, [Mood, string]> = {
  dispatcher: ["dispatching", "choosing the next task"],
  executor: ["building", "building the change"],
  observer: ["reviewing", "reviewing the change"],
  planner: ["planning", "planning the backlog"],
};

/** The words for what a tool call does. Tool inputs arrive as JSON text, cut if long. */
export function describeTool(tool: string, input: string): string {
  let o: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(input);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      o = parsed as Record<string, unknown>;
    }
  } catch {
    /* a cut input: fall back to the tool name */
  }
  const s = (k: string) => (typeof o[k] === "string" ? (o[k] as string) : "");
  const file = s("file_path") || s("path");
  switch (tool) {
    case "Read":
      return file ? `reading ${file}` : "reading a file";
    case "Write":
      return file ? `writing ${file}` : "writing a file";
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return file ? `editing ${file}` : "editing a file";
    case "Bash":
      return s("command") ? `running ${clip(firstLine(s("command")), 70)}` : "running a command";
    case "Grep":
      return s("pattern") ? `searching for "${clip(s("pattern"), 50)}"` : "searching the code";
    case "Glob":
      return s("pattern") ? `listing files ${clip(s("pattern"), 50)}` : "listing files";
    case "FileChange":
      return "changing files";
    default:
      return `using ${tool}`;
  }
}

const push = (s: WatchState, line: string, file?: string): string[] => {
  // the same line again (an idle Roboto looking every few seconds) is counted, not repeated
  const last = s.recent[s.recent.length - 1];
  const m = last === undefined ? null : /^(.*) \(×(\d+)\)$/.exec(last);
  if (!file && last !== undefined && (last === line || (m && m[1] === line))) return [...s.recent.slice(0, -1), `${line} (×${m ? Number(m[2]) + 1 : 2})`];
  return [...s.recent, line, ...(file ? [`  ↳ full text: ${file}`] : [])].slice(-KEEP);
};

/** One more thing happened: the new state. Pure, so a replay of the files gives the same picture as watching live. */
export function reduce(s: WatchState, input: WatchInput): WatchState {
  const n = step(s, input);
  return n.recent === s.recent ? n : { ...n, count: s.count + (n.recent[n.recent.length - 1]!.startsWith("  ↳ full text:") ? 2 : 1) };
}

function step(s: WatchState, input: WatchInput): WatchState {
  if (input.src === "event") {
    const e = input.e;
    switch (e.type) {
      case "step.started": {
        const [mood, doing] = VERB[e.role] ?? (["building", `running ${e.role}`] as [Mood, string]);
        return { ...s, mood, role: e.role, model: e.model, doing, stepStartedAt: e.at, restUntil: undefined, recent: push(s, `▶ ${e.role} (${e.model})`) };
      }
      case "assistant.text": {
        const line = clip(firstLine(e.text), 90);
        return line ? { ...s, doing: `thinking: ${line}`, recent: push(s, `“${line}”`, (e as { file?: string }).file) } : s;
      }
      case "tool.call": {
        const doing = describeTool(e.tool, e.input);
        return { ...s, doing, recent: push(s, `· ${doing}`) };
      }
      case "tool.result":
        return e.ok ? s : { ...s, recent: push(s, `  that failed: ${clip(firstLine(e.output), 70)}`) };
      case "step.finished":
        return { ...s, stepStartedAt: undefined, steps: s.steps + 1, stepCostUsd: s.stepCostUsd + e.result.costUsd, doing: `${s.role ?? "step"} finished (${e.result.outcome}, $${e.result.costUsd.toFixed(2)})`, recent: push(s, `■ ${s.role ?? "step"} ${e.result.outcome} $${e.result.costUsd.toFixed(2)}`) };
    }
  }
  const a = input.a;
  const text = a.text.replace(/^\s*…\s*/, "");
  if (a.kind === "wait") return { ...s, mood: "resting", doing: text, restUntil: a.until, recent: push(s, `z ${text}`, a.file) };
  if (a.kind === "result") {
    const mood: Mood = text.startsWith("✓") ? "celebrating" : text.startsWith("✗") ? "stopped" : "resting";
    return { ...s, mood, doing: text, restUntil: undefined, stepStartedAt: undefined, moment: mood === "celebrating" || mood === "stopped" ? { mood, at: a.at } : s.moment, recent: push(s, text, a.file) };
  }
  const task = /^task (\S+?):/.exec(text)?.[1];
  const checking = /running checks|setting up|installing/i.test(text);
  return { ...s, task: task ?? s.task, mood: checking ? "checking" : s.mood === "resting" || s.mood === "away" || s.mood === "celebrating" || s.mood === "stopped" ? "dispatching" : s.mood, doing: text, restUntil: undefined, recent: push(s, text, a.file) };
}

// ---------------------------------------------------------------- the spiders

/** Which prop goes with a mood. `tick` runs about eight times a second; each pose lasts four ticks. */
function propFor(mood: Mood, tick: number): string[] {
  const t = Math.floor(tick / 4);
  switch (mood) {
    case "dispatching": {
      const list = [0, 1, 2].map((i) => `| ${i === t % 3 ? "▶" : " "} ===== |`);
      return [".---------.", ...list, "'---------'"];
    }
    case "building": {
      const key = ["[_#_#_#_]", "[#_#_#_#]"][t % 2]!;
      const spark = ["{ }", " { }", "{  }", " {} "][t % 4]!;
      return [spark, "", key, "‾‾‾‾‾‾‾‾‾"];
    }
    case "reviewing": {
      const glass = ["  ,--.", " (    )", "  '--'\\", "      \\"];
      return t % 2 ? glass : glass.map((l) => " " + l);
    }
    case "planning": {
      const dot = [" ", ".", "o", "O"][t % 4]!;
      return [` ${dot}`, " .-~~~~~-.", "(  . . .  )", " '-~~~~~-'"];
    }
    case "checking": {
      const n = (t % 8) + 1;
      return ["checks", `[${"#".repeat(n)}${"-".repeat(8 - n)}]`];
    }
    case "resting": {
      const z = [" z", "  z Z", "   z Z z", "    Z z"][t % 4]!;
      return [z, "", "resting"];
    }
    case "celebrating": {
      const spark = t % 2 ? ["  *   .  *", "   .  *"] : ["  .  *   .", "    *  ."];
      return [spark[0]!, spark[1]!, "merged!"];
    }
    case "stopped":
      return ["!", "stopped"];
    case "away":
      return [["z", " z", "  z", " z"][t % 4]! + "  Z", "", "not running"];
  }
}

/** The whole picture, `cols` by `rows`: the mother spider, her young, her web and her habitat, with the prop in the corner. */
export function spiderPicture(mood: Mood, tick: number, cols: number, rows: number, paint: Paint, withProp = true): string[] {
  const tint = mood === "stopped" || mood === "away" ? paint.red : mood === "celebrating" ? paint.green : (x: string) => x;
  return spiderScene({
    mood,
    tick,
    cols,
    rows,
    ...(withProp ? { prop: propFor(mood, tick) } : {}),
    paint: (tag, text) => (tag === "web" || tag === "ground" ? paint.dim(text) : tag === "leaf" ? paint.green(text) : tag === "spider" ? tint(paint.bold(text)) : tag === "dew" ? paint.bold(text) : text),
  });
}

// ---------------------------------------------------------------- the frame

export interface FrameView {
  tick: number;
  now: Date;
  width: number;
  instance: InstanceView;
  project: string;
  spentTodayUsd: number;
  dailyUsd: number;
  paint: Paint;
  /** Plain output has no animation of its own, only the words. */
  art: boolean;
  /** The terminal's height. A short terminal gets the compact spider; unknown gets the full scene. */
  rows?: number;
  /** The last line: what Ctrl-C does here. */
  footer?: string;
  /** The current task's title and description, from the backlog. Absent when unknown. */
  taskInfo?: { title: string; description: string };
}

const mmss = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s >= 3600 ? `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

const MOMENT_MS = 6000;
const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** The whole screen as lines, no longer than `width`. */
export function renderFrame(s: WatchState, v: FrameView): string[] {
  const c = v.paint;
  const inst = v.instance;
  const badge = inst.paused ? c.red("● PAUSED") : inst.running ? c.green("● RUNNING") : c.red("○ not running");
  const moment = s.moment && v.now.getTime() - Date.parse(s.moment.at) < MOMENT_MS ? s.moment.mood : null;
  const mood: Mood = !inst.running ? "away" : inst.paused ? "resting" : moment && s.mood === "resting" ? moment : s.mood === "away" ? "dispatching" : s.mood;
  const width = Math.max(30, v.width || 80); // a terminal that reports no size is still given a screen
  const rule = c.dim("─".repeat(Math.max(10, Math.min(width - 2, 140))));
  const head: string[] = [
    `${badge}  ${c.bold(v.project)}${inst.running ? c.dim(`  pid ${inst.pid}`) : ""}   ${c.dim(`today $${v.spentTodayUsd.toFixed(2)} of ${Number.isFinite(v.dailyUsd) ? "$" + v.dailyUsd.toFixed(2) : "no limit"}`)}`,
  ];

  // the words under the picture, built first so the picture gets exactly the height that is left
  const tail: string[] = [rule];
  const who = s.role && mood !== "resting" && mood !== "away" ? `${s.role}${s.model ? ` · ${s.model}` : ""}` : "";
  const elapsed = s.stepStartedAt && (mood === "building" || mood === "dispatching" || mood === "reviewing" || mood === "planning") ? `  ${mmss(v.now.getTime() - Date.parse(s.stepStartedAt))}` : "";
  const rest = mood === "resting" && s.restUntil ? `  wakes in ${mmss(Date.parse(s.restUntil) - v.now.getTime())}` : "";
  tail.push(`  ${s.task ? c.bold(`task ${s.task}`) + "  " : ""}${who ? c.dim(who) : ""}${c.dim(elapsed + rest)}`);
  if (s.task && v.taskInfo) {
    if (v.taskInfo.title) tail.push(`  ${v.taskInfo.title}`);
    const room = width - 4;
    const desc = v.taskInfo.description.split("\n").map((l) => l.trim()).filter(Boolean).join(" ");
    // at most two lines, cut at word edges, the last one ending in … when there is more
    const words = desc.split(/\s+/).filter(Boolean);
    for (let n = 0; words.length && n < 2; n++) {
      let line = "";
      while (words.length && (line ? line.length + 1 + words[0]!.length : words[0]!.length) <= room) line += (line ? " " : "") + words.shift();
      if (!line) line = words.shift()!.slice(0, room);
      if (n === 1 && words.length) line = clip(line, room - 1).replace(/…?$/, "") + "…";
      tail.push(c.dim(`  ${line}`));
    }
  }
  const spin = mood === "resting" || mood === "away" || mood === "stopped" || mood === "celebrating" ? "•" : SPIN[v.tick % SPIN.length]!;
  tail.push(`  ${spin} ${c.bold(!inst.running ? (s.mood === "away" ? "waiting for Roboto to start (`roboto run`)" : s.doing) : s.mood === "away" ? "getting started" : s.doing)}`);
  tail.push("");
  for (const r of s.recent.slice(-KEEP)) tail.push(c.dim(`  ${r}`));
  tail.push("");
  tail.push(c.dim(`  ${v.footer ?? "Ctrl-C leaves; Roboto keeps running."}`));

  // never taller than the terminal: a frame that is too tall scrolls, and every redraw then leaves a copy of the top line behind
  const rows = v.rows ?? 46;
  const room = rows - 1 - head.length - tail.length;
  const lines: string[] = [...head];
  if (v.art && room >= 6) for (const row of spiderPicture(mood, v.tick, Math.min(width - 2, 140), Math.min(30, room), c)) lines.push(" " + row);
  else if (v.art && room < 6) lines.push(rule);
  lines.push(...tail);
  if (v.rows && lines.length > rows - 1) lines.splice(rows - 2, lines.length - (rows - 1)); // keep the footer, drop what is just above it
  return lines.map((l) => clipVisible(l, width));
}

/** Cuts a line to `width` visible characters, leaving color codes whole. */
export function clipVisible(line: string, width: number): string {
  let visible = 0;
  let out = "";
  for (let i = 0; i < line.length; ) {
    const m = /^\u001b\[[0-9;]*m/.exec(line.slice(i));
    if (m) {
      out += m[0];
      i += m[0].length;
      continue;
    }
    if (visible >= width - 1 && [...line.slice(i)].length > 1 && !/^\u001b/.test(line.slice(i))) {
      return out + "…" + (/\u001b\[/.test(line) ? "\u001b[0m" : "");
    }
    out += line[i];
    visible++;
    i++;
  }
  return out;
}
