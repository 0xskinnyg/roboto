import { INDENTED, parseBacklog, setStatus, type Task } from "./backlog.js";
import { clip } from "./step.js";

export const MAX_PLAN_TASKS = 8;
export const KEY = /^[A-Za-z][\w.-]{0,15}$/;
export const MAX_TITLE = 120;
export const MAX_BODY = 1500;
const MAX_GOAL = 400;

/** A task waiting for a person ([!]) that the planner settles: it is closed, with the reason, and whatever replaces it is planned as new tasks. */
export interface Drop {
  key: string;
  why: string;
}

export type Plan =
  | { ok: true; done: false; goal: string; tasks: Task[]; drops: Drop[] }
  | { ok: true; done: true; why: string; drops: Drop[] }
  | { ok: false; error: string };

const DROP_LINE = /^[ \t]*DROP:[ \t]*((\*\*|__|`)?[A-Za-z][\w.-]{0,15}:?\2)(?![\w.*_`-])[ \t]*(?:[-\u2013\u2014:][ \t]*)?(.*)$/gim;

const LABEL_MARKUP = /^(?:#{1,6}[ \t]+|[-*][ \t]+)?(?:(\*\*|__|`)(GOAL|DONE|DROP)(?::\1|\1:)|(GOAL|DONE|DROP):)/gim;

/** Removes a leading `#` heading marker (1 to 6) or `-`/`*` list marker, and `**`, `__` or backticks that wrap only the label, before a GOAL, DONE or DROP label at the very start of a line (an indented line is a description, so it is left alone; a task line `- [ ] KEY` never matches): `## **GOAL:** x` becomes `GOAL: x`. Nothing else changes. Pure. */
export function stripLabelMarkup(text: string): string {
  return text.replace(LABEL_MARKUP, (_m, _wrap: string | undefined, wrapped: string | undefined, plain: string | undefined) => `${wrapped ?? plain}:`);
}

/** The task limit to use: `n` when it is a whole number of at least 1, else `MAX_PLAN_TASKS`. */
const planLimit = (n: number | undefined): number => (n !== undefined && Number.isInteger(n) && n >= 1 ? n : MAX_PLAN_TASKS);

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** A task key as the planner may have written it: one trailing `:` and a matching `**`, `__` or backtick wrapper (with a `:` inside it) are removed. `IMP-9:`, `**IMP-9**` and `**IMP-9:**` give `IMP-9`. Anything else is returned as is, so an invalid key stays invalid. Pure. */
function cleanKey(word: string): string {
  let k = word.trim().replace(/:$/, "");
  const w = /^(\*\*|__|`)(.+)\1$/.exec(k);
  if (w) k = w[2]!.replace(/:$/, "");
  return k;
}

/**
 * Reads the planner's answer (agents/planner.md) and checks it. A plan that breaks a rule is refused whole:
 * the backlog drives an agent that can change and push code, so it is never repaired by guessing.
 * The one exception is a plan with more than `maxTasks` tasks: the first `maxTasks` are kept and the rest are cut.
 * `existing` are the tasks already in the backlog: new keys may not collide with them, and `after` may name them.
 */
export function parsePlan(answer: string, existing: readonly Task[], maxTasks = MAX_PLAN_TASKS): Plan {
  const text = stripLabelMarkup(answer.replace(/^\s*```[a-z]*\s*$/gim, ""));
  // DROP lines settle tasks that wait for a person. Only a [!] task can be dropped: never one that is open, being built or done.
  // Only the header counts: the text before the first GOAL line, or before the first task line when there is no GOAL.
  // A DROP-looking line inside a task description is just text.
  const goalAt = /^GOAL:/im.exec(text);
  const cut = goalAt ? goalAt.index : /^- \[[ xX!]\] /m.exec(text)?.index;
  const header = cut === undefined ? text : text.slice(0, cut);
  const drops: Drop[] = [];
  for (const m of header.matchAll(DROP_LINE)) {
    const key = cleanKey(m[1]!);
    if (!KEY.test(key)) continue; // still not a usable key: the line stays unmatched
    const t = existing.find((x) => x.key === key);
    const why = oneLine(m[3] ?? "");
    if (!t || t.status !== "human") return { ok: false, error: `DROP ${key}: that is not a task waiting for a person ([!])` };
    if (!why) return { ok: false, error: `DROP ${key} has no reason` };
    if (!drops.some((d) => d.key === key)) drops.push({ key, why });
  }
  const done = /^DONE:\s*([\s\S]*?)\s*(?![\s\S])/im.exec(text);
  if (done && (!goalAt || done.index < goalAt.index)) return { ok: true, done: true, why: oneLine(done[1]!.replace(DROP_LINE, "")) || "nothing left to do", drops };
  if (!goalAt) return drops.length ? { ok: true, done: true, why: `settled ${drops.map((d) => d.key).join(", ")}`, drops } : { ok: false, error: "the planner's answer has no GOAL line" };

  const after = text.slice(goalAt.index);
  const firstTask = /^- \[[ xX!]\] /m.exec(after);
  const goal = oneLine(after.slice(0, firstTask ? firstTask.index : undefined).replace(/^GOAL:\s*/i, ""));
  if (!goal) return { ok: false, error: "the GOAL line is empty" };
  if (!firstTask) return drops.length ? { ok: true, done: true, why: `settled ${drops.map((d) => d.key).join(", ")}`, drops } : { ok: false, error: "the plan has a goal but no tasks" };

  const all = parseBacklog(after.slice(firstTask.index));
  if (all.length === 0) return { ok: false, error: "the plan has no tasks in the backlog format" };
  // Too many tasks: keep the first ones. A task only waits for earlier tasks, so those stay valid without the rest.
  const tasks = all.slice(0, planLimit(maxTasks)).map((t) => ({ ...t, key: cleanKey(t.key), deps: t.deps.map(cleanKey) }));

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
  return { ok: true, done: false, goal: clip(goal, MAX_GOAL), tasks, drops };
}

/** The backlog with each dropped task closed, and why written under it. A task that depended on it is free to run. */
export function applyDrops(backlog: string, drops: readonly Drop[]): string {
  return drops.reduce((text, d) => setStatus(text, d.key, "done", `settled by the audit without a person: ${d.why}`), backlog);
}

const GOAL_LINE = /^>\s*Goal:\s*(.+)$/im;

/** The goal written at the top of a backlog, if there is one. A person's goal is never replaced by the planner's. */
export const goalOf = (backlog: string): string | null => GOAL_LINE.exec(backlog)?.[1]?.trim() ?? null;

const taskLine = (t: Task, eol: string) =>
  [`- [${t.status === "human" ? "!" : " "}] ${t.key} ${oneLine(t.title)}${t.deps.length ? ` (after: ${t.deps.join(", ")})` : ""}`, ...(t.body ? t.body.split(/\r?\n/).map((l) => `  ${l.trim()}`) : [])].join(eol);

/** The backlog with the plan added at the bottom; a backlog with no goal gets the plan's. A backlog that uses CRLF keeps it: every line added ends with CRLF. Pure text in, text out. */
export function renderPlan(backlog: string, plan: Extract<Plan, { done: false; ok: true }>): string {
  const eol = backlog.includes("\r\n") ? "\r\n" : "\n";
  const items = plan.tasks.map((t) => taskLine(t, eol)).join(eol);
  if (!backlog.trim()) return `# Backlog\n\n> Goal: ${plan.goal}\n> (Roboto plans toward this. Edit it to steer.)\n\n## Next\n${items}\n`;
  let text = backlog.replace(/(?:\r?\n)*$/, eol);
  if (!goalOf(text)) {
    const h = /^# .*\r?\n/.exec(text);
    const goal = `${eol}> Goal: ${plan.goal}${eol}> (Roboto plans toward this. Edit it to steer.)${eol}`;
    text = h ? text.slice(0, h[0].length) + goal + text.slice(h[0].length) : `> Goal: ${plan.goal}${eol}${eol}` + text;
  }
  return `${text}${/^## /m.test(text) ? "" : `${eol}## Next${eol}`}${items}${eol}`;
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
  /** Keep improving: audit the project for bugs and gaps instead of stopping when the goal is met. */
  improve?: boolean;
  /** What went wrong lately (stops, failed runs), newest first, for the audit to look into. */
  signals?: readonly string[];
  /** The dispatcher found tasks it cannot take on and asked a person; this is what it asked. The planner settles them if it can. */
  triage?: string;
  /** Why the last planner answer was refused (a `bad_plan` stop), so the planner does not repeat it. */
  previousError?: string;
}

const TASK_LINE = /^- \[( |x|X|!)\] (\S+) (.*?)(?:\s*\(after:\s*([^)]*)\))?\s*$/;

/**
 * The backlog made to fit `max` characters for the planner. Text that already fits is returned unchanged.
 * Otherwise the header and goal stay, every open and `[!]` task stays in full with its body, and each done
 * task shrinks to `- [x] KEY Title`. If that is still too long, the oldest done lines go first, and a line
 * says how many. Open and `[!]` tasks are never dropped. Pure.
 */
export function compactBacklog(text: string, max: number): string {
  if (text.length <= max) return text;
  const out: { line: string; done: boolean }[] = [];
  let inDone = false;
  for (const line of text.split(/\r?\n/)) {
    const m = TASK_LINE.exec(line);
    if (m) {
      inDone = m[1] !== " " && m[1] !== "!";
      out.push(inDone ? { line: `- [x] ${m[2]} ${m[3]!.trim()}`, done: true } : { line, done: false });
    } else if (inDone && INDENTED.test(line)) {
      continue; // a done task's body
    } else {
      if (/^\S/.test(line)) inDone = false;
      out.push({ line, done: false });
    }
  }
  const render = (dropped: number): string => {
    const doneIdx = out.flatMap((o, i) => (o.done ? [i] : []));
    const gone = new Set(doneIdx.slice(0, dropped));
    const lines = out.flatMap((o, i) => (gone.has(i) ? [] : [o.line]));
    if (dropped > 0) {
      // Position by index, not by text: equal lines (blank, identical done lines) must not confuse it.
      const at = doneIdx[0]!; // only done lines are dropped, so nothing before the first one moves
      lines.splice(at, 0, `(${dropped} older done task${dropped === 1 ? "" : "s"} not shown)`);
    }
    return lines.join("\n");
  };
  const total = out.filter((o) => o.done).length;
  let dropped = 0;
  let result = render(0);
  while (result.length > max && dropped < total) result = render(++dropped);
  return result;
}

/** The next free `IMP-n` task id: improvement tasks are numbered on from the highest one the backlog has. */
export function nextImproveKey(backlog: string): string {
  let max = 0;
  // Only task lines at column 0 count; an IMP-n mentioned in prose must not move the sequence.
  for (const line of backlog.split(/\r?\n/)) {
    const m = /^- \[[ xX!]\] IMP-(\d+)\b/.exec(line);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `IMP-${max + 1}`;
}

const IMPROVE = (c: PlanContext) =>
  [
    "",
    "KEEP IMPROVING. There is no open task, and that is not a reason to stop: Roboto keeps making this project better.",
    "Audit it like a maintainer and plan what would improve it. Look for, most important first:",
    "- bugs: wrong behavior you can see in the code, unhandled errors, edge cases, lost data;",
    "- behavior or guards that have no test;",
    "- checks that are missing, slow or flaky;",
    "- TODO and FIXME markers;",
    "- places where the README or docs and the code disagree;",
    "- messages that confuse the user;",
    "- security and dependency risks;",
    "- the problems listed under \"Recent problems\" below.",
    "Each task names the file or symptom it comes from (the evidence) and how to tell it is fixed. Prefer real defects over features and polish.",
    "Never repeat or reopen a task already in the backlog, done or not, and do not plan what a [!] task is waiting for.",
    `Number the new tasks ${nextImproveKey(c.backlog)}, then the next numbers on.`,
    "Answer DONE only when a real audit of the code found nothing worth a reviewable change.",
    c.signals?.length ? `\nRecent problems:\n${c.signals.slice(0, 12).map((x) => `- ${clip(x, 200)}`).join("\n")}` : "",
  ].join("\n");

/** Tasks marked [!] wait for a person, who is not always there. The planner settles what it can, so the loop never sits idle behind them. */
const TRIAGE = (c: PlanContext) =>
  [
    "",
    "TRIAGE. Tasks marked [!] wait for a person, and a person is not always there. Settle them yourself where you can, so work never stops behind them.",
    "For each [!] task read the notes under it (\"Roboto: ...\") and the code, then choose:",
    "- Its spec was wrong, conflicted with the code, or was too big for one reviewable change: DROP it and add smaller, correct tasks that replace it (say in the new task what was wrong).",
    "- All that is left is a manual check in a browser, a deploy, an account, a setting or a secret that only the owner can do: DROP it, and add one task (if docs/OWNER_CHECKS.md does not already cover it) that writes every such step, with exact commands and what each closes, into docs/OWNER_CHECKS.md. Anything that CAN be checked by a test or a script is a task to build, not a manual check.",
    "- It needs a real decision only the owner can make (money, accounts, taste, security): leave it, and make sure its note says what the decision is.",
    "Write each DROP on its own line, before GOAL or DONE: `DROP: KEY - the reason in one line`. Only a [!] task can be dropped.",
    "A task that waits (after:) for a [!] task is stuck too: settle the [!] task, or plan around it.",
    c.triage ? `\nThe dispatcher found nothing it could start, and asked: ${clip(c.triage, 900)}` : "",
  ].join("\n");

export function planPrompt(c: PlanContext): string {
  const max = planLimit(c.maxTasks);
  const goal = goalOf(c.backlog);
  return [
    "Plan the next tasks for this repository. No task is ready to start.",
    `Plan at most ${max} tasks.`,
    `A task id must match ${KEY.source} (a letter, then up to 15 letters, digits, _, . or -). A title is 1 to ${MAX_TITLE} characters. A description is at most ${MAX_BODY} characters. Plan only open [ ] or [!] tasks, never [x]. A plan that breaks any of these is refused whole.`,
    c.previousError ? `Your last answer was refused: ${clip(c.previousError, 500)}. Fix that.` : "",
    c.improve ? IMPROVE(c) : "",
    c.improve && /^- \[!\] /m.test(c.backlog) ? TRIAGE(c) : "",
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
    c.backlog.trim() ? `\nThe backlog so far (no task in it is ready to start: they are done, need a person, or wait for one):\n\`\`\`\n${compactBacklog(c.backlog, 6_000)}\n\`\`\`` : "\nThere is no backlog yet.",
  ].join("\n");
}
