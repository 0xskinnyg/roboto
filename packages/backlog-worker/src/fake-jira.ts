import type { JiraState } from "./plan.js";
import type { JiraClient, NewTicket } from "./jira-client.js";
import type { Ticket } from "./plan.js";

export type FakeCall =
  | { op: "list" }
  | { op: "create"; input: NewTicket }
  | { op: "update"; id: string; fields: { summary?: string; description?: string } }
  | { op: "transition"; id: string; to: JiraState }
  | { op: "labels"; id: string; labels: string[] }
  | { op: "comment"; id: string; body: string };

export interface FakeJiraOptions {
  tickets?: Ticket[];
  /** Ticket ids come from the caller, as in Jira itself the server picks them. Default: `FAKE-1`, `FAKE-2`, ... */
  nextId?: () => string;
  /** Return an error to make that call fail. The call is still recorded and changes nothing. */
  fail?: (call: FakeCall) => Error | undefined;
}

/** An in-memory Jira for tests. Records every call. */
export class FakeJira implements JiraClient {
  tickets: Ticket[];
  calls: FakeCall[] = [];
  /** Comments added so far, per ticket id. */
  comments: Record<string, string[]> = {};
  private n = 0;
  private readonly nextId: () => string;
  private readonly failFn: (call: FakeCall) => Error | undefined;

  constructor(opts: FakeJiraOptions = {}) {
    this.tickets = (opts.tickets ?? []).map((t) => ({ ...t, labels: [...t.labels] }));
    this.nextId = opts.nextId ?? (() => `FAKE-${++this.n}`);
    this.failFn = opts.fail ?? (() => undefined);
  }

  private record(call: FakeCall): void {
    this.calls.push(call);
    const err = this.failFn(call);
    if (err) throw err;
  }

  private find(id: string): Ticket {
    const t = this.tickets.find((x) => x.id === id);
    if (!t) throw new Error(`no such ticket: ${id}`);
    return t;
  }

  async listTickets(): Promise<Ticket[]> {
    this.record({ op: "list" });
    return this.tickets.map((t) => ({ ...t, labels: [...t.labels] }));
  }

  async createTicket(input: NewTicket): Promise<Ticket> {
    this.record({ op: "create", input });
    const t: Ticket = { id: this.nextId(), summary: input.summary, description: input.description, labels: [...input.labels], status: input.status };
    this.tickets.push(t);
    return { ...t, labels: [...t.labels] };
  }

  async updateTicket(id: string, fields: { summary?: string; description?: string }): Promise<void> {
    this.record({ op: "update", id, fields });
    const t = this.find(id);
    if (fields.summary !== undefined) t.summary = fields.summary;
    if (fields.description !== undefined) t.description = fields.description;
  }

  async transition(id: string, to: JiraState): Promise<void> {
    this.record({ op: "transition", id, to });
    this.find(id).status = to;
  }

  async setLabels(id: string, labels: string[]): Promise<void> {
    this.record({ op: "labels", id, labels });
    this.find(id).labels = [...labels];
  }

  async addComment(id: string, body: string): Promise<void> {
    this.record({ op: "comment", id, body });
    this.find(id);
    (this.comments[id] ??= []).push(body);
  }
}
