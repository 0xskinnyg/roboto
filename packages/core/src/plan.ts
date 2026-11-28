import { parseBacklog, type Task } from "./backlog.js";
import { clip } from "./step.js";

export const MAX_PLAN_TASKS = 8;
const KEY = /^[A-Za-z][\w.-]{0,15}$/;
const MAX_TITLE = 120;
const MAX_BODY = 1500;
const MAX_GOAL = 400;

export type Plan =
  | { ok: true; done: false; goal: string; tasks: Task[] }
  | { ok: true; done: true; why: string }
  | { ok: false; error: string };

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * Reads the planner's answer (agents/planner.md) and checks it. A plan that breaks a rule is refused whole:
 * the backlog drives an agent that can change and push code, so it is never repaired by guessing.
 * `existing` are the tasks already in the backlog: new keys may not collide with them, and `after` may name them.
 */
export function parsePlan(answer: string, existing: readonly Task[], maxTasks = MAX_PLAN_TASKS): Plan {
  const text = answer.replace(/^\s*```[a-z]*\s*$/gim, "");
  const done = /^\s*DONE:\s*([\s\S]*?)\s*$/im.exec(text);
  const goalAt = /^\s*GOAL:/im.exec(text);
  if (done && (!goalAt || done.index < goalAt.index)) return { ok: true, done: true, why: oneLine(done[1]!) || "nothing left to do" };
  if (!goalAt) return { ok: false, error: "the planner's answer has no GOAL line" };

  const after = text.slice(goalAt.index);
  const firstTask = /^- \[[ xX!]\] /m.exec(after);
  const goal = oneLine(after.slice(0, firstTask ? firstTask.index : undefined).replace(/^\s*GOAL:\s*/i, ""));
  if (!goal) return { ok: false, error: "the GOAL line is empty" };
  if (!firstTask) return { ok: false, error: "the plan has a goal but no tasks" };

  const tasks = parseBacklog(after.slice(firstTask.index));
  if (tasks.length === 0) return { ok: false, error: "the plan has no tasks in the backlog format" };
  if (tasks.length > maxTasks) return { ok: false, error: `the plan has ${tasks.length} tasks; the limit is ${maxTasks}` };

  const taken = new Set(existing.map((t) => t.key));
  const earlier = new Set(existing.map((t) => t.key));
  for (const t of tasks) {
    if (t.status === "done") return { ok: false, error: `${t.key} is marked done; a new plan only has open or [!] tasks` };
    if (!KEY.test(t.key)) return { ok: false, error: `"${t.key}" is not a usable task id` };
    if (taken.has(t.key)) return { ok: false, error: `task id ${t.key} is already used` };
    if (t.title.length === 0 || t.title.length > MAX_TITLE) return { ok: false, error: `${t.key}: the title must be 1 to ${MAX_TITLE} characters` };
    if (t.body.length > MAX_BODY) return { ok: false, error: `${t.key}: the description is longer than ${MAX_BODY} characters` };
    for (const d of t.deps) if (!earlier.has(d)) return { ok: false, error: `${t.key} waits for ${d}, which is not an earlier task` };
    taken.add(t.key);
    earlier.add(t.key);
  }
  return { ok: true, done: false, goal: clip(goal, MAX_GOAL), tasks };
}

const GOAL_LINE = /^>\s*Goal:\s*(.+)$/im;

/** The goal written at the top of a backlog, if there is one. A person's goal is never replaced by the planner's. */
export const goalOf = (backlog: string): string | null => GOAL_LINE.exec(backlog)?.[1]?.trim() ?? null;

const taskLine = (t: Task) =>
  [`- [${t.status === "human" ? "!" : " "}] ${t.key} ${oneLine(t.title)}${t.deps.length ? ` (after: ${t.deps.join(", ")})` : ""}`, ...(t.body ? t.body.split("\n").map((l) => `  ${l.trim()}`) : [])].join("\n");

/** The backlog with the plan added at the bottom; a backlog with no goal gets the plan's. Pure text in, text out. */
export function renderPlan(backlog: string, plan: Extract<Plan, { done: false; ok: true }>): string {
  const items = plan.tasks.map(taskLine).join("\n");
  if (!backlog.trim()) return `# Backlog\n\n> Goal: ${plan.goal}\n> (Roboto plans toward this. Edit it to steer.)\n\n## Next\n${items}\n`;
  let text = backlog.replace(/\n*$/, "\n");
  if (!goalOf(text)) {
    const h = /^# .*\n/.exec(text);
    const goal = `\n> Goal: ${plan.goal}\n> (Roboto plans toward this. Edit it to steer.)\n`;
    text = h ? text.slice(0, h[0].length) + goal + text.slice(h[0].length) : `> Goal: ${plan.goal}\n\n` + text;
  }
  return `${text}${/^## /m.test(text) ? "" : "\n## Next\n"}${items}\n`;
}

export interface PlanContext {
  /** What a person asked for, if anything: the goal then comes from this. */
  request?: string;
  readme: string;
  /** Tracked files, as paths. */
  tree: readonly string[];
  /** Recent commit subjects, newest first. */
  commits: readonly string[];
  checks: readonly string[];
  backlog: string;
  maxTasks?: number;
}

export function planPrompt(c: PlanContext): string {
  const max = c.maxTasks ?? MAX_PLAN_TASKS;
  const goal = goalOf(c.backlog);
  return [
    "Plan the next tasks for this repository. There is no open task.",
    `Plan at most ${max} tasks.`,
    c.request ? `\nThe person asked for: ${clip(c.request, 1_000)}\nThe goal comes from this request.` : "",
    goal ? `\nThe backlog already states the goal. Keep it: ${goal}` : "",
    c.checks.length ? `\nThe project's checks are: ${c.checks.join(" && ")}` : "\nThe project defines no checks. Plan the first task so that it can be built and tested, and says how.",
    "",
    "Recent commits, newest first:",
    c.commits.length ? c.commits.slice(0, 15).map((s) => `- ${clip(s, 100)}`).join("\n") : "(none)",
    "",
    `Tracked files (${c.tree.length}${c.tree.length > 200 ? ", first 200" : ""}):`,
    c.tree.slice(0, 200).join("\n") || "(none)",
    "",
    "README:",
    "```",
    clip(c.readme || "(no README)", 8_000),
    "```",
    c.backlog.trim() ? `\nThe backlog so far (all tasks are done or need a person):\n\`\`\`\n${clip(c.backlog, 6_000)}\n\`\`\`` : "\nThere is no backlog yet.",
  ].join("\n");
}
