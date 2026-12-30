import { describe, expect, it } from "vitest";
import { BLOCKED_LABEL, JiraError, JiraRestClient, MAX_PROJECT_PAGES, adfText, toAdf, type HttpFetch } from "../src/rest-client.js";
import { syncOnce } from "../src/sync.js";
import type { BacklogTask } from "../src/plan.js";

const TOKEN = "ATATT-secret-token";
type Cat = "new" | "indeterminate" | "done";
interface Issue { key: string; summary: string; description: unknown; labels: string[]; status: string; cat: Cat }

/** A small Jira Cloud: the endpoints the client uses, a three-step workflow, optionally with a Blocked status. */
function jira(o: { blockedStatus?: boolean; status?: number; noInProgress?: boolean } = {}) {
  const issues: Issue[] = [];
  const calls: { method: string; path: string; body?: any; auth?: string }[] = [];
  const comments: { key: string; body: string }[] = [];
  let n = 0;
  const steps: { name: string; cat: Cat }[] = [{ name: "To Do", cat: "new" }, ...(o.noInProgress ? [] : [{ name: "In Progress", cat: "indeterminate" as Cat }]), { name: "Done", cat: "done" }, ...(o.blockedStatus ? [{ name: "Blocked", cat: "indeterminate" as Cat }] : [])];
  const raw = (i: Issue) => ({ key: i.key, fields: { summary: i.summary, description: i.description, labels: i.labels, status: { name: i.status, statusCategory: { key: i.cat } } } });
  const fetch: HttpFetch = async (url, init) => {
    const path = url.replace("https://acme.atlassian.net", "");
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method, path, body, auth: init.headers.authorization });
    const ok = (v?: unknown) => ({ ok: true, status: v === undefined ? 204 : 200, text: async () => (v === undefined ? "" : JSON.stringify(v)), json: async () => v });
    if (o.status) return { ok: false, status: o.status, text: async () => `secret ${TOKEN}`, json: async () => ({}) };
    const p = path.split("?")[0]!;
    if (p === "/rest/api/3/myself") return ok({ displayName: "Ricardo" });
    if (p === "/rest/api/3/project/ROB") return ok({ name: "Roboto", issueTypes: [{ id: "1", name: "Epic", hierarchyLevel: 1 }, { id: "2", name: "Tarefa", hierarchyLevel: 0 }] });
    if (p === "/rest/api/3/search/jql") {
      const all = issues.filter((i) => i.labels.includes("roboto"));
      const from = body.nextPageToken ? Number(body.nextPageToken) : 0;
      const page = all.slice(from, from + 2);
      return ok({ issues: page.map(raw), ...(from + 2 < all.length ? { nextPageToken: String(from + 2) } : {}) });
    }
    if (p === "/rest/api/3/issue" && init.method === "POST") {
      const i: Issue = { key: `ROB-${++n}`, summary: body.fields.summary, description: body.fields.description ?? null, labels: body.fields.labels, status: "To Do", cat: "new" };
      issues.push(i);
      return ok({ key: i.key });
    }
    const cm = /^\/rest\/api\/3\/issue\/([A-Z]+-\d+)\/comment$/.exec(p);
    if (cm && init.method === "POST") { comments.push({ key: cm[1]!, body: adfText(body.body) }); return ok({}); }
    const m = /^\/rest\/api\/3\/issue\/([A-Z]+-\d+)(\/transitions)?$/.exec(p);
    if (!m) return { ok: false, status: 404, text: async () => "", json: async () => ({}) };
    const i = issues.find((x) => x.key === m[1]);
    if (!i) return { ok: false, status: 404, text: async () => "", json: async () => ({}) };
    if (m[2] && init.method === "GET") return ok({ transitions: steps.filter((s) => s.name !== i.status).map((s) => ({ id: s.name, name: s.name, to: { name: s.name, statusCategory: { key: s.cat } } })) });
    if (m[2]) { const s = steps.find((x) => x.name === body.transition.id)!; i.status = s.name; i.cat = s.cat; return ok(); }
    if (init.method === "GET") return ok(raw(i));
    if (body.fields?.labels) i.labels = body.fields.labels;
    if (body.fields?.summary !== undefined) i.summary = body.fields.summary;
    if (body.fields && "description" in body.fields) i.description = body.fields.description;
    for (const l of body.update?.labels ?? []) { if (l.add) i.labels.push(l.add); if (l.remove) i.labels = i.labels.filter((x) => x !== l.remove); }
    return ok();
  };
  return { fetch, issues, calls, comments };
}

const client = (j: ReturnType<typeof jira>) => new JiraRestClient({ site: "acme.atlassian.net", email: "me@acme.com", token: TOKEN, project: "ROB", fetch: j.fetch });
const task = (key: string, status: BacklogTask["status"], title = `Title ${key}`, body = ""): BacklogTask => ({ key, title, status, body });
const NEW = { summary: "A", description: "line one\nline two", labels: ["roboto", "roboto-task:A1"], status: "todo" as const };

describe("jira rest client", () => {
  it("signs in with email and token (basic auth) and checks the user and project", async () => {
    const j = jira();
    expect(await client(j).check()).toEqual({ user: "Ricardo", project: "Roboto" });
    expect(j.calls[0]!.auth).toBe(`Basic ${Buffer.from(`me@acme.com:${TOKEN}`).toString("base64")}`);
  });

  it("creates a ticket with the labels and a document description, and reads it back as plain text", async () => {
    const j = jira();
    const c = client(j);
    const t = await c.createTicket(NEW);
    expect(t.id).toBe("ROB-1");
    expect(j.calls.at(-1)!.body.fields).toMatchObject({ project: { key: "ROB" }, issuetype: { id: "2" }, labels: NEW.labels });
    expect(await c.listTickets()).toEqual([{ id: "ROB-1", summary: "A", description: "line one\nline two", labels: NEW.labels, status: "todo" }]);
  });

  it("creates a ticket already in its state, and pages through a long list", async () => {
    const j = jira();
    const c = client(j);
    await c.createTicket({ ...NEW, status: "done" });
    for (const k of ["B", "C", "D"]) await c.createTicket({ ...NEW, summary: k, labels: ["roboto", `roboto-task:${k}`] });
    const all = await c.listTickets();
    expect(all).toHaveLength(4);
    expect(all[0]!.status).toBe("done");
    expect(j.calls.filter((x) => x.path === "/rest/api/3/search/jql")).toHaveLength(2);
  });

  it("only lists tickets that carry the roboto label", async () => {
    const j = jira();
    j.issues.push({ key: "ROB-9", summary: "mine", description: null, labels: [], status: "To Do", cat: "new" });
    expect(await client(j).listTickets()).toEqual([]);
    expect(j.calls[0]!.body.jql).toContain('labels = "roboto"');
  });

  it("updates the summary and description, and clears a description", async () => {
    const j = jira();
    const c = client(j);
    await c.createTicket(NEW);
    await c.updateTicket("ROB-1", { summary: "New", description: "" });
    expect(j.issues[0]).toMatchObject({ summary: "New", description: null });
  });

  it("moves a ticket through the workflow by status category", async () => {
    const j = jira();
    const c = client(j);
    await c.createTicket(NEW);
    await c.transition("ROB-1", "in_progress");
    expect(j.issues[0]!.status).toBe("In Progress");
    await c.transition("ROB-1", "done");
    expect(j.issues[0]!.status).toBe("Done");
    await c.transition("ROB-1", "todo");
    expect(j.issues[0]!.status).toBe("To Do");
  });

  it("blocked uses a Blocked status when the workflow has one", async () => {
    const j = jira({ blockedStatus: true });
    const c = client(j);
    await c.createTicket(NEW);
    await c.transition("ROB-1", "blocked");
    expect(j.issues[0]!.status).toBe("Blocked");
    expect((await c.listTickets())[0]!.status).toBe("blocked");
    await c.transition("ROB-1", "todo");
    expect((await c.listTickets())[0]!.status).toBe("todo");
  });

  it("moves a ticket to In Progress, matching the step name without regard to case", async () => {
    const j = jira();
    const c = client(j);
    await c.createTicket(NEW);
    j.issues[0]!.status = "To Do";
    await c.transition("ROB-1", "in_progress");
    expect(j.issues[0]!.status).toBe("In Progress");
    expect(j.calls.filter((x) => x.method === "POST" && x.path.endsWith("/transitions"))).toHaveLength(1);
  });

  it("matches a differently-cased step name such as IN PROGRESS", async () => {
    const j = jira();
    const c = client(j);
    await c.createTicket(NEW);
    const real = j.fetch;
    const loud: HttpFetch = async (url, init) => {
      const r = await real(url, init);
      if (!url.endsWith("/transitions") || init.method !== "GET") return r;
      const v = (await r.json()) as { transitions: { id: string; to: { name: string } }[] };
      for (const t of v.transitions) t.to.name = t.to.name.toUpperCase();
      return { ...r, text: async () => JSON.stringify(v), json: async () => v };
    };
    await new JiraRestClient({ site: "acme.atlassian.net", email: "me@acme.com", token: TOKEN, project: "ROB", fetch: loud }).transition("ROB-1", "in_progress");
    expect(j.issues[0]!.status).toBe("In Progress");
  });

  it("does nothing when the ticket is already In Progress", async () => {
    const j = jira();
    const c = client(j);
    await c.createTicket(NEW);
    await c.transition("ROB-1", "in_progress");
    const before = j.calls.length;
    await c.transition("ROB-1", "in_progress");
    expect(j.calls.slice(before).filter((x) => x.method === "POST")).toEqual([]);
    expect(j.issues[0]!.status).toBe("In Progress");
  });

  it("quietly skips a workflow that has no In Progress step", async () => {
    const j = jira({ noInProgress: true });
    const c = client(j);
    await c.createTicket(NEW);
    await expect(c.transition("ROB-1", "in_progress")).resolves.toBeUndefined();
    expect(j.issues[0]!.status).toBe("To Do");
    expect(j.calls.filter((x) => x.method === "POST" && x.path.endsWith("/transitions"))).toEqual([]);
  });

  it("blocked falls back to a label when there is no Blocked status, and the label comes off again", async () => {
    const j = jira();
    const c = client(j);
    await c.createTicket(NEW);
    await c.transition("ROB-1", "blocked");
    expect(j.issues[0]!.labels).toContain(BLOCKED_LABEL);
    expect((await c.listTickets())[0]!.status).toBe("blocked");
    await c.transition("ROB-1", "blocked");
    expect(j.issues[0]!.labels.filter((l) => l === BLOCKED_LABEL)).toHaveLength(1);
    await c.transition("ROB-1", "todo");
    expect(j.issues[0]!.labels).not.toContain(BLOCKED_LABEL);
    expect((await c.listTickets())[0]!.status).toBe("todo");
  });

  it("errors say what happened and never carry the token or Jira's reply", async () => {
    for (const [status, text] of [[401, "does not accept"], [403, "may not"], [404, "could not find"], [500, "answered 500"]] as const) {
      const err = await client(jira({ status })).listTickets().then(() => "", (e: Error) => e.message);
      expect(err).toContain(text);
      expect(err).not.toContain(TOKEN);
    }
    const down: HttpFetch = async () => { throw new Error(`boom ${TOKEN}`); };
    const err = await new JiraRestClient({ site: "acme.atlassian.net", email: "a@b.c", token: TOKEN, project: "ROB", fetch: down }).listTickets().then(() => "", (e: Error) => e.message);
    expect(err).toContain("could not reach");
    expect(err).not.toContain(TOKEN);
  });

  describe("listing projects", () => {
    function paged(reply: (n: number) => unknown) {
      const urls: string[] = [];
      const fetch: HttpFetch = async (url) => {
        urls.push(url);
        const v = reply(urls.length - 1);
        return { ok: true, status: 200, text: async () => JSON.stringify(v), json: async () => v };
      };
      const c = new JiraRestClient({ site: "acme.atlassian.net", email: "me@acme.com", token: TOKEN, project: "ROB", fetch });
      const startAts = () => urls.map((u) => Number(new URL(u).searchParams.get("startAt")));
      return { c, urls, startAts };
    }

    it("returns every page in order, moving startAt by what was received", async () => {
      const pages = [
        { values: [{ key: "A", name: "Alpha" }, { name: "no key" }, { key: "B" }], isLast: false },
        { values: [{ key: "C", name: "Gamma" }], isLast: true },
      ];
      const p = paged((n) => pages[n]);
      expect(await p.c.projects()).toEqual([{ key: "A", name: "Alpha" }, { key: "B", name: "B" }, { key: "C", name: "Gamma" }]);
      expect(p.startAts()).toEqual([0, 3]);
    });

    it("ends on an empty page when the reply does not say isLast", async () => {
      const p = paged((n) => (n === 0 ? { values: [{ key: "A", name: "Alpha" }] } : { values: [] }));
      expect(await p.c.projects()).toEqual([{ key: "A", name: "Alpha" }]);
      expect(p.urls).toHaveLength(2);
    });

    it("stops at the page limit when the server never ends", async () => {
      const p = paged((n) => ({ values: [{ key: `P${n}` }], isLast: false }));
      expect(await p.c.projects()).toHaveLength(MAX_PROJECT_PAGES);
      expect(p.urls).toHaveLength(MAX_PROJECT_PAGES);
    });
  });

  describe("odd Jira answers", () => {
    const reply = (status: number, text: string): HttpFetch => async () => ({ ok: status >= 200 && status < 300, status, text: async () => text, json: async () => { throw new SyntaxError("no json"); } });
    const odd = (f: HttpFetch) => new JiraRestClient({ site: "acme.atlassian.net", email: "me@acme.com", token: TOKEN, project: "ROB", fetch: f });
    const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as Error);

    it("an empty 204 body is no content, not an error", async () => {
      await expect(odd(reply(204, "")).updateTicket("ROB-1", { summary: "x" })).resolves.toBeUndefined();
    });

    it("a 200 with an HTML login page gives a clear JiraError, not a SyntaxError", async () => {
      const e = await failure(odd(reply(200, "<html><body>Log in to continue</body></html>")).whoami());
      expect(e).toBeInstanceOf(JiraError);
      expect(e).not.toBeInstanceOf(SyntaxError);
      expect(e!.message).toContain("not with JSON");
      expect(e!.message).not.toContain("<html>");
      expect(e!.message).not.toContain(TOKEN);
    });

    it("a 401 tells the owner the email and token are not accepted", async () => {
      const e = await failure(odd(reply(401, "<html>Unauthorized</html>")).whoami());
      expect(e).toBeInstanceOf(JiraError);
      expect(e!.message).toContain("email and API token");
    });

    it("a 429 says Jira is rate limiting", async () => {
      const e = await failure(odd(reply(429, "")).listTickets());
      expect(e).toBeInstanceOf(JiraError);
      expect(e!.message).toContain("rate limited");
    });
  });

  it("replaces labels and adds a comment", async () => {
    const j = jira();
    const c = client(j);
    await c.createTicket(NEW);
    await c.setLabels("ROB-1", ["roboto", "roboto-task:A1", "extra"]);
    expect(j.issues[0]!.labels).toEqual(["roboto", "roboto-task:A1", "extra"]);
    await c.addComment("ROB-1", "Roboto merged A1.");
    expect(j.comments).toEqual([{ key: "ROB-1", body: "Roboto merged A1." }]);
  });

  it("a long summary is cut to what Jira accepts", async () => {
    const j = jira();
    await client(j).createTicket({ ...NEW, summary: "x".repeat(400) });
    expect(j.issues[0]!.summary.length).toBeLessThanOrEqual(250);
  });

  it("adf round trip, and text from nested documents", () => {
    expect(adfText(toAdf("a\n\nb"))).toBe("a\nb");
    expect(adfText({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "x " }, { type: "text", text: "y" }] }] })).toBe("x y");
    expect(adfText(null)).toBe("");
  });

  it("a full sync against it is idempotent: the second pass does nothing", async () => {
    const j = jira();
    const c = client(j);
    const tasks = [task("A1", "open", "First", "body one"), task("A2", "done"), task("A3", "human", "Needs you")];
    const a = await syncOnce({ tasks, client: c, now: new Date(0) });
    expect(a).toMatchObject({ created: 3, failed: [] });
    const b = await syncOnce({ tasks, client: c, now: new Date(0) });
    expect(b).toMatchObject({ created: 0, updated: 0, moved: 0, failed: [] });
    const edited = [task("A1", "done", "First, renamed", "body one"), task("A2", "done"), task("A3", "open", "Needs you")];
    expect(await syncOnce({ tasks: edited, client: c, now: new Date(0) })).toMatchObject({ created: 0, updated: 2, moved: 2, failed: [] }); // A3 unblocked: its generated block goes too
    expect(await syncOnce({ tasks: edited, client: c, now: new Date(0) })).toMatchObject({ updated: 0, moved: 0 });
  });

  it("a long title is not 'changed' on every pass: the second pass does nothing", async () => {
    const j = jira();
    const c = client(j);
    const tasks = [task("A1", "open", "t".repeat(400), "line one\nline two\n\nline four")];
    expect(await syncOnce({ tasks, client: c, now: new Date(0) })).toMatchObject({ created: 1, failed: [] });
    expect(await syncOnce({ tasks, client: c, now: new Date(0) })).toMatchObject({ created: 0, updated: 0, moved: 0, failed: [] });
  });
});
