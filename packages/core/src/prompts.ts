import { clip } from "./step.js";
import type { Task } from "./backlog.js";
import { compactBacklog } from "./plan.js";

export type Dispatch = { kind: "task"; key: string; /** What the chosen piece leaves undone; absent when it finishes the whole task. */ left?: string } | { kind: "none"; why: string } | { kind: "human"; question: string };

/** Reads the dispatcher's answer (see agents/dispatcher.md): a TASK line first. */
export function parseDispatch(text: string): Dispatch | null {
  const m = /^\s*TASK:\s*(\S+)(.*)$/im.exec(text);
  if (!m) return null;
  const key = m[1]!.replace(/^[`*_]+|[`*_.,:;]+$/g, "");
  const rest = text.slice(m.index + m[0].length).trim();
  if (key.toLowerCase() === "none") return { kind: "none", why: rest || m[2]!.trim() };
  if (key.toLowerCase() === "human") return { kind: "human", question: rest || m[2]!.trim() };
  const l = /^\s*LEFT:\s*(.+)$/im.exec(text)?.[1]?.replace(/[`*_]/g, "").trim();
  const left = l && !/^(none|nothing|n\/a|nil|no|-)\b/i.test(l) ? l.slice(0, 300) : undefined;
  return left ? { kind: "task", key, left } : { kind: "task", key };
}

export interface Verdict {
  verdict: "approve" | "changes" | "block";
  feedback: string;
  reasons: string;
}

/** Reads the observer's answer (see agents/observer.md): VERDICT, REASONS, FEEDBACK. */
export function parseVerdict(text: string): Verdict | null {
  const m = /^\s*VERDICT:\s*\**\s*(approve|changes|block)\b/im.exec(text);
  if (!m) return null;
  const section = (name: string, next: string) => {
    const r = new RegExp(`^\\s*${name}:\\s*([\\s\\S]*?)(?=^\\s*${next}:|$(?![\\s\\S]))`, "im").exec(text);
    return r ? r[1]!.trim() : "";
  };
  return { verdict: m[1]!.toLowerCase() as Verdict["verdict"], reasons: section("REASONS", "FEEDBACK"), feedback: section("FEEDBACK", "VERDICT") };
}

export function slug(s: string, max = 40): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max).replace(/-+$/g, "");
}

export function dispatchPrompt(backlog: string, candidates: readonly Task[], checks: readonly string[]): string {
  return [
    "Choose the next task for this repository.",
    "",
    `Tasks ready to start (their dependencies are done), in priority order: ${candidates.map((t) => t.key).join(", ")}.`,
    "Choose only one of these. Answer with the TASK line first, as your instructions say.",
    "If you cut the task and the change you plan does NOT finish all of it, add a line `LEFT: <what is still undone>` so the task stays open;",
    "if the change finishes the whole task, add `LEFT: none`. A task is only done when every part of its description exists.",
    checks.length ? `\nThe project's checks are: ${checks.join(" && ")}` : "",
    ...candidates.flatMap((t) => ["", `### ${t.key}: ${t.title}`, ...(t.body ? [clip(t.body, 1_500)] : [])]),
    "",
    "The backlog (backlog.md):",
    "```",
    compactBacklog(backlog, 12_000),
    "```",
  ].join("\n");
}

export function executePrompt(task: Task, plan: string, checks: readonly string[], feedback?: string): string {
  return [
    feedback ? "The reviewer asked for changes. Fix exactly what is listed, run the checks again, and commit." : "Implement this task.",
    "",
    `Task ${task.key}: ${task.title}`,
    task.body ? `\n${task.body}` : "",
    "",
    "The dispatcher's plan:",
    clip(plan, 6_000),
    checks.length ? `\nChecks to run before you finish: ${checks.join(" && ")}` : "",
    feedback ? `\nFeedback to address:\n${clip(feedback, 8_000)}` : "",
  ].join("\n");
}

export function reviewPrompt(task: Task, plan: string, report: string, diff: string, checks: { ok: boolean; output: string } | null, base: string): string {
  return [
    `Review the change for task ${task.key}: ${task.title}`,
    task.body ? `\n${task.body}` : "",
    "",
    "The plan:",
    clip(plan, 4_000),
    "",
    "The executor's report:",
    clip(report, 4_000),
    "",
    checks
      ? `Roboto ran the project's checks after the change: ${checks.ok ? "PASSED" : "FAILED"}.\n${checks.ok ? "" : clip(checks.output, 4_000)}`
      : "The project defines no checks.",
    "",
    `The change against ${base} (git diff ${base}...HEAD):`,
    "```diff",
    clip(diff, 30_000),
    "```",
  ].join("\n");
}
