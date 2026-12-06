import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { saveSecret } from "../src/secrets.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

const written: string[] = [];
let beforeWrite: ((path: string) => void) | null = null;
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    writeFileSync: ((...args: Parameters<typeof actual.writeFileSync>) => {
      written.push(String(args[0]));
      beforeWrite?.(String(args[0]));
      return actual.writeFileSync(...args);
    }) as typeof actual.writeFileSync,
  };
});
import { decisionFor } from "@roboto/core";
import { answerDecision, readDecision, saveDecision } from "../src/decisions.js";
import { setConfig } from "../src/config-cmd.js";
import { init, loadConfig } from "../src/commands.js";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { writeDreamState } from "../src/dream.js";
import { acquireLock, listInstances, readInstances, registerInstance } from "../src/instance.js";
import { pause } from "../src/pause.js";
import { stopCommand } from "../src/stop.js";
import { FileStore, sweepTmp, writeFileAtomic } from "../src/store.js";

const temp = () => mkdtempSync(join(tmpdir(), "roboto-atomic-"));

describe("writeFileAtomic", () => {
  it("writes the exact content and leaves no temp file", () => {
    const dir = temp();
    const file = join(dir, "backlog.md");
    writeFileSync(file, "old");
    writeFileAtomic(file, "new\ncontent é\n");
    expect(readFileSync(file, "utf8")).toBe("new\ncontent é\n");
    expect(readdirSync(dir)).toEqual(["backlog.md"]);
  });

  it("creates the file when it does not exist", () => {
    const dir = temp();
    writeFileAtomic(join(dir, "a.md"), "x");
    expect(readFileSync(join(dir, "a.md"), "utf8")).toBe("x");
  });

  it("two writes to the same file in one tick use different temp files and leave one complete write", () => {
    const dir = temp();
    const file = join(dir, "backlog.md");
    const a = "a".repeat(100_000);
    const b = "b".repeat(50_000);
    written.length = 0;
    writeFileAtomic(file, a);
    writeFileAtomic(file, b);
    const tmps = written.filter((p) => p.startsWith(file) && p.endsWith(".tmp"));
    expect(tmps).toHaveLength(2);
    expect(new Set(tmps).size).toBe(2);
    expect([a, b]).toContain(readFileSync(file, "utf8"));
    expect(readdirSync(dir)).toEqual(["backlog.md"]);
  });

  it.skipIf(process.platform === "win32")("applies the mode even when a stale temp file with a looser mode exists", () => {
    const dir = temp();
    const file = join(dir, "secrets.env");
    beforeWrite = (tmp) => {
      beforeWrite = null;
      writeFileSync(tmp, "stale", { mode: 0o644 });
      chmodSync(tmp, 0o644); // ignore the umask
    };
    try {
      writeFileAtomic(file, "API_KEY=s3cret\n", 0o600);
    } finally {
      beforeWrite = null;
    }
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).toBe("API_KEY=s3cret\n");
    expect(readdirSync(dir)).toEqual(["secrets.env"]);
  });

  it("throws and keeps the old content when the write fails", () => {
    const dir = temp();
    const file = join(dir, "backlog.md");
    writeFileSync(file, "old");
    expect(() => writeFileAtomic(join(dir, "missing", "backlog.md"), "new")).toThrow();
    expect(readFileSync(file, "utf8")).toBe("old");
    expect(readdirSync(dir)).toEqual(["backlog.md"]);
  });
});

describe("sweepTmp", () => {
  const OLD = new Date("2026-01-01T00:00:00Z");
  const age = (file: string, at: Date) => utimesSync(file, at, at);

  it("removes stale temp files and leaves real files, odd names and fresh temp files alone", () => {
    const dir = temp();
    const stale = ["a.json.123.0.tmp", "b.json.4567.12.tmp"];
    for (const n of stale) {
      writeFileSync(join(dir, n), "x");
      age(join(dir, n), OLD);
    }
    writeFileSync(join(dir, "a.json"), "{}");
    writeFileSync(join(dir, "x.tmp"), "keep");
    age(join(dir, "x.tmp"), OLD);
    writeFileSync(join(dir, "fresh.json.1.2.tmp"), "live writer");
    expect(sweepTmp(dir)).toBe(2);
    expect(readdirSync(dir).sort()).toEqual(["a.json", "fresh.json.1.2.tmp", "x.tmp"]);
  });

  it("does not throw when the directory is missing, and skips a directory named like a temp file", () => {
    const dir = temp();
    expect(sweepTmp(join(dir, "nope"))).toBe(0);
    mkdirSync(join(dir, "d.1.2.tmp"));
    age(join(dir, "d.1.2.tmp"), OLD);
    expect(sweepTmp(dir)).toBe(0);
    expect(existsSync(join(dir, "d.1.2.tmp"))).toBe(true);
  });

  it("listInstances sweeps leftover temp files in the instances folder", () => {
    const home = temp();
    mkdirSync(join(home, "instances"));
    const leftover = join(home, "instances", "abc.json.99.0.tmp");
    writeFileSync(leftover, "{");
    age(leftover, OLD);
    expect(listInstances(home, () => true)).toEqual([]);
    expect(existsSync(leftover)).toBe(false);
  });

  it("readInstances leaves temp files alone", () => {
    const home = temp();
    mkdirSync(join(home, "instances"));
    const leftover = join(home, "instances", "abc.json.99.0.tmp");
    writeFileSync(leftover, "{");
    age(leftover, OLD);
    readInstances(home);
    expect(existsSync(leftover)).toBe(true);
  });
});

describe("atomic writes at the call sites", () => {
  const NOW = new Date("2026-11-28T12:00:00Z");
  const noTmp = (dir: string) => readdirSync(dir).filter((f) => f.endsWith(".tmp"));

  it("answerDecision leaves no .tmp file and the reader sees the answer", () => {
    const dir = temp();
    writeFileSync(join(dir, "roboto.toml"), 'backlog = "backlog.md"\n');
    mkdirSync(join(dir, ".roboto"));
    saveDecision(dir, decisionFor({ code: "guard", message: "Msg." }, { id: "d1", now: NOW })!);
    const d = answerDecision(dir, "d1", "2", "ana", NOW);
    expect(d.status).not.toBe("open");
    expect(readDecision(dir, "d1")?.status).toBe(d.status);
    for (const sub of [dir, join(dir, ".roboto"), join(dir, ".roboto", "decisions")]) {
      if (existsSync(sub)) expect(noTmp(sub)).toEqual([]);
    }
  });

  it("saveLastPlan and saveLastPlanError round-trip, overwrite and leave no temp file", () => {
    const dir = temp();
    const store = new FileStore(dir);
    store.saveLastPlan({ head: "abc", done: false, at: "2026-11-28T12:00:00Z" });
    store.saveLastPlan({ head: "def", done: true });
    expect(store.lastPlan()).toEqual({ head: "def", done: true });
    store.saveLastPlanError("first refusal");
    store.saveLastPlanError("second refusal\nline two");
    expect(store.lastPlanError()).toBe("second refusal\nline two");
    expect(readdirSync(store.dir).sort()).toEqual(["last-plan-error.txt", "last-plan.json"]);
    store.saveLastPlanError(null);
    expect(store.lastPlanError()).toBeNull();
    expect(noTmp(store.dir)).toEqual([]);
  });

  it("config set leaves no .tmp file and the reader sees the new value", () => {
    const dir = temp();
    writeFileSync(join(dir, "roboto.toml"), 'backlog = "backlog.md"\n');
    setConfig(dir, "step_delay_seconds", "0", NOW, { line: () => {} } as never, () => false);
    expect(loadConfig(dir).step_delay_seconds).toBe(0);
    expect(noTmp(dir)).toEqual([]);
    expect(noTmp(join(dir, ".roboto"))).toEqual([]);
  });

  it("init, pause and stop write their files and leave no .tmp file", () => {
    const dir = temp();
    mkdirSync(join(dir, ".git"));
    const out = { line: () => {} };
    init(dir, out);
    expect(loadConfig(dir).backlog).toBeTruthy();
    pause(dir, out);
    expect(readFileSync(join(dir, ".roboto", "PAUSE"), "utf8")).toMatch(/^paused /);
    const held = acquireLock(dir, NOW, process.pid, () => true);
    stopCommand(dir, { now: false }, NOW, out, () => true);
    held.release();
    expect(readFileSync(join(dir, ".roboto", "STOP"), "utf8")).toBe(`stop ${NOW.toISOString()}\n`);
    expect(noTmp(dir)).toEqual([]);
    expect(noTmp(join(dir, ".roboto"))).toEqual([]);
  });

  it("a failed dream state write leaves no .tmp file", () => {
    const dir = temp();
    mkdirSync(join(dir, ".roboto", "dream.json"), { recursive: true }); // rename onto a directory fails
    expect(() => writeDreamState(dir, { mergesSince: 1, lastAt: null })).toThrow();
    expect(noTmp(join(dir, ".roboto"))).toEqual([]);
  });

  it("a failed write with a file mode leaves no .tmp file", () => {
    const home = temp();
    mkdirSync(join(home, "secrets.env"), { recursive: true }); // rename onto a directory fails
    expect(() => writeFileAtomic(join(home, "secrets.env"), "API_KEY=s3cret\n", 0o600)).toThrow();
    expect(noTmp(home)).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("a saved secrets file is mode 0o600", () => {
    const home = temp();
    saveSecret(home, "API_KEY", "s3cret");
    expect(statSync(join(home, "secrets.env")).mode & 0o777).toBe(0o600);
    expect(noTmp(home)).toEqual([]);
  });

  it("a failed instance entry write leaves no .tmp file", () => {
    const home = temp();
    const path = join(home, "ws");
    const hash = createHash("sha1").update(resolve(path)).digest("hex").slice(0, 16);
    mkdirSync(join(home, "instances", `${hash}.json`), { recursive: true });
    expect(registerInstance(home, { path, pid: 1, started: NOW.toISOString(), heartbeat: NOW.toISOString() })).toBe(false);
    expect(noTmp(join(home, "instances"))).toEqual([]);
  });
});

describe("appending JSON lines", () => {
  const lines = (file: string) => readFileSync(file, "utf8").split("\n");

  it("events.jsonl and runs.jsonl: a record never glues onto an unfinished last line", () => {
    const dir = temp();
    const store = new FileStore(dir);
    mkdirSync(store.dir, { recursive: true });
    writeFileSync(join(store.dir, "events.jsonl"), '{"type":"half');
    writeFileSync(join(store.dir, "runs.jsonl"), '{"at":"half');
    store.appendActivity({ kind: "wait", text: "w" } as never);
    store.appendRun({ at: "2026-11-28T10:00:00Z", taskKey: "T", merged: true, kind: "merged" });
    const ev = lines(join(store.dir, "events.jsonl"));
    expect(ev).toHaveLength(3);
    expect(() => JSON.parse(ev[0]!)).toThrow();
    expect(JSON.parse(ev[1]!).text).toBe("w");
    const runs = lines(join(store.dir, "runs.jsonl"));
    expect(runs).toHaveLength(3);
    expect(JSON.parse(runs[1]!).taskKey).toBe("T");
  });

  it("a new file and an empty file get no leading blank line", () => {
    const dir = temp();
    const store = new FileStore(dir);
    store.appendRun({ at: "2026-11-28T10:00:00Z", taskKey: "A", merged: false, kind: "idle" });
    expect(lines(join(store.dir, "runs.jsonl"))).toHaveLength(2);
    writeFileSync(join(store.dir, "events.jsonl"), "");
    store.appendActivity({ kind: "wait", text: "w" } as never);
    const ev = lines(join(store.dir, "events.jsonl"));
    expect(ev).toHaveLength(2);
    expect(JSON.parse(ev[0]!).text).toBe("w");
  });
});
