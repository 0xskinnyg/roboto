import { describe, expect, it } from "vitest";
import { MCP_TOOLS, createMcpJiraClient, createMcpJiraClientFromEnv, readAtlassianToken, type CallTool } from "../src/index.js";

type Call = { name: string; args: Record<string, unknown> };
function fake(handlers: Record<string, (args: Record<string, unknown>) => unknown>) {
  const calls: Call[] = [];
  const callTool: CallTool = async (name, args) => {
    calls.push({ name, args });
    const h = handlers[name];
    if (!h) throw new Error(`unexpected ${name}`);
    return h(args);
  };
  return { calls, callTool };
}
const transitions = { transitions: [{ id: "11", name: "To Do" }, { id: "21", name: "In Progress" }, { id: "31", to: { name: "Done" }, name: "Finish" }] };

describe("createMcpJiraClient", () => {
  it("searches the project's worker tickets and maps them", async () => {
    const f = fake({ [MCP_TOOLS.search]: () => ({ issues: [{ key: "P-1", fields: { summary: "S", description: "D", labels: ["roboto", "roboto-task:A-1"], status: { name: "In Progress" } } }] }) });
    const c = createMcpJiraClient({ callTool: f.callTool, project: "P" });
    expect(await c.listTickets()).toEqual([{ id: "P-1", summary: "S", description: "D", labels: ["roboto", "roboto-task:A-1"], status: "in_progress" }]);
    expect(String(f.calls[0]!.args.jql)).toContain('project = "P"');
  });

  it("fetches every page", async () => {
    const issue = (k: string) => ({ key: k, fields: { summary: k, labels: [], status: { name: "To Do" } } });
    const f = fake({ [MCP_TOOLS.search]: (a) => (a.nextPageToken ? { issues: [issue("P-3")], isLast: true } : { issues: [issue("P-1"), issue("P-2")], nextPageToken: "t2" }) });
    const r = await createMcpJiraClient({ callTool: f.callTool, project: "P" }).listTickets();
    expect(r.map((t) => t.id)).toEqual(["P-1", "P-2", "P-3"]);
    expect(f.calls[1]!.args.nextPageToken).toBe("t2");
  });

  it("throws on a full page with no end marker instead of returning a partial list", async () => {
    const issues = Array.from({ length: 100 }, (_, i) => ({ key: `P-${i}`, fields: {} }));
    const f = fake({ [MCP_TOOLS.search]: () => ({ issues }) });
    await expect(createMcpJiraClient({ callTool: f.callTool, project: "P" }).listTickets()).rejects.toThrow(/truncated/);
  });

  it("works when its methods are destructured", async () => {
    const f = fake({ [MCP_TOOLS.create]: () => ({ key: "P-9" }), [MCP_TOOLS.transitions]: () => transitions, [MCP_TOOLS.transition]: () => ({}) });
    const { createTicket } = createMcpJiraClient({ callTool: f.callTool, project: "P" });
    expect(await createTicket({ summary: "S", description: "", labels: [], status: "in_progress" })).toMatchObject({ id: "P-9" });
  });

  it("rejects a project key that could break the JQL", () => {
    expect(() => createMcpJiraClient({ callTool: async () => ({}), project: 'P" OR 1=1 --' })).toThrow(/not a valid Jira project key/);
  });

  it("creates a ticket and moves it when the status is not todo", async () => {
    const f = fake({
      [MCP_TOOLS.create]: () => JSON.stringify({ key: "P-2" }),
      [MCP_TOOLS.transitions]: () => transitions,
      [MCP_TOOLS.transition]: () => ({}),
    });
    const c = createMcpJiraClient({ callTool: f.callTool, project: "P" });
    const t = await c.createTicket({ summary: "S", description: "D", labels: ["roboto"], status: "done" });
    expect(t).toMatchObject({ id: "P-2", status: "done" });
    expect(f.calls.map((x) => x.name)).toEqual([MCP_TOOLS.create, MCP_TOOLS.transitions, MCP_TOOLS.transition]);
    expect(f.calls[2]!.args.transition).toEqual({ id: "31" });
  });

  it("does not transition a new todo ticket", async () => {
    const f = fake({ [MCP_TOOLS.create]: () => ({ key: "P-3" }) });
    await createMcpJiraClient({ callTool: f.callTool, project: "P" }).createTicket({ summary: "S", description: "", labels: [], status: "todo" });
    expect(f.calls).toHaveLength(1);
  });

  it("updates only the given fields, and nothing when none", async () => {
    const f = fake({ [MCP_TOOLS.edit]: () => ({}) });
    const c = createMcpJiraClient({ callTool: f.callTool, project: "P" });
    await c.updateTicket("P-1", { summary: "New" });
    await c.updateTicket("P-1", {});
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.args).toEqual({ issueIdOrKey: "P-1", fields: { summary: "New" } });
  });

  it("moves status by transition name", async () => {
    const f = fake({ [MCP_TOOLS.transitions]: () => transitions, [MCP_TOOLS.transition]: () => ({}) });
    await createMcpJiraClient({ callTool: f.callTool, project: "P" }).transition("P-1", "in_progress");
    expect(f.calls[1]!.args).toEqual({ issueIdOrKey: "P-1", transition: { id: "21" } });
  });

  it("fails clearly when no transition leads to the state", async () => {
    const f = fake({ [MCP_TOOLS.transitions]: () => transitions });
    await expect(createMcpJiraClient({ callTool: f.callTool, project: "P" }).transition("P-1", "blocked")).rejects.toThrow(/no transition to "Blocked"/);
  });

  it("passes an MCP error through with the tool name", async () => {
    const f = fake({ [MCP_TOOLS.search]: () => { throw new Error("rate limited"); } });
    await expect(createMcpJiraClient({ callTool: f.callTool, project: "P" }).listTickets()).rejects.toThrow(/searchJiraIssuesUsingJql failed: rate limited/);
  });

  it("redacts the token from error text", async () => {
    const f = fake({ [MCP_TOOLS.search]: () => { throw new Error("401 for Bearer s3cret-token"); } });
    const c = createMcpJiraClientFromEnv({ ATLASSIAN_TOKEN: "s3cret-token" }, () => f.callTool, { project: "P" });
    const err = await c.listTickets().catch((e: Error) => e);
    expect((err as Error).message).toContain("Bearer ***");
    expect((err as Error).message).not.toContain("s3cret-token");
  });
});

describe("readAtlassianToken", () => {
  it("returns the token", () => expect(readAtlassianToken({ ATLASSIAN_TOKEN: " abc " })).toBe("abc"));
  it("gives a clear error when missing, without any value", () => {
    expect(() => readAtlassianToken({})).toThrow(/ATLASSIAN_TOKEN is not set/);
    expect(() => createMcpJiraClientFromEnv({ ATLASSIAN_TOKEN: "  " }, () => async () => ({}), { project: "P" })).toThrow(/not set/);
  });
});
