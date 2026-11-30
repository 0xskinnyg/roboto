import type { JiraClient } from "./jira-client.js";
import { planImport, planSync, type BacklogTask, type SyncAction } from "./plan.js";

export interface SyncFailure {
  action: SyncAction | { type: "import"; ticket: string };
  error: string;
}

export interface SyncReport {
  created: number;
  updated: number;
  moved: number;
  /** Tickets turned into backlog tasks. */
  imported: number;
  failed: SyncFailure[];
}

export interface SyncInput {
  tasks: readonly BacklogTask[];
  client: JiraClient;
  now: Date;
  /** Adds whole task entries to the end of backlog.md. Never rewrites. Without it, nothing is imported. */
  appendTasks?: (entries: string[]) => Promise<void>;
  /** How a person unblocks a blocked task, if more is known than the backlog text (for example an open decision). Best-effort. */
  unblockHelp?: (taskKey: string) => string | undefined;
}

/** One pass: list tickets, plan, apply. A failed action is reported and the rest still run. Listing failures throw. */
export async function syncOnce(input: SyncInput): Promise<SyncReport> {
  let tickets = await input.client.listTickets();
  let tasks = input.tasks;
  const report: SyncReport = { created: 0, updated: 0, moved: 0, imported: 0, failed: [] };
  if (input.appendTasks) {
    const imp = planImport(tickets, tasks);
    if (imp.lines.length > 0) {
      try {
        await input.appendTasks(imp.lines);
        tasks = [...tasks, ...imp.tasks];
      } catch (e) {
        // Nothing was added, so tag nothing: the tickets stay new and the next pass tries again.
        imp.tag.length = 0;
        report.failed.push({ action: { type: "import", ticket: imp.tasks.map((t) => t.key).join(",") }, error: e instanceof Error ? e.message : String(e) });
      }
    }
    const tagged = new Map<string, string[]>();
    for (const t of imp.tag) {
      try {
        await input.client.setLabels(t.ticket, t.labels);
        tagged.set(t.ticket, t.labels);
        report.imported++;
      } catch (e) {
        report.failed.push({ action: { type: "import", ticket: t.ticket }, error: e instanceof Error ? e.message : String(e) });
      }
    }
    tickets = tickets.map((t) => (tagged.has(t.id) ? { ...t, labels: tagged.get(t.id)! } : t));
  }
  const help = new Map<string, string>();
  for (const t of tasks) {
    if (t.status !== "human" || !input.unblockHelp) continue;
    try {
      const h = input.unblockHelp(t.key);
      if (h) help.set(t.key, h);
    } catch {
      // Help is a nicety: the default text is used.
    }
  }
  const actions = planSync({ tasks, tickets, now: input.now, help });
  for (const action of actions) {
    try {
      if (action.type === "create") {
        await input.client.createTicket({ summary: action.summary, description: action.description, labels: action.labels, status: action.status });
        report.created++;
      } else if (action.type === "update") {
        const { summary, description } = action;
        await input.client.updateTicket(action.ticket, {
          ...(summary !== undefined ? { summary } : {}),
          ...(description !== undefined ? { description } : {}),
        });
        report.updated++;
      } else {
        await input.client.transition(action.ticket, action.to);
        report.moved++;
      }
    } catch (e) {
      report.failed.push({ action, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return report;
}
