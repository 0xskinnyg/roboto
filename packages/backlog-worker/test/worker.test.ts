import { describe, expect, it } from "vitest";
import { FakeJira, changedSince, parseTasks, signature, startWorker, taskLabel, type SyncReport, type Ticket } from "../src/index.js";

const NOW = new Date("2026-11-29T10:00:00Z");

function rig(text: string, client = new FakeJira()) {
  let file = text;
  let onChange: (() => void) | undefined;
  let watching = false;
  let timers: { fn: () => void; ms: number; id: number }[] = [];
  let n = 0;
  const reports: (SyncReport | { error: string })[] = [];
  const worker = startWorker({
    backlogPath: "/fake/backlog.md",
    client,
    readFile: async () => file,
    watch: (_p, cb) => {
      watching = true;
      onChange = cb;
      return () => {
        watching = false;
      };
    },
    now: () => NOW,
    debounceMs: 100,
    setTimer: (fn, ms) => {
      const id = ++n;
      timers.push({ fn, ms, id });
      return id;
    },
    clearTimer: (h) => {
      timers = timers.filter((t) => t.id !== h);
    },
    onSync: (r) => reports.push(r),
    appendTasks: async (entries) => {
      file += entries.map((e) => e + "\n").join("");
      onChange?.();
    },
  });
  return {
    client,
    worker,
    reports,
    get watching() {
      return watching;
    },
    write(t: string) {
      file = t;
      onChange?.();
    },
    get pending() {
      return timers.length;
    },
    async fire() {
      const t = timers;
      timers = [];
      t.forEach((x) => x.fn());
      await worker.idle();
    },
  };
}

/** A FakeJira whose first `listTickets` stays open until `release()`. `started` resolves once it is in flight. */
function heldJira() {
  const client = new FakeJira();
  const list = client.listTickets.bind(client);
  let release!: () => void;
  let begun!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const started = new Promise<void>((r) => (begun = r));
  let lists = 0;
  client.listTickets = async () => {
    const tickets = await list();
    if (++lists === 1) {
      begun();
      await gate;
    }
    return tickets;
  };
  return {
    client,
    started,
    release,
    get lists() {
      return lists;
    },
  };
}

const FULL = "# Goal\n- [ ] A-1 First\n  body one\n- [x] A-2 Second\n- [!] A-3 Third\n";

describe("parseTasks / changedSince", () => {
  it("parses statuses, bodies and ignores deps", () => {
    expect(parseTasks(FULL).map((t) => [t.key, t.title, t.status, t.body])).toEqual([
      ["A-1", "First", "open", "body one"],
      ["A-2", "Second", "done", ""],
      ["A-3", "Third", "human", ""],
    ]);
    expect(parseTasks("- [ ] B-1 T (after: A-1)")[0]!.title).toBe("T");
  });
  it("detects change", () => {
    const t = parseTasks(FULL);
    expect(changedSince(undefined, t)).toBe(true);
    expect(changedSince(signature(t), parseTasks(FULL))).toBe(false);
    expect(changedSince(signature(t), parseTasks(FULL.replace("First", "1st")))).toBe(true);
  });
});

describe("startWorker", () => {
  it("creates a ticket per task on start with no tickets", async () => {
    const r = rig(FULL);
    await r.worker.idle();
    expect(r.client.tickets.map((t) => [t.summary, t.status])).toEqual([["First", "todo"], ["Second", "done"], ["Third", "blocked"]]);
    expect(r.reports[0]).toMatchObject({ created: 3 });
  });

  it("makes no duplicates when tickets already exist", async () => {
    const tickets: Ticket[] = [{ id: "P-1", summary: "First", description: "body one", labels: ["roboto", taskLabel("A-1")], status: "todo" }];
    const r = rig(FULL, new FakeJira({ tickets }));
    await r.worker.idle();
    expect(r.reports[0]).toMatchObject({ created: 2, updated: 0, moved: 0 });
    expect(r.client.tickets).toHaveLength(3);
  });

  it("creates for an added task, updates an edit, moves on done and [!]", async () => {
    const r = rig(FULL);
    await r.worker.idle();
    r.write(FULL + "- [ ] A-4 Fourth\n");
    await r.fire();
    expect(r.reports.at(-1)).toMatchObject({ created: 1 });
    r.write((FULL + "- [ ] A-4 Fourth\n").replace("First", "Premier"));
    await r.fire();
    expect(r.reports.at(-1)).toMatchObject({ updated: 1, created: 0 });
    r.write("- [x] A-1 Premier\n  body one\n- [x] A-2 Second\n- [!] A-3 Third\n- [!] A-4 Fourth\n");
    await r.fire();
    expect(r.reports.at(-1)).toMatchObject({ moved: 2 });
    expect(r.client.tickets.map((t) => t.status)).toEqual(["done", "done", "blocked", "blocked"]);
  });

  it("debounces a burst into one sync", async () => {
    const r = rig(FULL);
    await r.worker.idle();
    const before = r.reports.length;
    r.write(FULL + "- [ ] A-4 x\n");
    r.write(FULL + "- [ ] A-4 xy\n");
    r.write(FULL + "- [ ] A-4 xyz\n");
    expect(r.pending).toBe(1);
    await r.fire();
    expect(r.reports.length).toBe(before + 1);
    expect(r.client.tickets.at(-1)!.summary).toBe("xyz");
  });

  it("survives client errors and retries on the next change", async () => {
    let boom = true;
    const client = new FakeJira({ fail: (c) => (boom && c.op === "list" ? new Error("down") : undefined) });
    const r = rig(FULL, client);
    await r.worker.idle();
    expect(r.reports[0]).toEqual({ error: "down" });
    boom = false;
    r.write(FULL);
    await r.fire();
    expect(client.tickets).toHaveLength(3);
  });

  it("does not sync on a file change that leaves the tasks unchanged", async () => {
    const r = rig(FULL);
    await r.worker.idle();
    const calls = r.client.calls.length;
    r.write(FULL);
    expect(r.pending).toBe(1);
    await r.fire();
    expect(r.client.calls.length).toBe(calls);
  });

  it("keeps a refresh asked for while a sync is running", async () => {
    const held = heldJira();
    const r = rig(FULL, held.client);
    await held.started;
    r.worker.refresh();
    held.release();
    await r.worker.idle();
    expect(held.lists).toBe(2);
  });

  it("stop() ends the watch and ignores later events", async () => {
    const r = rig(FULL);
    await r.worker.idle();
    r.write(FULL + "- [ ] A-4 x\n");
    r.worker.stop();
    expect(r.watching).toBe(false);
    expect(r.pending).toBe(0);
    r.write(FULL + "- [ ] A-5 y\n");
    expect(r.pending).toBe(0);
    expect(r.client.tickets).toHaveLength(3);
  });
});

describe("worker import", () => {
  it("imports a labelled ticket, ignores its own append, and settles after one echo pass", async () => {
    const client = new FakeJira({ tickets: [{ id: "P-7", summary: "From Jira", description: "", labels: ["roboto"], status: "todo" }] });
    const r = rig("# Goal\n", client);
    await r.worker.idle();
    expect(r.reports[0]).toMatchObject({ imported: 1, created: 0 });
    expect(client.tickets).toHaveLength(1);
    expect(client.tickets[0]!.labels).toContain("roboto-task:P-7");
    // The append fired the watcher. One more pass runs and finds nothing to do.
    await r.fire();
    expect(r.reports.at(-1)).toMatchObject({ imported: 0, created: 0, updated: 0, moved: 0, failed: [] });
    const calls = client.calls.length;
    await r.fire();
    expect(client.calls.length).toBe(calls);
    r.worker.stop();
  });

  it("refresh picks up a ticket that appeared with no backlog change", async () => {
    const client = new FakeJira();
    const r = rig("# Goal\n", client);
    await r.worker.idle();
    client.tickets.push({ id: "P-8", summary: "Late", description: "", labels: ["roboto"], status: "todo" });
    r.worker.refresh();
    await r.worker.idle();
    expect(r.reports.at(-1)).toMatchObject({ imported: 1 });
    r.worker.stop();
  });
});

describe("looking at Jira on a timer", () => {
  function polled(client: FakeJira, pollMs = 60_000) {
    let timers: { fn: () => void; ms: number; id: number }[] = [];
    let n = 0;
    let file = "# Backlog\n";
    const worker = startWorker({
      backlogPath: "/fake/backlog.md",
      client,
      readFile: async () => file,
      watch: () => () => {},
      now: () => NOW,
      pollMs,
      setTimer: (fn, ms) => (timers.push({ fn, ms, id: ++n }), n),
      clearTimer: (h) => (timers = timers.filter((t) => t.id !== h)),
      appendTasks: async (entries) => {
        file += entries.map((e) => e + "\n").join("");
      },
    });
    return {
      worker,
      get file() {
        return file;
      },
      get timers() {
        return timers;
      },
      async tick() {
        const t = timers;
        timers = [];
        t.forEach((x) => x.fn());
        await worker.idle();
      },
    };
  }

  it("brings in a ticket made in Jira after the worker started, with no command and no backlog change", async () => {
    const client = new FakeJira();
    const r = polled(client);
    await r.worker.idle();
    expect(r.timers.map((t) => t.ms)).toEqual([60_000]);
    expect(r.file).not.toContain("From Jira");

    client.tickets.push({ id: "P-9", summary: "From Jira", description: "", labels: ["roboto"], status: "todo" });
    await r.tick();
    expect(r.file).toContain("From Jira");
    expect(r.timers).toHaveLength(1); // armed again
  });

  it("keeps a poll that fires while a sync is running", async () => {
    const held = heldJira();
    const r = polled(held.client);
    await held.started;
    const ticked = r.tick();
    held.release();
    await ticked;
    expect(held.lists).toBe(2);
    r.worker.stop();
  });

  it("stops polling when the worker stops, and never polls when pollMs is 0", async () => {
    const r = polled(new FakeJira());
    r.worker.stop();
    expect(r.timers).toHaveLength(0);
    expect(polled(new FakeJira(), 0).timers).toHaveLength(0);
  });
});

describe("startWorker active task (KAN-54)", () => {
  it("moves the ticket of the active task to In Progress", async () => {
    const client = new FakeJira();
    const text = "- [ ] A-1 First\n- [ ] A-2 Second\n";
    const w = startWorker({
      backlogPath: "/fake/backlog.md", client, readFile: async () => text, watch: () => () => undefined, now: () => NOW,
      activeTask: () => "A-2", setTimer: () => 0, clearTimer: () => undefined,
    });
    await w.idle();
    w.stop();
    expect(client.tickets.map((t) => t.status)).toEqual(["todo", "in_progress"]);
  });
});
