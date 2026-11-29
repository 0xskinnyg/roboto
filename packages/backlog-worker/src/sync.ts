import type { JiraClient } from "./jira-client.js";
import { planSync, type BacklogTask, type SyncAction } from "./plan.js";

export interface SyncFailure {
  action: SyncAction;
  error: string;
}

export interface SyncReport {
  created: number;
  updated: number;
  moved: number;
  failed: SyncFailure[];
}

export interface SyncInput {
  tasks: readonly BacklogTask[];
  client: JiraClient;
  now: Date;
}

/** One pass: list tickets, plan, apply. A failed action is reported and the rest still run. Listing failures throw. */
export async function syncOnce(input: SyncInput): Promise<SyncReport> {
  const tickets = await input.client.listTickets();
  const actions = planSync({ tasks: input.tasks, tickets, now: input.now });
  const report: SyncReport = { created: 0, updated: 0, moved: 0, failed: [] };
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
