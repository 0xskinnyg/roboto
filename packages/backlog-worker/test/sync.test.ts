import { describe, expect, it } from "vitest";
import { FakeJira, parseTasks, syncOnce, taskLabel, type BacklogTask, type Ticket } from "../src/index.js";

const NOW = new Date("2026-11-29T10:00:00Z");
const task = (key: string, o: Partial<BacklogTask> = {}): BacklogTask => ({ key, title: `Title ${key}`, status: "open", body: "", ...o });
const ticket = (key: string, o: Partial<Ticket> = {}): Ticket => ({ id: `P-${key}`, summary: `Title ${key}`, description: "", labels: ["roboto", taskLabel(key)], status: "todo", ...o });

describe("syncOnce", () => {
  it("creates one ticket per task for a full backlog with no tickets", async () => {
    const client = new FakeJira();
    const r = await syncOnce({ tasks: [task("A-1"), task("A-2", { status: "done" }), task("A-3")], client, now: NOW });
    expect(r).toEqual({ created: 3, updated: 0, moved: 0, imported: 0, failed: [] });
    expect(client.tickets.map((t) => [t.id, t.status])).toEqual([["FAKE-1", "todo"], ["FAKE-2", "done"], ["FAKE-3", "todo"]]);
  });

  it("updates a ticket whose task changed", async () => {
    const client = new FakeJira({ tickets: [ticket("A-1")] });
    const r = await syncOnce({ tasks: [task("A-1", { title: "New", body: "More" })], client, now: NOW });
    expect(r).toEqual({ created: 0, updated: 1, moved: 0, imported: 0, failed: [] });
    expect(client.tickets[0]).toMatchObject({ summary: "New", description: "More" });
  });

  it("moves a ticket on a status change", async () => {
    const client = new FakeJira({ tickets: [ticket("A-1")] });
    const r = await syncOnce({ tasks: [task("A-1", { status: "done" })], client, now: NOW });
    expect(r).toEqual({ created: 0, updated: 0, moved: 1, imported: 0, failed: [] });
    expect(client.tickets[0]!.status).toBe("done");
  });

  it("is idempotent: a second run does nothing", async () => {
    const client = new FakeJira();
    const tasks = [task("A-1", { body: "x" }), task("A-2", { status: "human" })];
    await syncOnce({ tasks, client, now: NOW });
    client.calls = [];
    const r = await syncOnce({ tasks, client, now: NOW });
    expect(r).toEqual({ created: 0, updated: 0, moved: 0, imported: 0, failed: [] });
    expect(client.calls).toEqual([{ op: "list" }]);
  });

  it("reports one failure and still applies the rest", async () => {
    const client = new FakeJira({ fail: (c) => (c.op === "create" && c.input.summary === "Title A-2" ? new Error("boom") : undefined) });
    const r = await syncOnce({ tasks: [task("A-1"), task("A-2"), task("A-3")], client, now: NOW });
    expect(r.created).toBe(2);
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0]).toMatchObject({ error: "boom", action: { type: "create", taskKey: "A-2" } });
    expect(client.tickets.map((t) => t.summary)).toEqual(["Title A-1", "Title A-3"]);
    // the next run retries only the failed one
    const again = await syncOnce({ tasks: [task("A-1"), task("A-2"), task("A-3")], client: new FakeJira({ tickets: client.tickets }), now: NOW });
    expect(again.created).toBe(1);
  });
});

describe("syncOnce import", () => {
  const mk = () => new FakeJira({ tickets: [{ id: "P-7", summary: "From Jira", description: "do it", labels: ["roboto"], status: "todo" }] });
  const sink = () => {
    const got: string[][] = [];
    return { got, appendTasks: async (e: string[]) => void got.push(e) };
  };

  it("appends a new task, tags the ticket, and a second run does nothing", async () => {
    const client = mk();
    const s = sink();
    const r = await syncOnce({ tasks: [], client, now: new Date(), appendTasks: s.appendTasks });
    expect(r).toMatchObject({ imported: 1, created: 0, failed: [] });
    expect(s.got).toEqual([["- [ ] P-7 From Jira\n  do it"]]);
    expect(client.tickets[0]!.labels).toEqual(["roboto", "roboto-task:P-7"]);
    const again = await syncOnce({ tasks: parseTasks(s.got[0]![0]!), client, now: new Date(), appendTasks: s.appendTasks });
    expect(again).toEqual({ created: 0, updated: 0, moved: 0, imported: 0, failed: [] });
    expect(s.got).toHaveLength(1);
  });

  it("imports nothing without appendTasks", async () => {
    const client = mk();
    const r = await syncOnce({ tasks: [], client, now: new Date() });
    expect(r.imported).toBe(0);
    expect(client.tickets[0]!.labels).toEqual(["roboto"]);
  });

  it("does not tag when the append fails, so the next pass retries", async () => {
    const client = mk();
    const r = await syncOnce({ tasks: [], client, now: new Date(), appendTasks: async () => { throw new Error("disk full"); } });
    expect(r.imported).toBe(0);
    expect(r.failed[0]).toMatchObject({ error: "disk full" });
    expect(client.tickets[0]!.labels).toEqual(["roboto"]);
  });

  it("tags only when the task is already there after a crash, without appending twice", async () => {
    const client = mk();
    const s = sink();
    const r = await syncOnce({ tasks: parseTasks("- [ ] P-7 From Jira\n  do it\n"), client, now: new Date(), appendTasks: s.appendTasks });
    expect(s.got).toEqual([]);
    expect(r.imported).toBe(1);
  });
});

describe("blocked description and in-progress move (KAN-54)", () => {
  it("moves a To Do ticket to In Progress when its task is active, once", async () => {
    const client = new FakeJira({ tickets: [ticket("A-1")] });
    const tasks = [task("A-1", { active: true })];
    expect((await syncOnce({ tasks, client, now: NOW })).moved).toBe(1);
    expect(client.tickets[0]!.status).toBe("in_progress");
    expect((await syncOnce({ tasks, client, now: NOW })).moved).toBe(0);
  });

  it("writes why a [!] task is blocked and how to unblock it, with the label state", async () => {
    const client = new FakeJira({ tickets: [ticket("A-1")] });
    const tasks = [task("A-1", { status: "human", body: "Review blocked: tests fail." })];
    await syncOnce({ tasks, client, now: NOW });
    const t = client.tickets[0]!;
    expect(t.status).toBe("blocked");
    expect(t.description).toContain("Review blocked: tests fail.");
    expect(t.description).toContain("How to unblock:");
    expect(t.description).toContain("`[ ]`");
    client.calls = [];
    expect((await syncOnce({ tasks, client, now: NOW })).updated).toBe(0);
  });

  it("uses the open decision's steps when they are known, and falls back if the lookup throws", async () => {
    const client = new FakeJira({ tickets: [ticket("A-1")] });
    const tasks = [task("A-1", { status: "human", body: "Stopped." })];
    await syncOnce({ tasks, client, now: NOW, unblockHelp: () => "Run roboto decide d1 1." });
    expect(client.tickets[0]!.description).toContain("How to unblock: Run roboto decide d1 1.");
    const other = new FakeJira({ tickets: [ticket("A-1")] });
    const r = await syncOnce({ tasks, client: other, now: NOW, unblockHelp: () => { throw new Error("boom"); } });
    expect(r.failed).toEqual([]);
    expect(other.tickets[0]!.description).toContain("How to unblock:");
  });

  it("removes the generated block when the task is unblocked", async () => {
    const client = new FakeJira({ tickets: [ticket("A-1")] });
    await syncOnce({ tasks: [task("A-1", { status: "human", body: "Stopped." })], client, now: NOW });
    await syncOnce({ tasks: [task("A-1", { body: "Stopped." })], client, now: NOW });
    expect(client.tickets[0]).toMatchObject({ description: "Stopped.", status: "todo" });
  });

  it("leaves a ticket alone when the workflow has no In Progress step", async () => {
    const client = new FakeJira({ tickets: [ticket("A-1")] });
    client.transition = async () => undefined; // what the REST client does when the step is missing
    const r = await syncOnce({ tasks: [task("A-1", { active: true })], client, now: NOW });
    expect(r.failed).toEqual([]);
    expect(client.tickets[0]!.status).toBe("todo");
  });
});
