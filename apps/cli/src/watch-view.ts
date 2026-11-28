import type { StepEvent } from "@roboto/core";
import type { Activity } from "./store.js";
import type { InstanceView } from "./instance.js";
import type { Paint } from "./status.js";
import { SCENE_COLS, SCENE_ROWS, spiderScene } from "./spider-art.js";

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
    o = JSON.parse(input) as Record<string, unknown>;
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

const push = (s: WatchState, line: string, file?: string): string[] => [...s.recent, line, ...(file ? [`  ↳ full text: ${file}`] : [])].slice(-KEEP);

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

const wide = (rows: readonly string[]) => {
  const w = Math.max(...rows.map((r) => r.length));
  return rows.map((r) => r.padEnd(w));
};

/** The body: eyes, and which way the legs step. Four rows. */
const body = (eyes: string, legs: 0 | 1) =>
  wide(
    legs
      ? [" /\\ /\\ ", "/ \\V/ \\", `( ${eyes} ) `, "/ \\^/ \\"]
      : [" /\\ /\\ ", "//\\V/\\\\", `( ${eyes} ) `, "\\\\/^\\//"],
  );

const beside = (a: readonly string[], b: readonly string[], gap = 3) => {
  const h = Math.max(a.length, b.length);
  const aw = Math.max(...a.map((l) => l.length));
  return Array.from({ length: h }, (_, i) => (a[i] ?? "").padEnd(aw) + " ".repeat(gap) + (b[i] ?? ""));
};

/** One row higher on the off beat: a little jump. */
const hop = (rows: readonly string[], up: boolean) => (up ? [...rows, ""] : ["", ...rows]);

const FRAME_ROWS = 6;
const pad = (rows: string[]) => [...rows, ...Array<string>(Math.max(0, FRAME_ROWS - rows.length)).fill("")];

/** What the spider is holding or looking at, and how it looks right now. `tick` runs about eight times a second; each pose lasts four ticks. */
function parts(mood: Mood, tick: number): { eyes: string; legs: 0 | 1; prop: string[]; jump?: boolean } {
  const t = Math.floor(tick / 4);
  const legs = (t % 2) as 0 | 1;
  const blink = t % 7 === 6;
  switch (mood) {
    case "dispatching": {
      const eyes = blink ? "-.-" : (["o.o", "O.o", "o.o", "o.O"] as const)[t % 4]!;
      const list = [0, 1, 2].map((i) => `| ${i === t % 3 ? "▶" : " "} ===== |`);
      return { eyes, legs, prop: [".---------.", ...list, "'---------'"] };
    }
    case "building": {
      const key = ["[_#_#_#_]", "[#_#_#_#]"][t % 2]!;
      const spark = ["{ }", " { }", "{  }", " {} "][t % 4]!;
      return { eyes: "o_o", legs, prop: [spark, "", key, "‾‾‾‾‾‾‾‾‾"] };
    }
    case "reviewing": {
      const eyes = blink ? "-.-" : (["o.o", "o.O", "O.O", "O.o"] as const)[t % 4]!;
      const glass = ["  ,--.", " (    )", "  '--'\\", "      \\"];
      return { eyes, legs, prop: t % 2 ? glass : glass.map((l) => " " + l) };
    }
    case "planning": {
      const dot = [" ", ".", "o", "O"][t % 4]!;
      return { eyes: "o.o", legs, prop: [` ${dot}`, " .-~~~~~-.", "(  . . .  )", " '-~~~~~-'"] };
    }
    case "checking": {
      const n = (t % 8) + 1;
      return { eyes: "o_o", legs, prop: ["checks", `[${"#".repeat(n)}${"-".repeat(8 - n)}]`] };
    }
    case "resting": {
      const z = [" z", "  z Z", "   z Z z", "    Z z"][t % 4]!;
      return { eyes: "-.-", legs: 0, prop: [z, "", "resting"] };
    }
    case "celebrating": {
      const spark = t % 2 ? ["  *   .  *", "   .  *"] : ["  .  *   .", "    *  ."];
      return { eyes: "^.^", legs, prop: [spark[0]!, spark[1]!, "merged!"], jump: t % 2 === 1 };
    }
    case "stopped":
      return { eyes: t % 2 ? "x.x" : "x_x", legs: 0, prop: ["!", "stopped"] };
    case "away":
      return { eyes: "-.-", legs: 0, prop: [["z", " z", "  z", " z"][t % 4]! + "  Z", "", "not running"] };
  }
}

/** The compact picture: a small spider and its prop, six rows, for terminals too short for the scene. */
export function spiderFrame(mood: Mood, tick: number): string[] {
  const p = parts(mood, tick);
  const b = body(p.eyes, p.legs);
  return pad(beside(p.jump === undefined ? b : hop(b, p.jump), p.prop));
}

/** The full picture: the spider among its webs (see spider-art.ts) with its prop beside it. */
export function spiderPicture(mood: Mood, tick: number): string[] {
  const p = parts(mood, tick);
  const scene = spiderScene(mood, tick);
  const w = SCENE_COLS;
  const prop = [...Array<string>(Math.max(0, 2)).fill(""), ...p.prop];
  return Array.from({ length: SCENE_ROWS }, (_, i) => (scene[i] ?? "").padEnd(w) + "  " + (prop[i] ?? "")).map((l) => l.replace(/\s+$/, ""));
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
  const lines: string[] = [];
  lines.push(`${badge}  ${c.bold(v.project)}${inst.running ? c.dim(`  pid ${inst.pid}`) : ""}   ${c.dim(`today $${v.spentTodayUsd.toFixed(2)} of $${v.dailyUsd.toFixed(2)}`)}`);
  lines.push("");
  const art = v.rows !== undefined && v.rows < 34 ? spiderFrame(mood, v.tick) : spiderPicture(mood, v.tick);
  const tint = mood === "stopped" || mood === "away" ? c.red : mood === "celebrating" ? c.green : mood === "resting" ? c.dim : (x: string) => x;
  if (v.art) for (const row of art) lines.push("   " + tint(row));
  lines.push("");

  const who = s.role && mood !== "resting" && mood !== "away" ? `${s.role}${s.model ? ` · ${s.model}` : ""}` : "";
  const elapsed = s.stepStartedAt && (mood === "building" || mood === "dispatching" || mood === "reviewing" || mood === "planning") ? `  ${mmss(v.now.getTime() - Date.parse(s.stepStartedAt))}` : "";
  const rest = mood === "resting" && s.restUntil ? `  wakes in ${mmss(Date.parse(s.restUntil) - v.now.getTime())}` : "";
  lines.push(`  ${s.task ? c.bold(`task ${s.task}`) + "  " : ""}${who ? c.dim(who) : ""}${c.dim(elapsed + rest)}`);
  const spin = mood === "resting" || mood === "away" || mood === "stopped" || mood === "celebrating" ? "•" : SPIN[v.tick % SPIN.length]!;
  lines.push(`  ${spin} ${c.bold(!inst.running ? (s.mood === "away" ? "waiting for Roboto to start (`roboto run`)" : s.doing) : s.mood === "away" ? "getting started" : moment && s.mood === "resting" ? s.doing : s.doing)}`);
  lines.push("");
  for (const r of s.recent.slice(-KEEP)) lines.push(c.dim(`  ${r}`));
  lines.push("");
  lines.push(c.dim(`  ${v.footer ?? "Ctrl-C leaves; Roboto keeps running."}`));
  const width = Math.max(30, v.width || 80); // a terminal that reports no size is still given a screen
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
