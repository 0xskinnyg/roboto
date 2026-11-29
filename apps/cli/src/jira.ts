import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ATLASSIAN_TOKEN_VAR, createMcpJiraClientFromEnv, type CallTool, type JiraClient, type Worker } from "@roboto/backlog-worker";
import { startBacklogSync, type BacklogSyncOptions } from "./backlog-watch.js";
import { STATE_DIR, UserError, loadConfig, type Out } from "./commands.js";
import type { Fetch } from "./channels.js";
import type { Prompter } from "./discord-setup.js";
import { loadSecrets, saveSecret, withSecrets } from "./secrets.js";

/** Jira settings that are not secret. Kept apart from roboto.toml: Jira is a separate worker and core never reads this. */
export const JIRA_FILE = "jira.json";
export const ATLASSIAN_MCP_URL = "https://mcp.atlassian.com/v1/mcp";

export interface JiraConfig {
  site: string;
  project: string;
}

const SITE = /^[A-Za-z0-9][A-Za-z0-9.-]*\.[A-Za-z]{2,}$/;
const PROJECT = /^[A-Za-z][A-Za-z0-9_]*$/;
const jiraFile = (dir: string) => join(resolve(dir), STATE_DIR, JIRA_FILE);

export function readJiraConfig(dir: string): JiraConfig | null {
  const f = jiraFile(dir);
  if (!existsSync(f)) return null;
  try {
    const v = JSON.parse(readFileSync(f, "utf8")) as Partial<JiraConfig>;
    return typeof v.site === "string" && typeof v.project === "string" && SITE.test(v.site) && PROJECT.test(v.project) ? { site: v.site, project: v.project } : null;
  } catch {
    return null;
  }
}

function writeJiraConfig(dir: string, c: JiraConfig): void {
  mkdirSync(join(resolve(dir), STATE_DIR), { recursive: true });
  writeFileSync(jiraFile(dir), JSON.stringify(c, null, 2) + "\n");
}

export interface JiraSetupDeps {
  dir: string;
  home: string;
  out: Out;
  prompt: Prompter & { ask?(question: string): Promise<string> };
  /** Skip the questions that have an answer already. */
  site?: string;
  project?: string;
  token?: string;
  newToken?: boolean;
}

export async function jiraSetup(d: JiraSetupDeps): Promise<void> {
  const dir = resolve(d.dir);
  loadConfig(dir); // fails early, in words, when this is not a Roboto project
  const say = (s = "") => d.out.line(s);
  const ask = async (q: string, given: string | undefined): Promise<string> => (given ?? (d.prompt.ask ? await d.prompt.ask(q) : await d.prompt.secret(q))).trim();
  say("Connect Roboto's Jira worker. The token is kept in a private file, never in the repository.\n");
  const before = readJiraConfig(dir);
  const site = await ask("Atlassian site (for example mycompany.atlassian.net): ", d.site ?? before?.site);
  if (!SITE.test(site)) throw new UserError(`"${site}" is not a site name like mycompany.atlassian.net.`);
  const project = await ask("Jira project key (for example PROJ): ", d.project ?? before?.project);
  if (!PROJECT.test(project)) throw new UserError(`"${project}" is not a Jira project key.`);
  const saved = d.newToken ? undefined : loadSecrets(d.home)[ATLASSIAN_TOKEN_VAR];
  if (saved && !d.token) say("Using the token saved on this machine (`--new-token` to enter another).");
  const token = (d.token ?? saved ?? (await d.prompt.secret("Paste the Atlassian token (it will not be shown): "))).trim();
  if (!token) throw new UserError("No token given.");
  saveSecret(d.home, ATLASSIAN_TOKEN_VAR, token);
  writeJiraConfig(dir, { site, project });
  say(`✓ saved. Token: ${join(d.home, "secrets.env")} (only you can read it). Settings: ${jiraFile(dir)}.`);
  say("Roboto's Jira worker starts with the next `roboto run`.");
}

export function jiraStatus(dir: string, home: string, env: NodeJS.ProcessEnv, out: Out): void {
  const c = readJiraConfig(dir);
  if (!c) return out.line("Jira is not set up. Run `roboto jira setup`.");
  const have = Boolean(env[ATLASSIAN_TOKEN_VAR] || loadSecrets(home)[ATLASSIAN_TOKEN_VAR]);
  out.line(`site         ${c.site}`);
  out.line(`project      ${c.project}`);
  out.line(`token        ${ATLASSIAN_TOKEN_VAR}: ${have ? "found" : "NOT FOUND"}`);
}

/** Turns the worker off and forgets the token. */
export function jiraRemove(dir: string, home: string, out: Out): void {
  const f = jiraFile(dir);
  const had = existsSync(f);
  if (had) writeFileSync(f, "");
  saveSecret(home, ATLASSIAN_TOKEN_VAR, null);
  out.line(had ? "Jira is off and the token is removed. Revoke the token in your Atlassian account if anyone else may have seen it." : "Jira was not set up. Any saved token is removed.");
}

/** A minimal MCP client over Atlassian's streamable HTTP endpoint: initialize once, then call tools. `cloudId` is the site. */
export function httpCallTool(site: string, token: string, fetchFn: Fetch): CallTool {
  let session: string | undefined;
  let id = 0;
  let ready: Promise<void> | undefined;
  const rpc = async (method: string, params: unknown, notify = false): Promise<unknown> => {
    const r = await fetchFn(ATLASSIAN_MCP_URL, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}`, ...(session ? { "mcp-session-id": session } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", ...(notify ? {} : { id: ++id }), method, params }),
    } as Parameters<Fetch>[1]);
    if (!r.ok) throw new Error(`Atlassian MCP answered ${r.status}`);
    const sid = (r as unknown as { headers?: { get(n: string): string | null } }).headers?.get("mcp-session-id");
    if (sid) session = sid;
    if (notify) return undefined;
    const text = await r.text();
    // The answer is plain JSON, or an event stream whose `data:` lines hold it.
    const body = text.trimStart().startsWith("{") ? text : text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).at(-1) ?? "";
    const msg = JSON.parse(body) as { result?: unknown; error?: { message?: string } };
    if (msg.error) throw new Error(msg.error.message ?? "MCP error");
    return msg.result;
  };
  const init = () => (ready ??= (async () => {
    await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "roboto-jira-worker", version: "0.0.1" } });
    await rpc("notifications/initialized", {}, true);
  })().catch((e) => { ready = undefined; throw e; }));
  return async (name, args) => {
    await init();
    const res = (await rpc("tools/call", { name, arguments: { cloudId: site, ...args } })) as { isError?: boolean; content?: { type: string; text?: string }[] } | undefined;
    const text = (res?.content ?? []).map((c) => c.text ?? "").join("\n");
    if (res?.isError) throw new Error(text || "tool error");
    return text;
  };
}

export interface StartWorkerDeps {
  dir: string;
  home: string;
  env: NodeJS.ProcessEnv;
  now: () => Date;
  log: (line: string) => void;
  /** Tests give a fake client; the real one talks to Atlassian's MCP server. */
  client?: JiraClient;
  fetch?: Fetch;
  watch?: BacklogSyncOptions["watch"];
  readFile?: BacklogSyncOptions["readFile"];
  debounceMs?: number;
}

/** Starts the Jira worker when Jira is set up and the token is there. Otherwise returns null after one line. Never throws. */
export function startBacklogWorker(d: StartWorkerDeps): Worker | null {
  try {
    const c = readJiraConfig(d.dir);
    if (!c) return null; // not set up: nothing to say
    const env = withSecrets(d.env, d.home);
    let client = d.client;
    if (!client) {
      if (!env[ATLASSIAN_TOKEN_VAR]) {
        d.log(`  … Jira worker off: ${ATLASSIAN_TOKEN_VAR} not found. Run \`roboto jira setup\`.`);
        return null;
      }
      const f = d.fetch ?? ((url, init) => fetch(url, init) as ReturnType<Fetch>);
      client = createMcpJiraClientFromEnv(env, (token) => httpCallTool(c.site, token, f), { project: c.project });
    }
    const cfg = loadConfig(resolve(d.dir));
    return startBacklogSync({
      backlogPath: join(resolve(d.dir), cfg.backlog),
      client,
      now: d.now,
      debounceMs: d.debounceMs,
      watch: d.watch,
      readFile: d.readFile ?? ((p) => Promise.resolve(existsSync(p) ? readFileSync(p, "utf8") : "")),
      onSync: (r) => d.log("error" in r ? `  … Jira sync failed: ${r.error}` : `  … Jira synced (${JSON.stringify(r)})`),
    });
  } catch (e) {
    d.log(`  … Jira worker off: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}
