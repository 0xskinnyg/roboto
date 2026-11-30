import { describe, expect, it } from "vitest";
import { planImport, planSync, stateOf, taskLabel, type BacklogTask, type SyncAction, type Ticket } from "../src/index.js";

const NOW = new Date("2026-11-29T10:00:00Z");
const task = (key: string, o: Partial<BacklogTask> = {}): BacklogTask => ({ key, title: `Title ${key}`, status: "open", body: "", ...o });
const ticket = (key: string, o: Partial<Ticket> = {}): Ticket => ({ id: `P-${key}`, summary: `Title ${key}`, description: "", labels: ["roboto", taskLabel(key)], status: "todo", ...o });

/** A fake Jira: applies actions to a ticket list. */
function apply(tickets: Ticket[], actions: SyncAction[]): Ticket[] {
  const out = tickets.map((t) => ({ ...t }));
  for (const a of actions) {
    if (a.type === "create") out.push({ id: `P-${a.taskKey}`, summary: a.summary, description: a.description, labels: a.labels, status: a.status });
    else {
      const t = out.find((x) => x.id === a.ticket)!;
      if (a.type === "update") Object.assign(t, { summary: a.summary ?? t.summary, description: a.description ?? t.description });
      else t.status = a.to;
    }
  }
  return out;
}

describe("planSync", () => {
  it("creates one ticket per task for a full backlog with no tickets", () => {
    const tasks = [task("A-1"), task("A-2", { status: "done", body: "text" }), task("A-3", { status: "human" })];
    const plan = planSync({ tasks, tickets: [], now: NOW });
    expect(plan.map((a) => a.type)).toEqual(["create", "create", "create"]);
    expect(plan[1]).toMatchObject({ taskKey: "A-2", description: "text", status: "done", labels: ["roboto", "roboto-task:A-2"] });
    expect(plan[2]).toMatchObject({ status: "blocked" });
  });

  it("creates once for a duplicated task key", () => {
    expect(planSync({ tasks: [task("A-1"), task("A-1")], tickets: [], now: NOW })).toHaveLength(1);
  });

  it("updates a ticket whose task changed", () => {
    const plan = planSync({ tasks: [task("A-1", { title: "New", body: "More" })], tickets: [ticket("A-1")], now: NOW });
    expect(plan).toEqual([{ type: "update", ticket: "P-A-1", summary: "New", description: "More" }]);
  });

  it("ignores whitespace-only differences", () => {
    const plan = planSync({ tasks: [task("A-1", { body: "a  b\n c" })], tickets: [ticket("A-1", { description: "a b c" })], now: NOW });
    expect(plan).toEqual([]);
  });

  it("maps markers to states", () => {
    expect(stateOf(task("A", { status: "done" }))).toBe("done");
    expect(stateOf(task("A", { status: "human" }))).toBe("blocked");
    expect(stateOf(task("A", { active: true }))).toBe("in_progress");
    expect(stateOf(task("A"))).toBe("todo");
  });

  it("transitions: [x] to Done, [!] to Blocked, the active task to In Progress, and back to To Do", () => {
    const tasks = [task("A-1", { status: "done" }), task("A-2", { status: "human" }), task("A-3", { active: true }), task("A-4")];
    const tickets = [ticket("A-1"), ticket("A-2"), ticket("A-3"), ticket("A-4", { status: "in_progress" })];
    const actions = planSync({ tasks, tickets, now: NOW });
    expect(actions.find((a) => a.type === "update")).toMatchObject({ ticket: "P-A-2", description: expect.stringContaining("How to unblock:") });
    expect(actions.filter((a) => a.type === "transition")).toEqual([
      { type: "transition", ticket: "P-A-1", to: "done" },
      { type: "transition", ticket: "P-A-2", to: "blocked" },
      { type: "transition", ticket: "P-A-3", to: "in_progress" },
      { type: "transition", ticket: "P-A-4", to: "todo" },
    ]);
  });

  it("is idempotent: planning again after applying gives nothing", () => {
    const tasks = [task("A-1", { body: "x" }), task("A-2", { status: "done" }), task("A-3", { active: true })];
    const first = planSync({ tasks, tickets: [ticket("A-1", { summary: "Old" })], now: NOW });
    const after = apply([ticket("A-1", { summary: "Old" })], first);
    expect(first.length).toBeGreaterThan(0);
    expect(planSync({ tasks, tickets: after, now: NOW })).toEqual([]);
  });

  it("leaves tickets with no matching task, or not the worker's, alone", () => {
    const tickets = [ticket("GONE-1", { status: "done" }), { ...ticket("X"), labels: ["other"], id: "P-9" }];
    expect(planSync({ tasks: [task("A-1")], tickets, now: NOW })).toEqual([expect.objectContaining({ type: "create", taskKey: "A-1" })]);
  });
});

describe("planImport", () => {
  const human = (id: string, o: Partial<Ticket> = {}): Ticket => ({ id, summary: `Sum ${id}`, description: "", labels: ["roboto"], status: "todo", ...o });

  it("turns a labelled ticket with no task label into a new open task and tags it", () => {
    const p = planImport([human("P-9", { description: "line one\n\nline two" })], []);
    expect(p.lines).toEqual(["- [ ] P-9 Sum P-9\n  line one\n  line two"]);
    expect(p.tag).toEqual([{ ticket: "P-9", taskKey: "P-9", labels: ["roboto", "roboto-task:P-9"] }]);
    expect(p.tasks[0]).toMatchObject({ key: "P-9", status: "open", body: "line one\nline two" });
  });

  it("skips tickets the worker made, tickets without the label, and plans one task per ticket", () => {
    const p = planImport([ticket("A-1"), human("P-2", { labels: ["other"] }), human("P-3"), human("P-3")], []);
    expect(p.tasks.map((t) => t.key)).toEqual(["P-3"]);
    expect(p.tag).toHaveLength(1);
  });

  it("only tags a ticket whose task is already in the backlog", () => {
    const p = planImport([human("P-4")], [task("P-4")]);
    expect(p.lines).toEqual([]);
    expect(p.tag).toHaveLength(1);
  });

  it("is idempotent once tickets are tagged", () => {
    const first = planImport([human("P-5")], []);
    const tagged = [human("P-5", { labels: first.tag[0]!.labels })];
    expect(planImport(tagged, first.tasks)).toEqual({ lines: [], tasks: [], tag: [] });
  });

  it("keeps `(after:` out of titles so a ticket cannot invent a dependency", () => {
    const p = planImport([human("P-6", { summary: "Fix (after: X-1) thing" })], []);
    expect(p.lines[0]).not.toContain("(after:");
  });
});
