import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { writeFileAtomic } from "./store.js";
import { join, resolve } from "node:path";
import { JiraError, JiraRestClient, parseTasks, syncOnce, type HttpFetch, type JiraClient, type Worker } from "@roboto/backlog-worker";
import { listOpen } from "./decisions.js";
import { readInstances } from "./instance.js";
import { startBacklogSync, type BacklogSyncOptions } from "./backlog-watch.js";
import { STATE_DIR, UserError, loadConfig, requireConfigFile, type Out } from "./commands.js";
import type { Prompter } from "./discord-setup.js";
import { loadSecrets, saveSecret, withSecrets } from "./secrets.js";
import { timedFetch } from "./timed-fetch.js";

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
  writeFileAtomic(jiraFile(dir), JSON.stringify(c, null, 2) + "\n");
}

/** Jira Cloud pushes changes only to a public web address (webhooks), which a laptop does not have, and has no socket to listen on. So Roboto asks, once a minute: one search call. */
export const JIRA_POLL_MS = 60_000;

const realFetch: HttpFetch = timedFetch();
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
  /** The git email, offered as the default so Enter is enough. */
  defaultEmail?: string;
  /** Skip the questions that have an answer already. */
  site?: string;
  email?: string;
  project?: string;
  token?: string;
  newToken?: boolean;
}

/** An Atlassian API token, as opposed to a site name or an email: long, with `_` or `=` that no site name has. */
const looksLikeToken = (v: string): boolean => /^ATATT/i.test(v.trim()) || (v.trim().length > 40 && /[_=]/.test(v));

export async function jiraSetup(d: JiraSetupDeps): Promise<void> {
  const dir = resolve(d.dir);
  loadConfig(dir); // fails early, in words, when this is not a Roboto project
  const say = (s = "") => d.out.line(s);
  const ask = async (q: string, given: string | undefined, fallback?: string): Promise<string> => {
    if (given !== undefined) return given.trim();
    if (!d.prompt.ask) throw new UserError("I cannot ask questions here. Pass --site, --email and --project.");
    const a = (await d.prompt.ask(fallback ? `${q} [${fallback}] ` : q)).trim();
    return a || fallback || "";
  };
  const before = readJiraConfig(dir);
  const saved = d.newToken ? undefined : loadSecrets(d.home)[JIRA_TOKEN_VAR];

  say("Connect Roboto's Jira worker. It keeps one Jira ticket for every backlog task. The token is kept in a private file, never in the repository.");
  if (!saved && d.token === undefined) say(`\nNo token yet: create one (any Jira plan, free included) at ${TOKEN_PAGE}  →  Create API token.\n`);
  // The token comes first: pasting it is the one thing that must go right. Everything else has a default or a list to pick from.
  if (saved && d.token === undefined) say("Using the token saved on this machine (`--new-token` to enter another).");
  const token = (d.token ?? saved ?? (await d.prompt.secret("Paste your API token (it is not shown): "))).trim();
  if (!token) throw new UserError("No token given.");

  // A token pasted at a later question is refused, never printed back. A blank answer (a stray Enter after the paste) is asked again.
  const need = async (q: string, given: string | undefined, valid: (v: string) => boolean, bad: string, fallback?: string): Promise<string> => {
    if (given !== undefined) {
      if (!valid(given)) throw new UserError(bad);
      return given;
    }
    for (let tries = 0; tries < 4; tries++) {
      const a = await ask(q, undefined, fallback);
      if (a === "") continue;
      if (looksLikeToken(a)) throw new UserError("That looks like the API token, which was already asked for first. Run `roboto jira setup --new-token` to paste a new one, and revoke the one you just pasted.");
      if (valid(a)) return a;
      say(`${bad} (I read ${a.length} characters.) Try again.`);
    }
    throw new UserError(`${bad} Giving up after four tries.`);
  };
  say(`✓ token received (${token.length} characters).`);
  const site = normalizeSite(
    await need("Your Jira site (for example mycompany.atlassian.net, or just mycompany): ", d.site ?? before?.site, (v) => SITE.test(normalizeSite(v)), "That is not a site name like mycompany.atlassian.net."),
  );
  const email = await need("The email of your Atlassian account: ", d.email ?? before?.email, (v) => EMAIL.test(v), "That is not an email address.", d.defaultEmail);

  const client = (project: string) => new JiraRestClient({ site, email, token, project, fetch: d.fetch ?? realFetch });
  let who: string;
  try {
    who = await client("X").whoami();
  } catch (e) {
    return asUserError(e);
  }
  say(`✓ signed in as ${who}.`);

  let project = (d.project ?? before?.project)?.toUpperCase();
  if (project === undefined) {
    let list: { key: string; name: string }[];
    try {
      list = await client("X").projects();
    } catch (e) {
      return asUserError(e);
    }
    if (list.length === 0) throw new UserError("This account can see no Jira projects. Create one in Jira first, or ask for access.");
    if (list.length === 1) {
      project = list[0]!.key;
      say(`✓ project: ${list[0]!.name} (${project}), the only one.`);
    } else {
      const i = await d.prompt.choose("Which project should hold Roboto's tickets?", list.map((p) => `${p.name} (${p.key})`));
      project = list[i]!.key;
    }
  }
  if (!PROJECT.test(project)) throw new UserError("That is not a Jira project key. It is the short code before the dash in a ticket, like PROJ in PROJ-12.");
  let found;
  try {
    found = await client(project).check();
  } catch (e) {
    return asUserError(e);
  }
  say(`✓ project "${found.project}" (${project}) found.`);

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
  if (!had) requireConfigFile(resolve(dir)); // the token serves every project on the machine: a wrong folder must not delete it
  if (had) rmSync(f, { force: true });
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
  /** How often to look at Jira for new or changed tickets. Default 60 s; 0 turns the poll off. */
  pollMs?: number;
}

/** How a person unblocks a task: the question and numbered options of its open decision, if there is one. */
export function unblockHelpFor(dir: string, taskKey: string): string | undefined {
  const d = listOpen(dir).find((x) => x.task === taskKey);
  if (!d) return undefined;
  const options = d.options.map((o) => `${o.key}. ${o.label}`).join("; ");
  return `Roboto asks: ${d.question} Answer with \`roboto decide ${d.id} <number>\` (or a message instead of a number). Options: ${options}.`;
}

/** The task Roboto is working on in this folder, from the instance registry; undefined when none. */
export function activeTaskIn(home: string, dir: string): string | undefined {
  const here = resolve(dir);
  return readInstances(home).find((e) => resolve(e.path) === here)?.task || undefined;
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
    const pollMs = d.pollMs ?? JIRA_POLL_MS;
    d.log(`  … Jira worker on: ${c.project} at ${c.site}${pollMs > 0 ? `, looks for new tickets every ${Math.round(pollMs / 1000)} s` : ""}`);
    return startBacklogSync({
      backlogPath: join(resolve(d.dir), cfg.backlog),
      client,
      jiraProject: c.project,
      now: d.now,
      debounceMs: d.debounceMs,
      pollMs,
      activeTask: () => activeTaskIn(d.home, d.dir),
      unblockHelp: (key) => unblockHelpFor(resolve(d.dir), key),
      watch: d.watch,
      readFile: d.readFile ?? ((p) => Promise.resolve(existsSync(p) ? readFileSync(p, "utf8") : "")),
      onSync: (r) => {
        if ("error" in r) d.log(`  … Jira sync failed: ${r.error}`);
        else if (r.created || r.updated || r.moved || r.imported || r.failed.length) d.log(`  … Jira synced (${JSON.stringify(r)})`); // a pass that changed nothing says nothing
      },
    });
  } catch (e) {
    d.log(`  … Jira worker off: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}
