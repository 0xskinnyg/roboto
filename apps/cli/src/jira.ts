import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { JiraError, JiraRestClient, parseTasks, syncOnce, type HttpFetch, type JiraClient, type Worker } from "@roboto/backlog-worker";
import { startBacklogSync, type BacklogSyncOptions } from "./backlog-watch.js";
import { STATE_DIR, UserError, loadConfig, type Out } from "./commands.js";
import type { Prompter } from "./discord-setup.js";
import { loadSecrets, saveSecret, withSecrets } from "./secrets.js";

/** Jira settings that are not secret. Kept apart from roboto.toml: Jira is a separate worker and core never reads this. */
export const JIRA_FILE = "jira.json";
/** The secret that holds the Atlassian API token. */
export const JIRA_TOKEN_VAR = "ROBOTO_JIRA_TOKEN";
export const TOKEN_PAGE = "https://id.atlassian.com/manage-profile/security/api-tokens";

export interface JiraConfig {
  site: string;
  email: string;
  project: string;
}

const SITE = /^[A-Za-z0-9][A-Za-z0-9.-]*\.[A-Za-z]{2,}$/;
const PROJECT = /^[A-Za-z][A-Za-z0-9_]*$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const jiraFile = (dir: string) => join(resolve(dir), STATE_DIR, JIRA_FILE);

/** `https://Acme.atlassian.net/jira` or `acme.atlassian.net` or `acme` all mean the same site. */
export function normalizeSite(s: string): string {
  const h = s.trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase();
  return h && !h.includes(".") ? `${h}.atlassian.net` : h;
}

export function readJiraConfig(dir: string): JiraConfig | null {
  const f = jiraFile(dir);
  if (!existsSync(f)) return null;
  try {
    const v = JSON.parse(readFileSync(f, "utf8")) as Partial<JiraConfig>;
    return typeof v.site === "string" && typeof v.email === "string" && typeof v.project === "string" && SITE.test(v.site) && EMAIL.test(v.email) && PROJECT.test(v.project)
      ? { site: v.site, email: v.email, project: v.project }
      : null;
  } catch {
    return null;
  }
}

function writeJiraConfig(dir: string, c: JiraConfig): void {
  mkdirSync(join(resolve(dir), STATE_DIR), { recursive: true });
  writeFileSync(jiraFile(dir), JSON.stringify(c, null, 2) + "\n");
}

const realFetch: HttpFetch = (url, init) => fetch(url, init) as ReturnType<HttpFetch>;
const tokenOf = (home: string, env: NodeJS.ProcessEnv): string | undefined => env[JIRA_TOKEN_VAR] || loadSecrets(home)[JIRA_TOKEN_VAR] || undefined;
const asUserError = (e: unknown): never => {
  if (e instanceof JiraError) throw new UserError(e.message);
  throw e;
};

export interface JiraSetupDeps {
  dir: string;
  home: string;
  out: Out;
  prompt: Prompter & { ask?(question: string): Promise<string> };
  fetch?: HttpFetch;
  /** Skip the questions that have an answer already. */
  site?: string;
  email?: string;
  project?: string;
  token?: string;
  newToken?: boolean;
}

export async function jiraSetup(d: JiraSetupDeps): Promise<void> {
  const dir = resolve(d.dir);
  loadConfig(dir); // fails early, in words, when this is not a Roboto project
  const say = (s = "") => d.out.line(s);
  const ask = async (q: string, given: string | undefined): Promise<string> => {
    if (given !== undefined) return given.trim();
    if (!d.prompt.ask) throw new UserError("I cannot ask questions here. Pass --site, --email and --project.");
    return (await d.prompt.ask(q)).trim();
  };
  say("Connect Roboto's Jira worker. It keeps one Jira ticket for every backlog task. The API token is kept in a private file, never in the repository.\n");
  say(`First create an API token (any Jira plan, free included): ${TOKEN_PAGE}  →  Create API token.\n`);
  const before = readJiraConfig(dir);
  say("Four questions, in this order: site, email, project key, API token.\n");
  const site = normalizeSite(await ask("1/4 Atlassian site (for example mycompany.atlassian.net): ", d.site ?? before?.site));
  // Never echo what was typed: a token pasted at the wrong question would be printed back.
  if (!SITE.test(site)) throw new UserError("That is not a site name like mycompany.atlassian.net. The questions come in order: site, email, project key, then the token last. If you pasted the API token here, revoke it and make a new one.");
  const email = await ask("2/4 Email of your Atlassian account: ", d.email ?? before?.email);
  if (!EMAIL.test(email)) throw new UserError("That is not an email address. Use the email of your Atlassian account.");
  const project = (await ask("3/4 Jira project key (for example PROJ): ", d.project ?? before?.project)).toUpperCase();
  if (!PROJECT.test(project)) throw new UserError("That is not a Jira project key. It is the short code before the dash in a ticket, like PROJ in PROJ-12.");
  const saved = d.newToken ? undefined : loadSecrets(d.home)[JIRA_TOKEN_VAR];
  if (saved && !d.token) say("Using the token saved on this machine (`--new-token` to enter another).");
  const token = (d.token ?? saved ?? (await d.prompt.secret("4/4 Paste the API token (it will not be shown): "))).trim();
  if (!token) throw new UserError("No token given.");

  let who;
  try {
    who = await new JiraRestClient({ site, email, token, project, fetch: d.fetch ?? realFetch }).check();
  } catch (e) {
    return asUserError(e);
  }
  say(`✓ signed in as ${who.user}; project "${who.project}" (${project}) found.`);
  saveSecret(d.home, JIRA_TOKEN_VAR, token);
  writeJiraConfig(dir, { site, email, project });
  say(`✓ saved. Token: ${join(d.home, "secrets.env")} (only you can read it). Settings: ${jiraFile(dir)}.`);
  say("From now on the Jira worker starts and stops with Roboto (`roboto start`, `roboto run`), makes a ticket for every backlog task that has none, and keeps them level. `roboto jira status` shows how it is doing.");
}

/** Is it set up, is the token there, and does Jira answer. */
export async function jiraStatus(dir: string, home: string, env: NodeJS.ProcessEnv, out: Out, fetchFn: HttpFetch = realFetch): Promise<void> {
  const c = readJiraConfig(dir);
  if (!c) return out.line("Jira is not set up. Run `roboto jira setup`; after that the worker starts with Roboto.");
  const token = tokenOf(home, env);
  out.line(`site         ${c.site}`);
  out.line(`project      ${c.project}`);
  out.line(`account      ${c.email}`);
  out.line(`token        ${JIRA_TOKEN_VAR}: ${token ? "found" : "NOT FOUND (run `roboto jira setup --new-token`)"}`);
  if (!token) return;
  try {
    const tickets = await new JiraRestClient({ ...c, token, fetch: fetchFn }).listTickets();
    const file = join(resolve(dir), loadConfig(resolve(dir)).backlog);
    const tasks = existsSync(file) ? parseTasks(readFileSync(file, "utf8")) : [];
    out.line(`tickets      ${tickets.length} in Jira for ${tasks.length} backlog tasks. The worker runs with Roboto.`);
  } catch (e) {
    out.line(`jira         ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** One line for `roboto status`: whether the worker will run. */
export function jiraLine(dir: string): string {
  const c = readJiraConfig(dir);
  return c ? `on: ${c.project} at ${c.site} (starts with Roboto, \`roboto jira status\`)` : "off: not set up (`roboto jira setup` turns it on)";
}

/** Turns the worker off and forgets the token. Tickets in Jira stay. */
export function jiraRemove(dir: string, home: string, out: Out): void {
  const f = jiraFile(dir);
  const had = existsSync(f);
  if (had) writeFileSync(f, "");
  saveSecret(home, JIRA_TOKEN_VAR, null);
  out.line(had ? "Jira is off and the token is removed. The tickets in Jira stay. Revoke the token in your Atlassian account if anyone else may have seen it." : "Jira was not set up. Any saved token is removed.");
}

/** Once: a ticket for every task that has none, the rest brought level. Returns false when something failed. */
export async function jiraSync(dir: string, home: string, env: NodeJS.ProcessEnv, now: Date, out: Out, fetchFn: HttpFetch = realFetch): Promise<boolean> {
  const c = readJiraConfig(dir);
  if (!c) throw new UserError("Jira is not set up. Run `roboto jira setup`.");
  const token = tokenOf(home, env);
  if (!token) throw new UserError(`The Jira token is not saved on this machine (${JIRA_TOKEN_VAR}). Run \`roboto jira setup --new-token\`.`);
  const file = join(resolve(dir), loadConfig(resolve(dir)).backlog);
  if (!existsSync(file)) throw new UserError(`No backlog in ${resolve(dir)}.`);
  try {
    const tasks = parseTasks(readFileSync(file, "utf8"));
    const r = await syncOnce({ tasks, client: new JiraRestClient({ ...c, token, fetch: fetchFn }), now });
    out.line(`${tasks.length} tasks: ${r.created} tickets created, ${r.updated} updated, ${r.moved} moved${r.failed.length ? `, ${r.failed.length} failed (${r.failed[0]!.error})` : ""}.`);
    return r.failed.length === 0;
  } catch (e) {
    return asUserError(e);
  }
}

export interface StartWorkerDeps {
  dir: string;
  home: string;
  env: NodeJS.ProcessEnv;
  now: () => Date;
  log: (line: string) => void;
  /** Tests give a fake client; the real one talks to Jira's REST API. */
  client?: JiraClient;
  fetch?: HttpFetch;
  watch?: BacklogSyncOptions["watch"];
  readFile?: BacklogSyncOptions["readFile"];
  debounceMs?: number;
}

/** Starts the Jira worker when Jira is set up and the token is there. Says so in one line either way. Never throws. */
export function startBacklogWorker(d: StartWorkerDeps): Worker | null {
  try {
    const c = readJiraConfig(d.dir);
    if (!c) {
      d.log("  … Jira worker off: not set up (`roboto jira setup` turns it on)");
      return null;
    }
    let client = d.client;
    if (!client) {
      const token = withSecrets(d.env, d.home)[JIRA_TOKEN_VAR];
      if (!token) {
        d.log(`  … Jira worker off: ${JIRA_TOKEN_VAR} not found. Run \`roboto jira setup --new-token\`.`);
        return null;
      }
      client = new JiraRestClient({ ...c, token, fetch: d.fetch ?? realFetch });
    }
    const cfg = loadConfig(resolve(d.dir));
    d.log(`  … Jira worker on: ${c.project} at ${c.site}`);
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
