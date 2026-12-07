import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FakeJira } from "@roboto/backlog-worker";
import { init, STATE_DIR } from "../src/commands.js";
import type { Prompter } from "../src/discord-setup.js";
import { jira, TOKEN } from "./fake-jira-http.js";
import { JIRA_FILE, jiraLine, jiraRemove, jiraSetup, jiraStatus, jiraSync, normalizeSite, readJiraConfig, startBacklogWorker, unblockHelpFor, activeTaskIn } from "../src/jira.js";
import { registerInstance } from "../src/instance.js";
import { loadSecrets, saveSecret } from "../src/secrets.js";

const NOW = new Date("2026-11-29T10:00:00Z");
const FULL = "# Goal\n- [ ] A-1 First\n  body one\n- [ ] A-2 Second\n";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function rig() {
  const root = mkdtempSync(join(tmpdir(), "roboto-jira-"));
  dirs.push(root);
  const dir = join(root, "repo");
  const home = join(root, "home");
  const lines: string[] = [];
  const out = { line: (s = "") => void lines.push(s) };
  mkdirSync(join(dir, ".git"), { recursive: true });
  init(dir, { line: () => undefined });
  writeFileSync(join(dir, "backlog.md"), FULL);
  return { dir, home, out, lines };
}

const prompt = (answers: string[]): Prompter & { ask(q: string): Promise<string> } => ({
  secret: async () => answers.shift() ?? "",
  ask: async () => answers.shift() ?? "",
  choose: async () => 0,
});

const watches = () => {
  const open: { closed: boolean; listener: (e: string) => void }[] = [];
  const watch = (_p: string, listener: (e: string) => void) => {
    const w = { closed: false, listener };
    open.push(w);
    return { close: () => void (w.closed = true) };
  };
  return { open, watch };
};

const SETUP = { site: "acme.atlassian.net", email: "me@acme.com", project: "ROB" };

describe("jira setup, status, remove", () => {
  it("asks, checks the sign-in, and keeps the token out of the config and the output", async () => {
    const r = rig();
    const j = jira();
    await jiraSetup({ dir: r.dir, home: r.home, out: r.out, fetch: j.fetch, prompt: prompt([TOKEN, "https://Acme.atlassian.net/", "me@acme.com"]) });
    expect(readJiraConfig(r.dir)).toEqual(SETUP);
    expect(loadSecrets(r.home).ROBOTO_JIRA_TOKEN).toBe(TOKEN);
    expect(readFileSync(join(r.dir, "roboto.toml"), "utf8")).not.toContain(TOKEN);
    expect(readFileSync(join(r.dir, ".roboto", "jira.json"), "utf8")).not.toContain(TOKEN);
    expect(r.lines.join("\n")).not.toContain(TOKEN);
    expect(r.lines.join("\n")).toContain("signed in as Ricardo");
    expect(r.lines.join("\n")).toContain("the only one");
    expect(r.lines.join("\n")).toContain("starts and stops with Roboto");
  });

  it("a wrong token or project saves nothing", async () => {
    const r = rig();
    await expect(jiraSetup({ dir: r.dir, home: r.home, out: r.out, fetch: jira({ badToken: true }).fetch, ...SETUP, token: TOKEN, prompt: prompt([]) })).rejects.toThrow("does not accept that email and API token");
    await expect(jiraSetup({ dir: r.dir, home: r.home, out: r.out, fetch: jira({ noProject: true }).fetch, ...SETUP, token: TOKEN, prompt: prompt([]) })).rejects.toThrow("project key");
    expect(readJiraConfig(r.dir)).toBeNull();
    expect(loadSecrets(r.home)).toEqual({});
  });

  it("refuses a bad site, email or project key before asking Jira", async () => {
    const r = rig();
    const j = jira();
    const base = { dir: r.dir, home: r.home, out: r.out, fetch: j.fetch, token: TOKEN, prompt: prompt([]) };
    await expect(jiraSetup({ ...base, ...SETUP, site: "not a site" })).rejects.toThrow(/site/);
    await expect(jiraSetup({ ...base, ...SETUP, email: "nope" })).rejects.toThrow(/email/);
    expect(j.calls).toEqual([]);
    await expect(jiraSetup({ ...base, ...SETUP, project: "bad key" })).rejects.toThrow(/project key/);
  });

  it("asks for the token first, and never prints back what was typed", async () => {
    const r = rig();
    const pasted = "ATATT3xF_fake-token=bfe55352";
    const err = await jiraSetup({ dir: r.dir, home: r.home, out: r.out, fetch: jira().fetch, prompt: prompt([TOKEN, pasted]) }).then(() => "", (e: Error) => e.message);
    expect(err).toContain("looks like the API token");
    expect(err).not.toContain("ATATT3xF");
    expect(r.lines.join("\n")).not.toContain("ATATT3xF");
    expect(readJiraConfig(r.dir)).toBeNull();
    const bad = await jiraSetup({ dir: r.dir, home: r.home, out: r.out, fetch: jira().fetch, site: "acme", email: pasted, token: TOKEN, prompt: prompt([]) }).then(() => "", (e: Error) => e.message);
    expect(bad).not.toContain("ATATT3xF");
    expect(readJiraConfig(r.dir)).toBeNull();
  });

  it("an email answer left empty takes the git email", async () => {
    const r = rig();
    await jiraSetup({ dir: r.dir, home: r.home, out: r.out, fetch: jira().fetch, defaultEmail: "me@acme.com", prompt: prompt([TOKEN, "acme", ""]) });
    expect(readJiraConfig(r.dir)).toEqual(SETUP);
  });

  it("with several projects it lists them and takes the one picked; with none it says so", async () => {
    const r = rig();
    const j = jira({ projects: [{ key: "AAA", name: "Alpha" }, { key: "ROB", name: "Roboto" }] });
    const asked: string[][] = [];
    await jiraSetup({ dir: r.dir, home: r.home, out: r.out, fetch: j.fetch, site: "acme", email: "me@acme.com", token: TOKEN, prompt: { secret: async () => "", choose: async (_q, o) => (asked.push([...o]), 1) } });
    expect(asked).toEqual([["Alpha (AAA)", "Roboto (ROB)"]]);
    expect(readJiraConfig(r.dir)?.project).toBe("ROB");
    const r2 = rig();
    await expect(jiraSetup({ dir: r2.dir, home: r2.home, out: r2.out, fetch: jira({ projects: [] }).fetch, site: "acme", email: "me@acme.com", token: TOKEN, prompt: prompt([]) })).rejects.toThrow("no Jira projects");
  });

  it("without a terminal and without flags it says which flags to pass", async () => {
    const r = rig();
    await expect(jiraSetup({ dir: r.dir, home: r.home, out: r.out, fetch: jira().fetch, prompt: { secret: async () => TOKEN, choose: async () => 0 } })).rejects.toThrow("--site");
  });

  it("a saved token is reused", async () => {
    const r = rig();
    saveSecret(r.home, "ROBOTO_JIRA_TOKEN", TOKEN);
    await jiraSetup({ dir: r.dir, home: r.home, out: r.out, fetch: jira().fetch, ...SETUP, prompt: { secret: async () => { throw new Error("should not ask"); }, choose: async () => 0 } });
    expect(r.lines.join("\n")).toContain("Using the token saved");
  });

  it("normalizes sites", () => {
    expect(normalizeSite("https://Acme.atlassian.net/jira/x")).toBe("acme.atlassian.net");
    expect(normalizeSite("acme")).toBe("acme.atlassian.net");
    expect(normalizeSite("jira.example.com")).toBe("jira.example.com");
  });

  it("status reports the token without showing it, counts tickets, and remove forgets it", async () => {
    const r = rig();
    const j = jira();
    await jiraStatus(r.dir, r.home, {}, r.out, j.fetch);
    expect(r.lines.at(-1)).toMatch(/not set up/);
    expect(jiraLine(r.dir)).toMatch(/^off: not set up/);
    await jiraSetup({ dir: r.dir, home: r.home, out: r.out, fetch: j.fetch, ...SETUP, token: TOKEN, prompt: prompt([]) });
    expect(await jiraSync(r.dir, r.home, {}, NOW, r.out, j.fetch)).toBe(true);
    expect(r.lines.join("\n")).toContain("2 tasks: 2 tickets created");
    r.lines.length = 0;
    await jiraStatus(r.dir, r.home, {}, r.out, j.fetch);
    expect(r.lines.join("\n")).toMatch(/ROB[\s\S]*found[\s\S]*2 in Jira for 2 backlog tasks/);
    expect(r.lines.join("\n")).not.toContain(TOKEN);
    expect(jiraLine(r.dir)).toMatch(/^on: ROB at acme.atlassian.net/);
    jiraRemove(r.dir, r.home, r.out);
    expect(loadSecrets(r.home).ROBOTO_JIRA_TOKEN).toBeUndefined();
    expect(readJiraConfig(r.dir)).toBeNull();
  });

  it("remove deletes jira.json, leaves jiraLine off, and a second remove says it was not set up", async () => {
    const r = rig();
    await jiraSetup({ dir: r.dir, home: r.home, out: r.out, fetch: jira().fetch, ...SETUP, token: TOKEN, prompt: prompt([]) });
    const f = join(r.dir, STATE_DIR, JIRA_FILE);
    expect(existsSync(f)).toBe(true);
    jiraRemove(r.dir, r.home, r.out);
    expect(existsSync(f)).toBe(false);
    expect(loadSecrets(r.home).ROBOTO_JIRA_TOKEN).toBeUndefined();
    expect(readJiraConfig(r.dir)).toBeNull();
    expect(jiraLine(r.dir)).toMatch(/^off/);
    r.lines.length = 0;
    jiraRemove(r.dir, r.home, r.out);
    expect(r.lines.join("\n")).toContain("Jira was not set up");
  });

  it("remove in a folder that is not a workspace fails and keeps the saved token", () => {
    const r = rig();
    const empty = mkdtempSync(join(tmpdir(), "roboto-jira-empty-"));
    dirs.push(empty);
    saveSecret(r.home, "ROBOTO_JIRA_TOKEN", TOKEN);
    expect(() => jiraRemove(empty, r.home, r.out)).toThrow("no roboto.toml");
    expect(loadSecrets(r.home).ROBOTO_JIRA_TOKEN).toBe(TOKEN);
    expect(r.lines).toEqual([]);
  });

  it("remove still works where jira.json is left but roboto.toml is gone", async () => {
    const r = rig();
    await jiraSetup({ dir: r.dir, home: r.home, out: r.out, fetch: jira().fetch, ...SETUP, token: TOKEN, prompt: prompt([]) });
    rmSync(join(r.dir, "roboto.toml"));
    jiraRemove(r.dir, r.home, r.out);
    expect(existsSync(join(r.dir, STATE_DIR, JIRA_FILE))).toBe(false);
    expect(loadSecrets(r.home).ROBOTO_JIRA_TOKEN).toBeUndefined();
  });

  it("sync before setup, or with the token gone, says what to do", async () => {
    const r = rig();
    await expect(jiraSync(r.dir, r.home, {}, NOW, r.out, jira().fetch)).rejects.toThrow("roboto jira setup");
    await jiraSetup({ dir: r.dir, home: r.home, out: r.out, fetch: jira().fetch, ...SETUP, token: TOKEN, prompt: prompt([]) });
    saveSecret(r.home, "ROBOTO_JIRA_TOKEN", null);
    await expect(jiraSync(r.dir, r.home, {}, NOW, r.out, jira().fetch)).rejects.toThrow("token is not saved");
  });
});

describe("startBacklogWorker", () => {
  const base = (r: ReturnType<typeof rig>) => ({ dir: r.dir, home: r.home, env: {}, now: () => NOW, log: (l: string) => void r.lines.push(l) });

  it("says it is off, in one line, when Jira is not set up", () => {
    const r = rig();
    expect(startBacklogWorker({ ...base(r), client: new FakeJira() })).toBeNull();
    expect(r.lines).toEqual(["  … Jira worker off: not set up (`roboto jira setup` turns it on)"]);
  });

  it("returns null with one line when the token is missing, and does not throw", async () => {
    const r = rig();
    await jiraSetup({ dir: r.dir, home: r.home, out: r.out, fetch: jira().fetch, ...SETUP, token: TOKEN, prompt: prompt([]) });
    saveSecret(r.home, "ROBOTO_JIRA_TOKEN", null);
    r.lines.length = 0;
    expect(startBacklogWorker(base(r))).toBeNull();
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatch(/ROBOTO_JIRA_TOKEN/);
  });

  it("syncs a ticket per task on start and closes the watch on stop", async () => {
    const r = rig();
    await jiraSetup({ dir: r.dir, home: r.home, out: r.out, fetch: jira().fetch, ...SETUP, token: TOKEN, prompt: prompt([]) });
    const client = new FakeJira();
    const w = watches();
    const worker = startBacklogWorker({ ...base(r), client, watch: w.watch })!;
    expect(worker).not.toBeNull();
    expect(r.lines.some((l) => l.includes("Jira worker on: ROB at acme.atlassian.net"))).toBe(true);
    await worker.idle();
    expect(client.calls.filter((c) => c.op === "create")).toHaveLength(2);
    expect(w.open.filter((x) => !x.closed)).toHaveLength(1);
    worker.stop();
    expect(w.open.every((x) => x.closed)).toBe(true);
  });
});

describe("unblockHelpFor and activeTaskIn (KAN-54)", () => {
  const decision = { id: "d1", task: "A-2", question: "Widen the guard?", options: [{ key: "1", label: "Widen scope", action: { type: "skip" } }, { key: "2", label: "Skip", action: { type: "skip" } }], allowOther: true, status: "open", createdAt: NOW.toISOString() };

  it("gives the question, command and options of the task's open decision, and undefined without one", () => {
    const { dir } = rig();
    expect(unblockHelpFor(dir, "A-2")).toBeUndefined();
    mkdirSync(join(dir, ".roboto", "decisions"), { recursive: true });
    writeFileSync(join(dir, ".roboto", "decisions", "d1.json"), JSON.stringify(decision));
    const h = unblockHelpFor(dir, "A-2")!;
    expect(h).toContain("Widen the guard?");
    expect(h).toContain("roboto decide d1");
    expect(h).toContain("1. Widen scope; 2. Skip");
    expect(unblockHelpFor(dir, "A-1")).toBeUndefined();
  });

  it("reads the active task from the instance registry", () => {
    const { dir, home } = rig();
    expect(activeTaskIn(home, dir)).toBeUndefined();
    registerInstance(home, { path: dir, pid: 1, started: NOW.toISOString(), heartbeat: NOW.toISOString(), task: "A-1" });
    expect(activeTaskIn(home, dir)).toBe("A-1");
    registerInstance(home, { path: dir, pid: 1, started: NOW.toISOString(), heartbeat: NOW.toISOString(), task: "" });
    expect(activeTaskIn(home, dir)).toBeUndefined();
    expect(activeTaskIn(home, join(dir, "other"))).toBeUndefined();
  });
});
