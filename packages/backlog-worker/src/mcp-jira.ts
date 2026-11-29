import type { JiraState } from "./plan.js";
import type { JiraClient, NewTicket } from "./jira-client.js";
import { WORKER_LABEL, type Ticket } from "./plan.js";

/** The variable in `secrets.env` (or the environment) that holds the Atlassian token. */
export const ATLASSIAN_TOKEN_VAR = "ATLASSIAN_TOKEN";

/**
 * The Atlassian MCP tool names and Jira status names this client uses. Assumed from Atlassian's
 * remote MCP server; keep them here so a change on their side is a one-line edit.
 */
export const MCP_TOOLS = {
  search: "searchJiraIssuesUsingJql",
  create: "createJiraIssue",
  edit: "editJiraIssue",
  transitions: "getTransitionsForJiraIssue",
  transition: "transitionJiraIssue",
  comment: "addCommentToJiraIssue",
} as const;

export const JIRA_STATUS_NAMES: Record<JiraState, string> = {
  todo: "To Do",
  in_progress: "In Progress",
  done: "Done",
  blocked: "Blocked",
};

/** Calls one MCP tool and returns its result (parsed JSON, or text). The CLI edge supplies this; it holds the connection. */
export type CallTool = (name: string, args: Record<string, unknown>) => Promise<unknown>;

export interface McpJiraOptions {
  callTool: CallTool;
  /** Jira project key, for example `PROJ`. */
  project: string;
  /** Issue type for new tickets. Default `Task`. */
  issueType?: string;
  /** Secret values to strip from any error text. */
  redact?: readonly string[];
}

/** Reads the token from the given env. Throws a clear error when it is missing; the message never holds the value. */
export function readAtlassianToken(env: Readonly<Record<string, string | undefined>>): string {
  const v = env[ATLASSIAN_TOKEN_VAR]?.trim();
  if (!v) throw new Error(`${ATLASSIAN_TOKEN_VAR} is not set. Put it in ~/.roboto/secrets.env (roboto jira setup) or the environment.`);
  return v;
}

export function redactSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) if (s) out = out.split(s).join("***");
  return out;
}

const PROJECT_KEY = /^[A-Za-z][A-Za-z0-9_]*$/;
const PAGE_SIZE = 100;
const MAX_PAGES = 1000;

const asRecord = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");

function stateFromName(name: string): JiraState {
  const n = name.trim().toLowerCase();
  for (const [state, label] of Object.entries(JIRA_STATUS_NAMES)) if (label.toLowerCase() === n) return state as JiraState;
  if (n === "in progress" || n === "in review") return "in_progress";
  if (n === "done" || n === "closed" || n === "resolved") return "done";
  if (n === "blocked") return "blocked";
  return "todo";
}

function toTicket(raw: unknown): Ticket {
  const r = asRecord(raw);
  const f = asRecord(r.fields);
  const labels = Array.isArray(f.labels) ? f.labels.filter((l): l is string => typeof l === "string") : [];
  return {
    id: str(r.key),
    summary: str(f.summary),
    description: str(f.description),
    labels,
    status: stateFromName(str(asRecord(f.status).name)),
  };
}

/** Parses a tool result that may be an object, a JSON string, or the issues list itself. */
function parse(result: unknown): unknown {
  if (typeof result !== "string") return result;
  try {
    return JSON.parse(result);
  } catch {
    return result;
  }
}

export function createMcpJiraClient(opts: McpJiraOptions): JiraClient {
  const { callTool, project } = opts;
  const issueType = opts.issueType ?? "Task";
  const redact = opts.redact ?? [];
  if (!PROJECT_KEY.test(project)) throw new Error(`"${project}" is not a valid Jira project key`);
  const jql = `project = "${project}" AND labels = "${WORKER_LABEL}" ORDER BY created ASC`;

  const call = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
    try {
      return parse(await callTool(name, args));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      throw new Error(`Jira ${name} failed: ${redactSecrets(msg, redact)}`);
    }
  };

  async function transition(id: string, to: JiraState): Promise<void> {
    const res = asRecord(await call(MCP_TOOLS.transitions, { issueIdOrKey: id }));
    const list = Array.isArray(res.transitions) ? res.transitions : [];
    const want = JIRA_STATUS_NAMES[to].toLowerCase();
    const hit = list.map(asRecord).find((t) => str(t.name).toLowerCase() === want || str(asRecord(t.to).name).toLowerCase() === want);
    if (!hit) throw new Error(`Jira ticket ${id} has no transition to "${JIRA_STATUS_NAMES[to]}"`);
    await call(MCP_TOOLS.transition, { issueIdOrKey: id, transition: { id: str(hit.id) } });
  }

  return {
    async listTickets() {
      const out: Ticket[] = [];
      let token: string | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        const res = asRecord(await call(MCP_TOOLS.search, {
          jql,
          fields: ["summary", "description", "labels", "status"],
          maxResults: PAGE_SIZE,
          ...(token ? { nextPageToken: token } : {}),
        }));
        const issues = Array.isArray(res.issues) ? res.issues : [];
        out.push(...issues.map(toTicket));
        const next = str(res.nextPageToken);
        if (next && res.isLast !== true) {
          token = next;
          continue;
        }
        // No "more pages" signal. A full page with no explicit end marker may be cut off; do not return a partial list.
        if (issues.length >= PAGE_SIZE && res.isLast !== true) {
          throw new Error(`Jira ${MCP_TOOLS.search} returned a full page of ${PAGE_SIZE} with no end marker; the list may be truncated`);
        }
        return out;
      }
      throw new Error(`Jira ${MCP_TOOLS.search} returned more than ${MAX_PAGES} pages`);
    },

    async createTicket(input: NewTicket) {
      const res = asRecord(await call(MCP_TOOLS.create, {
        projectKey: project,
        issueTypeName: issueType,
        summary: input.summary,
        description: input.description,
        additional_fields: { labels: input.labels },
      }));
      const key = str(res.key);
      if (!key) throw new Error(`Jira ${MCP_TOOLS.create} returned no ticket key`);
      if (input.status !== "todo") await transition(key, input.status);
      return { id: key, summary: input.summary, description: input.description, labels: [...input.labels], status: input.status };
    },

    async updateTicket(id, fields) {
      const out: Record<string, unknown> = {};
      if (fields.summary !== undefined) out.summary = fields.summary;
      if (fields.description !== undefined) out.description = fields.description;
      if (Object.keys(out).length === 0) return;
      await call(MCP_TOOLS.edit, { issueIdOrKey: id, fields: out });
    },

    transition,

    async setLabels(id, labels) {
      await call(MCP_TOOLS.edit, { issueIdOrKey: id, fields: { labels } });
    },

    async addComment(id, body) {
      await call(MCP_TOOLS.comment, { issueIdOrKey: id, commentBody: body });
    },
  };
}

/** Builds the client from an env holding the token. The token is used only to redact error text here; the `callTool` the caller supplies carries it to Atlassian. */
export function createMcpJiraClientFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  make: (token: string) => CallTool,
  opts: Omit<McpJiraOptions, "callTool" | "redact">,
): JiraClient {
  const token = readAtlassianToken(env);
  return createMcpJiraClient({ ...opts, callTool: make(token), redact: [token] });
}
