/** Where a Jira ticket stands, in the four states the worker moves it between. */
export const JIRA_STATES = ["todo", "in_progress", "done", "blocked"] as const;
export type JiraState = (typeof JIRA_STATES)[number];

/** A backlog task as the worker sees it. The worker reads backlog.md itself; core never sees Jira. */
export interface BacklogTask {
  key: string;
  title: string;
  /** `open` is `[ ]`, `done` is `[x]`, `human` is `[!]`. */
  status: "open" | "done" | "human";
  body: string;
  /** True while Roboto is working on the task right now. */
  active?: boolean;
}

/** A Jira ticket as the worker sees it. */
export interface Ticket {
  /** Jira's own key, for example `PROJ-12`. */
  id: string;
  summary: string;
  description: string;
  labels: string[];
  status: JiraState;
}

export type SyncAction =
  | { type: "create"; taskKey: string; summary: string; description: string; labels: string[]; status: JiraState }
  | { type: "update"; ticket: string; summary?: string; description?: string }
  | { type: "transition"; ticket: string; to: JiraState };

/** Every ticket the worker owns carries this label. */
export const WORKER_LABEL = "roboto";
const TASK_PREFIX = "roboto-task:";

export const taskLabel = (key: string): string => `${TASK_PREFIX}${key}`;

/** The backlog task key a ticket was created for, or undefined for tickets that are not the worker's. */
export function taskKeyOf(ticket: Ticket): string | undefined {
  const l = ticket.labels.find((x) => x.startsWith(TASK_PREFIX));
  return l ? l.slice(TASK_PREFIX.length) : undefined;
}

export function stateOf(task: BacklogTask): JiraState {
  if (task.status === "done") return "done";
  if (task.status === "human") return "blocked";
  return task.active ? "in_progress" : "todo";
}

const norm = (s: string): string => s.replace(/\s+/g, " ").trim();

/** What a person does to unblock a task, when nothing more specific is known. */
export const DEFAULT_UNBLOCK = "Read the reason above, fix what it names or reword the task in backlog.md, then change `[!]` back to `[ ]`. Roboto picks the task up on its next run.";

/**
 * The ticket description for a task. A blocked (`[!]`) task gets a generated block after its text: why it is blocked
 * (the backlog text already holds the last feedback) and how to unblock it. `help` is more specific than the default,
 * for example the question and options of an open decision. Once the task is unblocked the block is simply not
 * generated, so the next sync removes it.
 */
export function descriptionOf(task: BacklogTask, help?: string): string {
  const text = norm(task.body);
  if (task.status !== "human") return text;
  const why = text || "Roboto stopped on this task and left no further detail.";
  return `${text ? `${text}\n\n` : ""}Blocked: Roboto cannot go on without a person.${text ? "" : ` ${why}`}\nHow to unblock: ${norm(help ?? "") || DEFAULT_UNBLOCK}`;
}

/** Jira keeps a summary to 255 characters; 250 is used. A longer title is cut the same way on both sides, so it is not "different" on every pass. */
export const fitSummary = (s: string): string => (s.length > 250 ? `${s.slice(0, 249).trimEnd()}…` : s);

export interface PlanInput {
  /** Unblock instructions by task key, for blocked tasks. */
  help?: ReadonlyMap<string, string>;
  tasks: readonly BacklogTask[];
  tickets: readonly Ticket[];
  /** Unused by the rules today; callers pass it so the plan stays free of the clock. */
  now: Date;
}

/** The backlog wins. What to do to bring Jira level with it. Runs nothing; once applied, planning again gives []. Tickets with no matching task are left alone. */
export function planSync(input: PlanInput): SyncAction[] {
  const byTask = new Map<string, Ticket>();
  for (const t of input.tickets) {
    const k = taskKeyOf(t);
    if (k !== undefined && !byTask.has(k)) byTask.set(k, t);
  }
  const actions: SyncAction[] = [];
  const seen = new Set<string>();
  for (const task of input.tasks) {
    if (seen.has(task.key)) continue;
    seen.add(task.key);
    const summary = fitSummary(norm(task.title) || task.key);
    const description = descriptionOf(task, input.help?.get(task.key));
    const want = stateOf(task);
    const ticket = byTask.get(task.key);
    if (!ticket) {
      actions.push({ type: "create", taskKey: task.key, summary, description, labels: [WORKER_LABEL, taskLabel(task.key)], status: want });
      continue;
    }
    const changed: { summary?: string; description?: string } = {};
    if (norm(ticket.summary) !== summary) changed.summary = summary;
    if (norm(ticket.description) !== norm(description)) changed.description = description;
    if (Object.keys(changed).length > 0) actions.push({ type: "update", ticket: ticket.id, ...changed });
    if (ticket.status !== want) actions.push({ type: "transition", ticket: ticket.id, to: want });
  }
  return actions;
}

/** What importing labelled tickets does: backlog entries to append, and tickets to tag with their task key. */
export interface ImportPlan {
  /** Whole `- [ ] KEY title` entries, each with its indented body lines. */
  lines: string[];
  /** The tasks those lines add, as parseTasks reads them back. */
  tasks: BacklogTask[];
  /** Tickets to relabel with `roboto-task:KEY`, including ones whose task is already in the backlog. `labels` is the full new list. */
  tag: { ticket: string; taskKey: string; labels: string[] }[];
}

/**
 * Jira → backlog. A ticket with the worker label and no task label is a human's ticket. It becomes the task
 * named by its Jira key. Once tagged it is no longer new, so planning again gives nothing.
 * If the backlog already has a task with that key (a crash between append and tag), only the tag is planned.
 */
export function planImport(tickets: readonly Ticket[], tasks: readonly BacklogTask[]): ImportPlan {
  const have = new Set(tasks.map((t) => t.key));
  const plan: ImportPlan = { lines: [], tasks: [], tag: [] };
  const tagged = new Set<string>();
  for (const t of tickets) {
    if (!t.labels.includes(WORKER_LABEL) || taskKeyOf(t) !== undefined || !/^\S+$/.test(t.id)) continue;
    if (tagged.has(t.id)) continue;
    tagged.add(t.id);
    plan.tag.push({ ticket: t.id, taskKey: t.id, labels: [...t.labels, taskLabel(t.id)] });
    if (have.has(t.id)) continue;
    have.add(t.id);
    // The backlog format reads `(after: ...)` as a dependency, so it cannot appear in a title.
    const title = norm(t.summary).replace(/\(after:/gi, "(after -") || t.id;
    const body = t.description.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    plan.lines.push([`- [ ] ${t.id} ${title}`, ...body.map((l) => `  ${l}`)].join("\n"));
    plan.tasks.push({ key: t.id, title, status: "open", body: body.join("\n") });
  }
  return plan;
}
