import type { JiraState, Ticket } from "./plan.js";

export interface NewTicket {
  summary: string;
  description: string;
  labels: string[];
  status: JiraState;
}

/** What the worker needs from Jira. The real one talks to Atlassian's MCP server; tests use the fake. */
export interface JiraClient {
  listTickets(): Promise<Ticket[]>;
  createTicket(input: NewTicket): Promise<Ticket>;
  updateTicket(id: string, fields: { summary?: string; description?: string }): Promise<void>;
  transition(id: string, to: JiraState): Promise<void>;
  /** Replace the ticket's labels with this full list. */
  setLabels(id: string, labels: string[]): Promise<void>;
  /** Add a comment to the ticket. */
  addComment(id: string, body: string): Promise<void>;
}
