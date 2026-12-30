import type { HttpFetch } from "@roboto/backlog-worker";

export const TOKEN = "ATATT-super-secret";


interface Issue { key: string; fields: { summary: string; description: unknown; labels: string[]; status: { name: string; statusCategory: { key: string } } } }

/** A tiny Jira: myself, project, search, create, update, transitions. */
export function jira(o: { badToken?: boolean; noProject?: boolean; projects?: { key: string; name: string }[] } = {}) {
  const issues: Issue[] = [];
  const calls: string[] = [];
  const fetch: HttpFetch = async (url, init) => {
    const path = url.replace("https://acme.atlassian.net", "").split("?")[0]!;
    calls.push(`${init.method} ${path}`);
    const body = init.body ? JSON.parse(init.body) : {};
    const ok = (v?: unknown) => ({ ok: true, status: 200, text: async () => (v === undefined ? "" : JSON.stringify(v)), json: async () => v });
    const no = (status: number) => ({ ok: false, status, text: async () => `leak ${TOKEN}`, json: async () => ({}) });
    if (o.badToken) return no(401);
    if (path === "/rest/api/3/myself") return ok({ displayName: "Ricardo" });
    if (path === "/rest/api/3/project/search") return ok({ values: o.projects ?? [{ key: "ROB", name: "Roboto" }], isLast: true });
    if (path === "/rest/api/3/project/ROB") return o.noProject ? no(404) : ok({ name: "Roboto", issueTypes: [{ id: "2", name: "Task", hierarchyLevel: 0 }] });
    if (path === "/rest/api/3/search/jql") return ok({ issues });
    if (path === "/rest/api/3/issue" && init.method === "POST") {
      issues.push({ key: `ROB-${issues.length + 1}`, fields: { summary: body.fields.summary, description: body.fields.description ?? null, labels: body.fields.labels, status: { name: "To Do", statusCategory: { key: "new" } } } });
      return ok({ key: `ROB-${issues.length}` });
    }
    const m = /^\/rest\/api\/3\/issue\/(ROB-\d+)(\/transitions)?$/.exec(path);
    const i = m && issues.find((x) => x.key === m[1]);
    if (!i) return no(404);
    if (m![2] && init.method === "GET") return ok({ transitions: [{ id: "d", to: { name: "Done", statusCategory: { key: "done" } } }, { id: "p", to: { name: "In Progress", statusCategory: { key: "indeterminate" } } }, { id: "t", to: { name: "To Do", statusCategory: { key: "new" } } }] });
    if (m![2]) { const to = ({ d: ["Done", "done"], p: ["In Progress", "indeterminate"], t: ["To Do", "new"] } as Record<string, [string, string]>)[body.transition.id]!; i.fields.status = { name: to[0], statusCategory: { key: to[1] } }; return ok(); }
    if (init.method === "GET") return ok(i);
    if (body.fields?.summary) i.fields.summary = body.fields.summary;
    for (const l of body.update?.labels ?? []) { if (l.add) i.fields.labels.push(l.add); if (l.remove) i.fields.labels = i.fields.labels.filter((x) => x !== l.remove); }
    return ok();
  };
  return { fetch, issues, calls };
}
