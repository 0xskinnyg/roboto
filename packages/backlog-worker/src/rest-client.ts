import type { JiraState } from "./plan.js";
import type { JiraClient, NewTicket } from "./jira-client.js";
import { WORKER_LABEL, fitSummary, type Ticket } from "./plan.js";

export type HttpFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; text(): Promise<string>; json(): Promise<unknown> }>;

export interface JiraRestOptions {
  /** For example `mycompany.atlassian.net`. */
  site: string;
  email: string;
  token: string;
  /** Project key tickets are created in. */
  project: string;
  fetch: HttpFetch;
}

/** Marks a ticket as blocked when the project's workflow has no Blocked status to move it to. */
export const BLOCKED_LABEL = "blocked";

/** The most pages `projects()` reads, so a server that never says it is done cannot loop it forever. */
export const MAX_PROJECT_PAGES = 100;

/** A failure in words, never carrying the token or what Jira sent back. */
export class JiraError extends Error {
  override name = "JiraError";
}

interface Adf {
  type?: string;
  text?: string;
  content?: Adf[];
}

/** Plain text of an Atlassian Document Format value (what Jira stores descriptions as). */
export function adfText(node: unknown): string {
  if (node === null || node === undefined) return "";
  if (typeof node === "string") return node;
  const n = node as Adf;
  if (typeof n.text === "string") return n.text;
  const inner = (n.content ?? []).map(adfText);
  return n.type === "doc" || n.type === "bulletList" || n.type === "orderedList" ? inner.join("\n") : inner.join("");
}

export const toAdf = (text: string): unknown => ({
  type: "doc",
  version: 1,
  content: text.split(/\n+/).filter((l) => l.trim() !== "").map((l) => ({ type: "paragraph", content: [{ type: "text", text: l }] })),
});

const CATEGORY_STATE: Record<string, JiraState> = { new: "todo", indeterminate: "in_progress", done: "done" };
const CATEGORY_OF: Record<Exclude<JiraState, "blocked">, string> = { todo: "new", in_progress: "indeterminate", done: "done" };
const NAMES: Record<JiraState, string[]> = { todo: ["to do", "open", "backlog"], in_progress: ["in progress"], done: ["done", "closed", "resolved"], blocked: ["blocked", "on hold"] };

interface RawIssue {
  key: string;
  fields: { summary?: string; description?: unknown; labels?: string[]; status?: { name?: string; statusCategory?: { key?: string } } };
}

interface RawTransition {
  id: string;
  name?: string;
  to?: { name?: string; statusCategory?: { key?: string } };
}

const summaryOf = fitSummary;

/** Jira Cloud over its REST API (v3), with an email and an API token. Works on every Jira plan, free included. */
export class JiraRestClient implements JiraClient {
  private readonly base: string;
  private readonly auth: string;
  private issueTypeId?: string;

  constructor(private readonly o: JiraRestOptions) {
    this.base = `https://${o.site}`;
    this.auth = `Basic ${Buffer.from(`${o.email}:${o.token}`).toString("base64")}`;
  }

  /** Who the token signs in as. Setup uses it to tell a wrong site, email or token from a missing project. */
  async whoami(): Promise<string> {
    const me = await this.call<{ displayName?: string; emailAddress?: string }>("/rest/api/3/myself");
    return me.displayName ?? me.emailAddress ?? this.o.email;
  }

  /** The projects this account can see, for choosing one in setup. */
  async projects(): Promise<{ key: string; name: string }[]> {
    const out: { key: string; name: string }[] = [];
    let startAt = 0;
    for (let page = 0; page < MAX_PROJECT_PAGES; page++) {
      const r = await this.call<{ values?: { key?: string; name?: string }[]; isLast?: boolean }>(`/rest/api/3/project/search?startAt=${startAt}&maxResults=50&orderBy=name`);
      const values = r.values ?? [];
      out.push(...values.filter((p) => p.key).map((p) => ({ key: p.key!, name: p.name ?? p.key! })));
      // The server may send fewer than asked for, so move on by what actually came.
      startAt += values.length;
      if (r.isLast === true || values.length === 0) break;
    }
    return out;
  }

  /** `GET /myself` and the project: the two things setup has to know before it saves anything. */
  async check(): Promise<{ user: string; project: string }> {
    const me = await this.call<{ displayName?: string; emailAddress?: string }>("/rest/api/3/myself");
    const p = await this.call<{ name?: string }>(`/rest/api/3/project/${encodeURIComponent(this.o.project)}`);
    return { user: me.displayName ?? me.emailAddress ?? this.o.email, project: p.name ?? this.o.project };
  }

  private async call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
    const where = `${method} ${path.split("?")[0]}`;
    let r;
    try {
      r = await this.o.fetch(`${this.base}${path}`, {
        method,
        headers: { authorization: this.auth, accept: "application/json", "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (e) {
      throw new JiraError(`could not reach ${this.o.site} (${e instanceof Error ? e.message.replace(this.o.token, "***") : "network error"})`);
    }
    if (!r.ok) {
      throw new JiraError(
        r.status === 401 ? "Jira does not accept that email and API token."
          : r.status === 403 ? `Jira says this account may not do that (${where}).`
          : r.status === 404 ? `Jira could not find it (${where}). Check the site and the project key.`
          : r.status === 429 ? "Jira says slow down (rate limited); trying again on the next change."
          : `Jira answered ${r.status} (${where}).`,
      );
    }
    const text = await r.text();
    if (text.trim() === "") return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new JiraError(`Jira answered ${r.status} (${where}) but not with JSON. Check the site name: it may be a login or error page.`);
    }
  }

  private ticket(i: RawIssue): Ticket {
    const labels = i.fields.labels ?? [];
    const cat = i.fields.status?.statusCategory?.key ?? "new";
    const name = (i.fields.status?.name ?? "").toLowerCase();
    const state: JiraState = labels.includes(BLOCKED_LABEL) || NAMES.blocked.includes(name) ? "blocked" : (CATEGORY_STATE[cat] ?? "todo");
    return { id: i.key, summary: i.fields.summary ?? "", description: adfText(i.fields.description), labels, status: state };
  }

  async listTickets(): Promise<Ticket[]> {
    const out: Ticket[] = [];
    let next: string | undefined;
    for (let page = 0; page < 100; page++) {
      const r = await this.call<{ issues?: RawIssue[]; nextPageToken?: string }>("/rest/api/3/search/jql", "POST", {
        jql: `project = "${this.o.project}" AND labels = "${WORKER_LABEL}" ORDER BY created ASC`,
        fields: ["summary", "description", "labels", "status"],
        maxResults: 100,
        ...(next ? { nextPageToken: next } : {}),
      });
      out.push(...(r.issues ?? []).map((i) => this.ticket(i)));
      next = r.nextPageToken;
      if (!next) break;
    }
    return out;
  }

  /** Resolve a standard task type from the project, including localized Jira projects. */
  private async taskType(): Promise<string> {
    if (this.issueTypeId) return this.issueTypeId;
    const project = await this.call<{ issueTypes?: { id: string; name: string; subtask?: boolean; hierarchyLevel?: number }[] }>(`/rest/api/3/project/${encodeURIComponent(this.o.project)}`);
    const standard = (project.issueTypes ?? []).filter(t => !t.subtask && (t.hierarchyLevel === undefined || t.hierarchyLevel === 0));
    const type = standard.find(t => /^(task|tarefa)$/i.test(t.name)) ?? standard[0];
    if (!type) throw new JiraError("This project has no standard issue type available for Roboto tasks.");
    return this.issueTypeId = type.id;
  }

  async createTicket(input: NewTicket): Promise<Ticket> {
    const made = await this.call<{ key: string }>("/rest/api/3/issue", "POST", {
      fields: {
        project: { key: this.o.project },
        issuetype: { id: await this.taskType() },
        summary: summaryOf(input.summary),
        labels: input.labels,
        ...(input.description ? { description: toAdf(input.description) } : {}),
      },
    });
    if (input.status !== "todo") await this.transition(made.key, input.status);
    return { id: made.key, summary: input.summary, description: input.description, labels: [...input.labels], status: input.status };
  }

  async updateTicket(id: string, fields: { summary?: string; description?: string }): Promise<void> {
    await this.call(`/rest/api/3/issue/${encodeURIComponent(id)}`, "PUT", {
      fields: {
        ...(fields.summary !== undefined ? { summary: summaryOf(fields.summary) } : {}),
        ...(fields.description !== undefined ? { description: fields.description ? toAdf(fields.description) : null } : {}),
      },
    });
  }

  async setLabels(id: string, labels: string[]): Promise<void> {
    await this.call(`/rest/api/3/issue/${encodeURIComponent(id)}`, "PUT", { fields: { labels } });
  }

  async addComment(id: string, body: string): Promise<void> {
    await this.call(`/rest/api/3/issue/${encodeURIComponent(id)}/comment`, "POST", { body: toAdf(body) });
  }

  async transition(id: string, to: JiraState): Promise<void> {
    const key = encodeURIComponent(id);
    const now = this.ticket(await this.call<RawIssue>(`/rest/api/3/issue/${key}?fields=summary,labels,status`));
    const hasBlockedLabel = now.labels.includes(BLOCKED_LABEL);
    const list = (await this.call<{ transitions?: RawTransition[] }>(`/rest/api/3/issue/${key}/transitions`)).transitions ?? [];

    if (to === "blocked") {
      const real = list.find((t) => NAMES.blocked.includes((t.to?.name ?? "").toLowerCase()));
      if (real) await this.call(`/rest/api/3/issue/${key}/transitions`, "POST", { transition: { id: real.id } });
      else if (!hasBlockedLabel) await this.call(`/rest/api/3/issue/${key}`, "PUT", { update: { labels: [{ add: BLOCKED_LABEL }] } });
      return;
    }

    if (hasBlockedLabel) await this.call(`/rest/api/3/issue/${key}`, "PUT", { update: { labels: [{ remove: BLOCKED_LABEL }] } });
    const category = CATEGORY_OF[to];
    const sameCategory = (c: string | undefined) => c === category;
    const natively = (now.status === to && !hasBlockedLabel) || (hasBlockedLabel && !list.some((t) => sameCategory(t.to?.statusCategory?.key)));
    const choices = list.filter((t) => sameCategory(t.to?.statusCategory?.key));
    if (choices.length === 0) {
      // A workflow without an In Progress step is normal: leave the ticket where it is.
      if (natively || hasBlockedLabel || to === "in_progress") return;
      throw new JiraError(`${id} cannot move to ${to}: this project's workflow has no such step from where it is.`);
    }
    const pick = choices.find((t) => NAMES[to].includes((t.to?.name ?? "").toLowerCase())) ?? choices[0]!;
    await this.call(`/rest/api/3/issue/${key}/transitions`, "POST", { transition: { id: pick.id } });
  }
}
