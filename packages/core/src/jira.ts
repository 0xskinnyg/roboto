import type { JiraIssue, JiraState } from "@roboto/shared";
import { parseBacklog, type Task } from "./backlog.js";

/** Only tickets with this label are Roboto's. */
export const JIRA_LABEL = "roboto";
const MAX_BODY = 200;

/** A backlog marker: `[ ]` open, `[x]` done, `[!]` needs a human, or a task being worked on right now. */
export type Marker = "open" | "done" | "human" | "active";

export const isRobotoIssue = (i: JiraIssue): boolean => i.labels.some((l) => l.toLowerCase() === JIRA_LABEL);

const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();

/** `- [ ] KEY-1 Title`, with the description (cut short) as an indented body line. */
export function taskLine(issue: JiraIssue): string {
  const title = oneLine(issue.summary) || issue.key;
  const desc = oneLine(issue.description);
  const body = desc.length > MAX_BODY ? `${desc.slice(0, MAX_BODY - 1).trimEnd()}…` : desc;
  return `- [ ] ${issue.key} ${title}${body ? `\n  ${body}` : ""}`;
}

/** The labelled issues whose key is not in the backlog yet, once each, in the order given. */
export function issuesToTasks(issues: readonly JiraIssue[], existingBacklog: string): JiraIssue[] {
  const seen = new Set(parseBacklog(existingBacklog).map((t) => t.key));
  const out: JiraIssue[] = [];
  for (const i of issues) {
    if (!isRobotoIssue(i) || seen.has(i.key)) continue;
    seen.add(i.key);
    out.push(i);
  }
  return out;
}

export function stateForTask(marker: Marker): JiraState {
  return marker === "done" ? "done" : marker === "human" ? "blocked" : marker === "active" ? "in_progress" : "todo";
}

export type ProgressEvent = "started" | "reopened" | "blocked" | "merged";

const WHEN = (now: Date): string => now.toISOString();

export function progressComment(event: ProgressEvent, now: Date): string {
  const what: Record<ProgressEvent, string> = {
    started: "Roboto started work on this ticket.",
    reopened: "Roboto reopened this ticket.",
    blocked: "Roboto is blocked and needs a person to look at this.",
    merged: "Roboto merged the change for this ticket.",
  };
  return `${what[event]} (${WHEN(now)})`;
}

export function mergeComment(sha: string, now: Date): string {
  return `Roboto merged this into the base branch as commit ${sha}. (${WHEN(now)})`;
}

const EVENT_FOR: Record<JiraState, ProgressEvent> = { todo: "reopened", in_progress: "started", done: "merged", blocked: "blocked" };

export interface SyncPlan {
  /** Issues to add to the backlog (render each with `taskLine`). */
  add: JiraIssue[];
  /** Tickets to move. */
  transitions: { key: string; to: JiraState }[];
  /** Comments to post. */
  comments: { key: string; body: string }[];
}

export interface SyncOptions {
  now: Date;
  /** Keys of tasks being worked on right now. */
  active?: ReadonlySet<string>;
  /** Merge commit per task key. */
  merged?: Readonly<Record<string, string>>;
}

/** The backlog wins over Jira's status. What to do to bring backlog and Jira level. Runs nothing; once it is applied, planning again gives an empty plan. */
export function planSync(issues: readonly JiraIssue[], backlog: string, opts: SyncOptions): SyncPlan {
  const plan: SyncPlan = { add: issuesToTasks(issues, backlog), transitions: [], comments: [] };
  const tasks = new Map<string, Task>(parseBacklog(backlog).map((t) => [t.key, t]));
  const seen = new Set<string>();
  for (const i of issues) {
    const t = tasks.get(i.key);
    if (!t || !isRobotoIssue(i) || seen.has(i.key)) continue;
    seen.add(i.key);
    const marker: Marker = t.status === "open" && opts.active?.has(i.key) ? "active" : t.status;
    const to = stateForTask(marker);
    if (to === i.status) continue;
    plan.transitions.push({ key: i.key, to });
    const sha = opts.merged?.[i.key];
    if (to === "done" && sha) plan.comments.push({ key: i.key, body: mergeComment(sha, opts.now) });
    else plan.comments.push({ key: i.key, body: progressComment(EVENT_FOR[to], opts.now) });
  }
  return plan;
}
