import { describe, expect, it } from "vitest";
import { FakeJira, syncOnce, taskLabel, type BacklogTask, type Ticket } from "../src/index.js";

const NOW = new Date("2026-11-29T10:00:00Z");
const task = (key: string, o: Partial<BacklogTask> = {}): BacklogTask => ({ key, title: `Title ${key}`, status: "open", body: "", ...o });
const ticket = (key: string, o: Partial<Ticket> = {}): Ticket => ({ id: `P-${key}`, summary: `Title ${key}`, description: "", labels: ["roboto", taskLabel(key)], status: "todo", ...o });

describe("syncOnce", () => {
  it("creates one ticket per task for a full backlog with no tickets", async () => {
    const client = new FakeJira();
    const r = await syncOnce({ tasks: [task("A-1"), task("A-2", { status: "done" }), task("A-3")], client, now: NOW });
    expect(r).toEqual({ created: 3, updated: 0, moved: 0, failed: [] });
    expect(client.tickets.map((t) => [t.id, t.status])).toEqual([["FAKE-1", "todo"], ["FAKE-2", "done"], ["FAKE-3", "todo"]]);
  });

  it("updates a ticket whose task changed", async () => {
    const client = new FakeJira({ tickets: [ticket("A-1")] });
    const r = await syncOnce({ tasks: [task("A-1", { title: "New", body: "More" })], client, now: NOW });
    expect(r).toEqual({ created: 0, updated: 1, moved: 0, failed: [] });
    expect(client.tickets[0]).toMatchObject({ summary: "New", description: "More" });
  });

  it("moves a ticket on a status change", async () => {
    const client = new FakeJira({ tickets: [ticket("A-1")] });
    const r = await syncOnce({ tasks: [task("A-1", { status: "done" })], client, now: NOW });
    expect(r).toEqual({ created: 0, updated: 0, moved: 1, failed: [] });
    expect(client.tickets[0]!.status).toBe("done");
  });

  it("is idempotent: a second run does nothing", async () => {
    const client = new FakeJira();
    const tasks = [task("A-1", { body: "x" }), task("A-2", { status: "human" })];
    await syncOnce({ tasks, client, now: NOW });
    client.calls = [];
    const r = await syncOnce({ tasks, client, now: NOW });
    expect(r).toEqual({ created: 0, updated: 0, moved: 0, failed: [] });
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
