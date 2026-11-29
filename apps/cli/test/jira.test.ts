import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FakeJira } from "@roboto/backlog-worker";
import { init } from "../src/commands.js";
import type { Prompter } from "../src/discord-setup.js";
import { httpCallTool, jiraRemove, jiraSetup, jiraStatus, readJiraConfig, startBacklogWorker } from "../src/jira.js";
import { loadSecrets, saveSecret } from "../src/secrets.js";

const NOW = new Date("2026-11-29T10:00:00Z");
const TOKEN = "atl-SECRET-token-value";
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

describe("jira setup, status, remove", () => {
  it("writes the config and the secret, and the token is not in roboto.toml or the config", async () => {
    const r = rig();
    await jiraSetup({ dir: r.dir, home: r.home, out: r.out, prompt: prompt(["acme.atlassian.net", "PROJ", TOKEN]) });
    expect(readJiraConfig(r.dir)).toEqual({ site: "acme.atlassian.net", project: "PROJ" });
    expect(loadSecrets(r.home).ATLASSIAN_TOKEN).toBe(TOKEN);
    expect(readFileSync(join(r.dir, "roboto.toml"), "utf8")).not.toContain(TOKEN);
    expect(readFileSync(join(r.dir, ".roboto", "jira.json"), "utf8")).not.toContain(TOKEN);
    expect(r.lines.join("\n")).not.toContain(TOKEN);
  });

  it("refuses a bad site or project key", async () => {
    const r = rig();
    await expect(jiraSetup({ dir: r.dir, home: r.home, out: r.out, prompt: prompt(["not a site", "PROJ", TOKEN]) })).rejects.toThrow(/site/);
    await expect(jiraSetup({ dir: r.dir, home: r.home, out: r.out, prompt: prompt(["a.atlassian.net", "bad key", TOKEN]) })).rejects.toThrow(/project key/);
    expect(readJiraConfig(r.dir)).toBeNull();
  });

  it("status reports the token without showing it, and remove forgets it", async () => {
    const r = rig();
    jiraStatus(r.dir, r.home, {}, r.out);
    expect(r.lines.at(-1)).toMatch(/not set up/);
    await jiraSetup({ dir: r.dir, home: r.home, out: r.out, site: "acme.atlassian.net", project: "PROJ", token: TOKEN, prompt: prompt([]) });
    r.lines.length = 0;
    jiraStatus(r.dir, r.home, {}, r.out);
    expect(r.lines.join("\n")).toMatch(/PROJ[\s\S]*found/);
    expect(r.lines.join("\n")).not.toContain(TOKEN);
    jiraRemove(r.dir, r.home, r.out);
    expect(loadSecrets(r.home).ATLASSIAN_TOKEN).toBeUndefined();
    expect(readJiraConfig(r.dir)).toBeNull();
  });
});

describe("startBacklogWorker", () => {
  const base = (r: ReturnType<typeof rig>) => ({ dir: r.dir, home: r.home, env: {}, now: () => NOW, log: (l: string) => void r.lines.push(l) });

  it("does nothing when Jira is not set up", () => {
    const r = rig();
    expect(startBacklogWorker({ ...base(r), client: new FakeJira() })).toBeNull();
    expect(r.lines).toEqual([]);
  });

  it("returns null with one line when the token is missing, and does not throw", async () => {
    const r = rig();
    await jiraSetup({ dir: r.dir, home: r.home, out: r.out, site: "acme.atlassian.net", project: "PROJ", token: TOKEN, prompt: prompt([]) });
    saveSecret(r.home, "ATLASSIAN_TOKEN", null);
    r.lines.length = 0;
    expect(startBacklogWorker(base(r))).toBeNull();
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatch(/ATLASSIAN_TOKEN/);
  });

  it("syncs a ticket per task on start and closes the watch on stop", async () => {
    const r = rig();
    await jiraSetup({ dir: r.dir, home: r.home, out: r.out, site: "acme.atlassian.net", project: "PROJ", token: TOKEN, prompt: prompt([]) });
    const client = new FakeJira();
    const w = watches();
    const worker = startBacklogWorker({ ...base(r), client, watch: w.watch })!;
    expect(worker).not.toBeNull();
    await worker.idle();
    expect(client.calls.filter((c) => c.op === "create")).toHaveLength(2);
    expect(w.open.filter((x) => !x.closed)).toHaveLength(1);
    worker.stop();
    expect(w.open.every((x) => x.closed)).toBe(true);
  });
});

describe("httpCallTool", () => {
  it("initializes once, sends the token as a bearer header, and returns tool text", async () => {
    const seen: { auth: string | undefined; method: string; args?: Record<string, unknown> }[] = [];
    const fetchFn = (async (_u: string, init: { headers: Record<string, string>; body?: string }) => {
      const b = JSON.parse(init.body ?? "{}") as { method: string; params?: { arguments?: Record<string, unknown> } };
      seen.push({ auth: init.headers.authorization, method: b.method, args: b.params?.arguments });
      const result = b.method === "tools/call" ? { content: [{ type: "text", text: '{"ok":true}' }] } : {};
      const text = `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result })}\n\n`;
      return { ok: true, status: 200, headers: { get: () => "s1" }, text: async () => text, json: async () => ({}) };
    }) as never;
    const call = httpCallTool("acme.atlassian.net", TOKEN, fetchFn);
    await call("a", { x: 1 });
    await call("b", {});
    expect(seen.map((s) => s.method)).toEqual(["initialize", "notifications/initialized", "tools/call", "tools/call"]);
    expect(seen.every((s) => s.auth === `Bearer ${TOKEN}`)).toBe(true);
    expect(seen[2]!.args).toEqual({ cloudId: "acme.atlassian.net", x: 1 });
  });
});
