import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FakeJira } from "@roboto/backlog-worker";
import { insertEntries, startBacklogSync, watchFile, type RawWatch } from "../src/backlog-watch.js";

const NOW = new Date("2026-11-29T10:00:00Z");
const FULL = "# Goal\n- [ ] A-1 First\n  body one\n- [ ] A-2 Second\n";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

/** A fake fs.watch and fake timers. */
function rig() {
  const watchers: { listener: (e: string) => void; closed: boolean }[] = [];
  let failOpen = false;
  const raw: RawWatch = (_p, listener) => {
    if (failOpen) throw new Error("ENOENT");
    const w = { listener, closed: false };
    watchers.push(w);
    return { close: () => (w.closed = true) };
  };
  let timers: { fn: () => void; id: number }[] = [];
  let n = 0;
  return {
    raw,
    watchers,
    setFailOpen: (v: boolean) => (failOpen = v),
    setTimer: (fn: () => void) => {
      timers.push({ fn, id: ++n });
      return n;
    },
    clearTimer: (h: unknown) => {
      timers = timers.filter((t) => t.id !== h);
    },
    get pending() {
      return timers.length;
    },
    fire() {
      const t = timers;
      timers = [];
      t.forEach((x) => x.fn());
    },
    get open() {
      return watchers.filter((w) => !w.closed);
    },
  };
}

function setup(text: string) {
  const dir = mkdtempSync(join(tmpdir(), "roboto-bw-"));
  dirs.push(dir);
  const path = join(dir, "backlog.md");
  writeFileSync(path, text);
  const client = new FakeJira();
  const t = rig();
  const reports: unknown[] = [];
  const worker = startBacklogSync({
    backlogPath: path,
    client,
    now: () => NOW,
    watch: t.raw,
    setTimer: t.setTimer,
    clearTimer: t.clearTimer,
    onSync: (r) => reports.push(r),
  });
  return { path, client, t, worker, reports };
}

describe("startBacklogSync", () => {
  it("creates a ticket for every task on start", async () => {
    const r = setup(FULL);
    await r.worker.idle();
    expect(r.client.calls.filter((c) => c.op === "create")).toHaveLength(2);
    expect(r.t.open).toHaveLength(1);
    r.worker.stop();
  });

  it("turns a burst of events into one sync", async () => {
    const r = setup(FULL);
    await r.worker.idle();
    writeFileSync(r.path, FULL + "- [ ] A-3 Third\n");
    r.t.open[0]!.listener("change");
    r.t.open[0]!.listener("change");
    r.t.open[0]!.listener("change");
    expect(r.t.pending).toBe(1);
    r.t.fire();
    await r.worker.idle();
    expect(r.client.calls.filter((c) => c.op === "create")).toHaveLength(3);
    expect(r.reports).toHaveLength(2);
    r.worker.stop();
  });

  it("does not sync after stop", async () => {
    const r = setup(FULL);
    await r.worker.idle();
    writeFileSync(r.path, FULL + "- [ ] A-3 Third\n");
    r.t.open[0]!.listener("change");
    r.worker.stop();
    r.t.fire();
    await r.worker.idle();
    expect(r.client.calls.filter((c) => c.op === "create")).toHaveLength(2);
    expect(r.t.open).toHaveLength(0);
    r.t.open.forEach((w) => w.listener("change"));
    expect(r.t.pending).toBe(0);
  });

  it("reports an unreadable file and keeps running", async () => {
    const r = setup(FULL);
    await r.worker.idle();
    rmSync(r.path);
    r.t.open[0]!.listener("change");
    r.t.fire();
    await r.worker.idle();
    expect(r.reports.at(-1)).toHaveProperty("error");
    writeFileSync(r.path, FULL + "- [ ] A-3 Third\n");
    r.t.open[0]!.listener("change");
    r.t.fire();
    await r.worker.idle();
    expect(r.client.calls.filter((c) => c.op === "create")).toHaveLength(3);
    r.worker.stop();
  });

  it("syncs a save by rename and watches the new file", async () => {
    const r = setup(FULL);
    await r.worker.idle();
    writeFileSync(r.path, FULL + "- [ ] A-3 Third\n");
    r.t.watchers[0]!.listener("rename");
    expect(r.t.watchers[0]!.closed).toBe(true);
    r.t.fire(); // re-arm timer first, then the debounce
    expect(r.t.watchers).toHaveLength(2);
    r.t.fire();
    await r.worker.idle();
    expect(r.client.calls.filter((c) => c.op === "create")).toHaveLength(3);
    r.worker.stop();
  });
});

describe("watchFile", () => {
  it("retries opening when the file is missing, and stops cleanly", () => {
    const t = rig();
    t.setFailOpen(true);
    let calls = 0;
    const stop = watchFile("/x/backlog.md", () => calls++, { watch: t.raw, setTimer: t.setTimer, clearTimer: t.clearTimer });
    expect(t.watchers).toHaveLength(0);
    expect(t.pending).toBe(1);
    t.setFailOpen(false);
    t.fire();
    expect(t.open).toHaveLength(1);
    t.open[0]!.listener("change");
    expect(calls).toBe(1);
    stop();
    expect(t.open).toHaveLength(0);
    stop();
  });

  it("stop during a pending re-arm opens nothing", () => {
    const t = rig();
    const stop = watchFile("/x/backlog.md", () => undefined, { watch: t.raw, setTimer: t.setTimer, clearTimer: t.clearTimer });
    t.watchers[0]!.listener("rename");
    stop();
    t.fire();
    expect(t.watchers).toHaveLength(1);
  });
});

describe("importing Jira tickets into the real file", () => {
  it("puts an import before the first open task and leaves every other line alone", async () => {
    const r2 = setup("# Goal\n- [ ] A-1 First");
    r2.client.tickets.push({ id: "P-7", summary: "From Jira", description: "do it", labels: ["roboto"], status: "todo" });
    r2.worker.refresh();
    await r2.worker.idle();
    const text = readFileSync(r2.path, "utf8");
        expect(text).toBe("# Goal\n- [ ] P-7 From Jira\n  do it\n- [ ] A-1 First\n");
    // The append fires the watcher once; that pass changes nothing.
    r2.t.open[0]!.listener("change");
    r2.t.fire();
    await r2.worker.idle();
    expect(readFileSync(r2.path, "utf8")).toBe(text);
    expect(r2.client.calls.filter((c) => c.op === "create" && c.input.summary === "From Jira")).toHaveLength(0);
    r2.worker.stop();
  });

  it("insertEntries puts an entry after the last ask, creates a missing file, and ignores an empty list", () => {
    const dir = mkdtempSync(join(tmpdir(), "roboto-bw-"));
    dirs.push(dir);
    const p = join(dir, "backlog.md");
    insertEntries(p, []);
    expect(() => readFileSync(p)).toThrow();
    insertEntries(p, ["- [ ] ASK-1 one"]);
    expect(readFileSync(p, "utf8")).toBe("- [ ] ASK-1 one\n");
    writeFileSync(p, "- [ ] ASK-1 one\n  body\n- [ ] W1 work\n");
    insertEntries(p, ["- [ ] ASK-2 two"]);
    expect(readFileSync(p, "utf8")).toBe("- [ ] ASK-1 one\n  body\n- [ ] ASK-2 two\n- [ ] W1 work\n");
  });

  it("puts imports after the last ask and earlier imports, in order, ignoring other keys; a second sync adds nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "roboto-bw-"));
    dirs.push(dir);
    const path = join(dir, "backlog.md");
    writeFileSync(path, "# Goal\n- [ ] ASK-1 ask\n  body\n- [ ] IMP-34 ordinary\n- [ ] W1 work\n");
    const client = new FakeJira();
    const t = rig();
    const worker = startBacklogSync({ backlogPath: path, client, jiraProject: "P", now: () => NOW, watch: t.raw, setTimer: t.setTimer, clearTimer: t.clearTimer });
    await worker.idle();
    client.tickets.push({ id: "P-1", summary: "One", description: "", labels: ["roboto"], status: "todo" });
    worker.refresh();
    await worker.idle();
    client.tickets.push({ id: "P-2", summary: "Two", description: "", labels: ["roboto"], status: "todo" });
    worker.refresh();
    await worker.idle();
    const text = readFileSync(path, "utf8");
    expect(text.split("\n").filter((l) => l.startsWith("- ")).map((l) => l.split(" ")[3])).toEqual(["ASK-1", "P-1", "P-2", "IMP-34", "W1"]);
    worker.refresh();
    await worker.idle();
    expect(readFileSync(path, "utf8")).toBe(text);
    worker.stop();
  });

  it("insertEntries treats the Jira project key as priority only when given", () => {
    const dir = mkdtempSync(join(tmpdir(), "roboto-bw-"));
    dirs.push(dir);
    const p = join(dir, "backlog.md");
    writeFileSync(p, "- [ ] P-1 a\n- [ ] W1 w\n");
    insertEntries(p, ["- [ ] P-2 b"], "P");
    expect(readFileSync(p, "utf8")).toBe("- [ ] P-1 a\n- [ ] P-2 b\n- [ ] W1 w\n");
    writeFileSync(p, "- [ ] P-1 a\n- [ ] W1 w\n");
    insertEntries(p, ["- [ ] P-2 b"]);
    expect(readFileSync(p, "utf8")).toBe("- [ ] P-2 b\n- [ ] P-1 a\n- [ ] W1 w\n");
  });
});
