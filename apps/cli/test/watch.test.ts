import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { StepEvent } from "@roboto/core";
import { DemoAgent } from "../src/demo-agent.js";
import { acquireLock } from "../src/instance.js";
import { runCommand } from "../src/run.js";
import { color } from "../src/spiders.js";
import { ENTER, LEAVE, MAX_PARTIAL, Tail, watchCommand } from "../src/watch.js";
import { run, type Env } from "../src/main.js";
import { spiderScene, type Tag } from "../src/spider-art.js";
import { clipVisible, describeTool, emptyState, reduce, renderFrame, spiderPicture, type FrameView, type Mood, type WatchState } from "../src/watch-view.js";

const NOW = new Date("2026-11-27T12:00:30Z");
const plain = color(false);
const ev = (e: object): StepEvent => ({ seq: 1, at: "2026-11-27T12:00:00Z", stepId: "s1", ...e }) as StepEvent;
const act = (kind: "info" | "result" | "wait", text: string, until?: string) => ({ src: "activity" as const, a: { type: "activity" as const, at: "2026-11-27T12:00:00Z", kind, text, until } });
const event = (e: object) => ({ src: "event" as const, e: ev(e) });
const feed = (...inputs: Parameters<typeof reduce>[1][]) => inputs.reduce(reduce, emptyState());

describe("what a tool call means in words", () => {
  it("names the file, command or pattern", () => {
    expect(describeTool("Read", '{"file_path":"src/a.ts"}')).toBe("reading src/a.ts");
    expect(describeTool("Edit", '{"file_path":"src/a.ts"}')).toBe("editing src/a.ts");
    expect(describeTool("Write", '{"file_path":"DEMO.md"}')).toBe("writing DEMO.md");
    expect(describeTool("Bash", '{"command":"pnpm test\\nmore"}')).toBe("running pnpm test");
    expect(describeTool("Grep", '{"pattern":"TODO"}')).toBe('searching for "TODO"');
    expect(describeTool("Glob", '{"pattern":"**/*.ts"}')).toBe("listing files **/*.ts");
  });
  it("copes with a cut or odd input", () => {
    expect(describeTool("Read", '{"file_path":"src/a.')).toBe("reading a file");
    expect(describeTool("Mystery", "")).toBe("using Mystery");
    expect(describeTool("Bash", "{}")).toBe("running a command");
    expect(describeTool("Read", "null")).toBe("reading a file");
    expect(describeTool("Bash", "[1]")).toBe("running a command");
    expect(describeTool("Grep", "5")).toBe(describeTool("Grep", "{}"));
  });
});

describe("the watcher's state", () => {
  it("follows a step: who is working, what they are doing, what happened", () => {
    const s = feed(
      act("info", "  … task T1: Add a parser"),
      event({ type: "step.started", role: "executor", model: "sonnet", cwd: "/w", maxBudgetUsd: 1 }),
      event({ type: "assistant.text", text: "\nI will start with the tests.\nThen more." }),
      event({ type: "tool.call", tool: "Edit", input: '{"file_path":"src/p.ts"}' }),
    );
    expect(s).toMatchObject({ mood: "building", role: "executor", model: "sonnet", task: "T1", doing: "editing src/p.ts" });
    expect(s.recent).toEqual(["task T1: Add a parser", "▶ executor (sonnet)", "“I will start with the tests.”", "· editing src/p.ts"]);
  });
  it("each role has its own mood", () => {
    const mood = (role: string) => feed(event({ type: "step.started", role, model: "m", cwd: "/", maxBudgetUsd: 1 })).mood;
    expect([mood("dispatcher"), mood("executor"), mood("observer"), mood("planner")]).toEqual(["dispatching", "building", "reviewing", "planning"]);
  });
  it("running the checks looks different from building", () => {
    expect(feed(act("info", "  … round 1: running checks")).mood).toBe("checking");
  });
  it("a finished step counts, and a failed tool is shown", () => {
    const s = feed(
      event({ type: "step.started", role: "executor", model: "m", cwd: "/", maxBudgetUsd: 1 }),
      event({ type: "tool.result", ok: false, output: "ENOENT: no such file" }),
      event({ type: "step.finished", result: { outcome: "success", sessionId: "s", numTurns: 2, costUsd: 0.1234, text: "x", errors: [] } }),
    );
    expect(s.steps).toBe(1);
    expect(s.stepStartedAt).toBeUndefined(); // no clock runs once the step is over
    expect(s.stepCostUsd).toBeCloseTo(0.1234);
    expect(s.recent.join("\n")).toContain("that failed: ENOENT");
    expect(s.doing).toBe("executor finished (success, $0.12)");
  });
  it("how a run ended: a merge celebrates, a stop is shown, a rest has a time", () => {
    expect(feed(act("result", "✓ merged T1 (1 round, $0.03, abc)")).mood).toBe("celebrating");
    expect(feed(act("result", "✗ stopped (stall) on T1: stalled")).mood).toBe("stopped");
    const rest = feed(act("wait", "resting before the next task", "2026-11-27T13:00:00Z"));
    expect(rest).toMatchObject({ mood: "resting", restUntil: "2026-11-27T13:00:00Z" });
  });
  it("the next phase wakes it up after a rest or a celebration", () => {
    expect(feed(act("result", "✓ merged T1"), act("info", "  … task T2: Next")).mood).toBe("dispatching");
  });
  it("keeps only the last few lines", () => {
    const s = feed(...Array.from({ length: 20 }, (_, i) => act("info", `line ${i}`)));
    expect(s.recent).toHaveLength(7);
    expect(s.recent.at(-1)).toBe("line 19");
  });
});

describe("the spiders", () => {
  const MOODS: Mood[] = ["dispatching", "building", "reviewing", "planning", "checking", "resting", "celebrating", "stopped", "away"];
  const scene = (mood: Mood, tick: number, cols: number, rows: number, only?: Tag[]) => spiderScene({ mood, tick, cols, rows, ...(only ? { only } : {}) });
  const dots = (lines: string[]) => [...lines.join("")].reduce((n, ch) => n + (ch >= "\u2800" && ch <= "\u28ff" ? ch.charCodeAt(0).toString(2).split("1").length - 1 : 0), 0);

  it("every mood is a picture exactly the size of the screen it is given, and it moves", () => {
    for (const m of MOODS) {
      for (const [cols, rows] of [[120, 28], [80, 20], [40, 10]] as const) {
        const p = scene(m, 5, cols, rows);
        expect(p, `${m} ${cols}x${rows}`).toHaveLength(rows);
        for (const l of p) expect([...l].length).toBeLessThanOrEqual(cols);
      }
      expect(new Set([0, 4, 8, 12, 16].map((t) => scene(m, t, 100, 26).join("\n"))).size, m).toBeGreaterThan(1);
    }
  });
  it("is drawn in braille dots, so the lines can be fine", () => {
    for (const m of MOODS) expect(scene(m, 4, 100, 26).join("\n")).toMatch(/^[\u2800-\u28ff zZ\n]*$/);
  });
  it("holds a pose for half a second, then changes", () => {
    expect(scene("building", 0, 100, 26, ["spider"])).toEqual(scene("building", 3, 100, 26, ["spider"]));
    expect(scene("building", 0, 100, 26, ["spider"])).not.toEqual(scene("building", 4, 100, 26, ["spider"]));
  });
  it("a mother, her young, a web, leaves and the ground, each its own kind of mark", () => {
    const seen = new Map<string, number>();
    spiderScene({ mood: "building", tick: 4, cols: 120, rows: 30, paint: (tag, text) => (seen.set(tag, (seen.get(tag) ?? 0) + 1), text) });
    for (const tag of ["spider", "young", "web", "ground", "leaf", "dew", "prey"]) expect(seen.get(tag) ?? 0, tag).toBeGreaterThan(0);
    expect(dots(scene("building", 4, 120, 30, ["young"]))).toBeGreaterThan(40);
  });
  it("her young are a smaller drawing of her: the same spider, a fifth the size", () => {
    expect(dots(scene("building", 4, 120, 30, ["spider"]))).toBeGreaterThan(dots(scene("building", 4, 120, 30, ["young"])) / 3);
  });
  it("a smaller screen is still a whole picture, with young and web", () => {
    const seen = new Set<string>();
    const p = spiderScene({ mood: "building", tick: 4, cols: 70, rows: 14, paint: (tag, text) => (seen.add(tag), text) });
    expect(p).toHaveLength(14);
    for (const tag of ["spider", "young", "web", "ground"]) expect(seen.has(tag), tag).toBe(true);
  });
  it("a merge wraps the prey; a stop tears the web and crosses her eyes; sleep closes them", () => {
    expect(scene("celebrating", 4, 120, 30, ["prey"])).not.toEqual(scene("building", 4, 120, 30, ["prey"]));
    expect(dots(scene("stopped", 4, 120, 30, ["web"]))).toBeLessThan(dots(scene("building", 4, 120, 30, ["web"])));
    expect(scene("stopped", 4, 120, 30, ["spider"])).not.toEqual(scene("building", 4, 120, 30, ["spider"]));
    expect(scene("resting", 4, 120, 30, ["spider"])).not.toEqual(scene("building", 4, 120, 30, ["spider"]));
  });
  it("colors the web, the grass and the spider apart", () => {
    const tagged = spiderPicture("building", 0, 100, 28, { green: (s) => `<g>${s}</g>`, red: (s) => `<r>${s}</r>`, dim: (s) => `<d>${s}</d>`, bold: (s) => `<b>${s}</b>` }).join("\n");
    for (const mark of ["<d>", "<g>", "<b>"]) expect(tagged).toContain(mark);
  });
});

describe("the screen", () => {
  const view = (o: Partial<FrameView> = {}): FrameView => ({ tick: 0, now: NOW, width: 80, instance: { running: true, paused: false, pid: 77, since: "2026-11-27T10:00:00Z" }, project: "roboto", spentTodayUsd: 1.5, dailyUsd: 5, paint: plain, art: true, ...o });
  const working: WatchState = feed(act("info", "  … task T1: Add a parser"), event({ type: "step.started", role: "executor", model: "sonnet", cwd: "/", maxBudgetUsd: 1 }), event({ type: "tool.call", tool: "Edit", input: '{"file_path":"src/p.ts"}' }));

  it("says who, what, how long and how much", () => {
    const text = renderFrame(working, view()).join("\n");
    expect(text).toContain("● RUNNING  roboto  pid 77");
    expect(text).toContain("today $1.50 of $5.00");
    expect(text).toContain("task T1  executor · sonnet");
    expect(text).toContain("0:30"); // the step started 30 seconds ago
    expect(text).toContain("editing src/p.ts");
    expect(text).toMatch(/[\u2800-\u28ff]{20}/); // the spider and her web
  });
  it("shows the task's title and description under it", () => {
    const text = renderFrame(working, view({ taskInfo: { title: "Add a parser", description: "Parse the file.\nKeep it small." } })).join("\n");
    expect(text).toContain("  Add a parser");
    expect(text).toContain("  Parse the file. Keep it small.");
  });
  it("counts the same line again instead of repeating it", () => {
    const st = feed(act("result", "idle: no task is ready"), act("result", "idle: no task is ready"), act("result", "idle: no task is ready"));
    expect(st.recent.filter((l) => l.includes("idle: no task is ready"))).toEqual(["idle: no task is ready (×3)"]);
    expect(feed(act("result", "a"), act("result", "b")).recent).toEqual(["a", "b"]);
  });
  it("is never taller than the terminal, so a redraw cannot scroll and leave copies of the top line", () => {
    for (const rows of [12, 20, 24, 30, 50, 80]) {
      const lines = renderFrame(working, view({ rows, taskInfo: { title: "A title", description: "word ".repeat(60) } }));
      expect(lines.length).toBeLessThanOrEqual(rows - 1);
      expect(lines.filter((l) => l.includes("RUNNING"))).toHaveLength(1);
      expect(lines[lines.length - 1]).toContain("Ctrl-C leaves"); // the footer survives
    }
  });
  it("separates the picture from the text with a rule", () => {
    expect(renderFrame(working, view({ rows: 40 })).some((l) => /^─{10,}$/.test(l.trim()))).toBe(true);
  });
  it("says nothing more when the task has no description or is unknown", () => {
    const base = renderFrame(working, view()).length;
    expect(renderFrame(working, view({ taskInfo: { title: "", description: "" } })).length).toBe(base);
    expect(renderFrame(working, view({ taskInfo: undefined })).length).toBe(base);
  });
  it("cuts a long description to two lines that fit the width", () => {
    const description = "word ".repeat(100);
    const lines = renderFrame(working, view({ width: 40, taskInfo: { title: "", description } }));
    const shown = lines.filter((l) => l.trim().startsWith("word"));
    expect(shown).toHaveLength(2);
    expect(shown[1]).toMatch(/…$/);
    for (const l of lines) expect([...l].length).toBeLessThanOrEqual(40);
  });

  it("shows it paused, and not running with the way to start it", () => {
    expect(renderFrame(working, view({ instance: { running: true, paused: true, pid: 77, since: "" } })).join("\n")).toContain("● PAUSED");
    const away = renderFrame(emptyState(), view({ instance: { running: false, paused: false } })).join("\n");
    expect(away).toContain("○ not running");
    expect(away).toContain("`roboto run`");
    expect(away).toContain("not running"); // the spider says so too
  });
  it("shows a merge for a few seconds even though Roboto goes straight to resting", () => {
    const s = feed(act("result", "✓ merged T1 (1 round, $0.03, abc)"), act("wait", "resting before the next task", "2026-11-27T13:00:00Z"));
    expect(renderFrame(s, view({ now: new Date("2026-11-27T12:00:03Z") })).join("\n")).toContain("merged!");
    expect(renderFrame(s, view({ now: new Date("2026-11-27T12:00:20Z") })).join("\n")).not.toContain("merged!");
  });
  it("a running Roboto that has not said anything yet is starting, not away", () => {
    const text = renderFrame(emptyState(), view()).join("\n");
    expect(text).toContain("getting started");
    expect(text).not.toContain("not running");
  });
  it("counts down a rest", () => {
    const resting = feed(act("wait", "resting before the next task", "2026-11-27T12:30:30Z"));
    expect(renderFrame(resting, view()).join("\n")).toContain("wakes in 30:00");
  });
  it("colors: running green, paused and not running red", () => {
    const p = color(true);
    expect(renderFrame(working, view({ paint: p }))[0]).toContain("\u001b[32m● RUNNING");
    expect(renderFrame(working, view({ paint: p, instance: { running: true, paused: true, pid: 1, since: "" } }))[0]).toContain("\u001b[31m● PAUSED");
    expect(renderFrame(working, view({ paint: p, instance: { running: false, paused: false } }))[0]).toContain("\u001b[31m○ not running");
  });
  it("no spider in plain mode, and never wider than the terminal", () => {
    expect(renderFrame(working, view({ art: false })).join("\n")).not.toMatch(/[\u2800-\u28ff]{5}/);
    for (const l of renderFrame(working, view({ width: 30 }))) expect([...l.replace(/\u001b\[[0-9;]*m/g, "")].length).toBeLessThanOrEqual(30);
  });
  it("a terminal that reports no width still gets a readable screen", () => {
    expect(renderFrame(working, view({ width: 0 })).join("\n")).toContain("editing src/p.ts");
  });
  it("the animation changes the screen from one moment to the next", () => {
    expect(renderFrame(working, view({ tick: 0 })).join("\n")).not.toBe(renderFrame(working, view({ tick: 4 })).join("\n"));
  });
  it("clipVisible keeps color codes whole", () => {
    const s = color(true).red("a long red sentence here");
    const c = clipVisible(s, 10);
    expect(c.startsWith("\u001b[31m")).toBe(true);
    expect(c.endsWith("\u001b[0m")).toBe(true);
    expect(c.replace(/\u001b\[[0-9;]*m/g, "").length).toBe(10);
  });
});

describe("tailing a file", () => {
  const file = () => join(mkdtempSync(join(tmpdir(), "roboto-tail-")), "f.jsonl");
  it("returns whole lines only, as they arrive", () => {
    const f = file();
    const t = new Tail(f);
    expect(t.poll()).toEqual([]);
    writeFileSync(f, "a\nb");
    expect(t.poll()).toEqual(["a"]);
    appendFileSync(f, "c\nd\n");
    expect(t.poll()).toEqual(["bc", "d"]);
    expect(t.poll()).toEqual([]);
  });
  it("starts from the end of what is already there, and starts over when the file shrinks", () => {
    const f = file();
    writeFileSync(f, "old1\nold2\n");
    const t = new Tail(f);
    t.seekToEnd();
    expect(t.poll()).toEqual([]);
    appendFileSync(f, "new\n");
    expect(t.poll()).toEqual(["new"]);
    writeFileSync(f, "fresh\n");
    expect(t.poll()).toEqual(["fresh"]);
  });
  it.each([["equal size", "new1\nnew2\n"], ["bigger", "new1\nnew2\nnew3\nnew4\n"]])("notices a replaced file of %s", (_n, body) => {
    const f = file();
    writeFileSync(f, "old1\nold2\n");
    const t = new Tail(f);
    expect(t.poll()).toEqual(["old1", "old2"]);
    writeFileSync(f + ".new", body);
    renameSync(f + ".new", f);
    expect(t.poll()).toEqual(body.trim().split("\n"));
  });
  it("drops a line longer than the cap, never keeps more than the cap, and reads the next line", () => {
    const f = file();
    const t = new Tail(f);
    const partialSize = () => (t as unknown as { partial: Buffer }).partial.length;
    writeFileSync(f, "");
    const chunk = "x".repeat(512 * 1024);
    for (let i = 0; i < 4; i++) {
      appendFileSync(f, chunk);
      expect(t.poll()).toEqual([]);
      expect(partialSize()).toBeLessThanOrEqual(MAX_PARTIAL);
    }
    expect(MAX_PARTIAL).toBeLessThan(2 * 1024 * 1024);
    appendFileSync(f, "tail of big\nnext\n");
    expect(t.poll()).toEqual(["next"]);
    appendFileSync(f, "after\n");
    expect(t.poll()).toEqual(["after"]);
  });
  it("drops a 2 MiB line that arrives in one poll", () => {
    const f = file();
    writeFileSync(f, "x".repeat(2 * 1024 * 1024));
    const t = new Tail(f);
    expect(t.poll()).toEqual([]);
    expect((t as unknown as { partial: Buffer }).partial.length).toBeLessThanOrEqual(MAX_PARTIAL);
    appendFileSync(f, "\nok\n");
    expect(t.poll()).toEqual(["ok"]);
  });
  it("reads the tail of a big file without its cut first line", () => {
    const f = file();
    writeFileSync(f, Array.from({ length: 1000 }, (_, i) => `line-${i}`).join("\n") + "\n");
    const lines = new Tail(f).tail(100);
    expect(lines.at(-1)).toBe("line-999");
    expect(lines[0]).toMatch(/^line-\d+$/); // not a half line
  });
  it("keeps the first line when the window starts exactly at a line start", () => {
    const f = file();
    writeFileSync(f, "aaa\nbbb\nccc\n");
    expect(new Tail(f).tail(8)).toEqual(["bbb", "ccc"]);
  });
  it("drops the first line when the window starts mid-line", () => {
    const f = file();
    writeFileSync(f, "aaa\nbbb\nccc\n");
    expect(new Tail(f).tail(7)).toEqual(["ccc"]);
  });
  it("keeps an unfinished last line for poll instead of returning it", () => {
    const f = file();
    writeFileSync(f, '{"a":1}\n{"b"');
    const t = new Tail(f);
    expect(t.tail(1000)).toEqual(['{"a":1}']);
    appendFileSync(f, ":2}\n");
    expect(t.poll()).toEqual(['{"b":2}']);
  });
  it("does not split a multi-byte character between polls", () => {
    const f = file();
    const t = new Tail(f);
    const bytes = Buffer.from("café ok\n", "utf8");
    const cut = bytes.indexOf(0xc3) + 1; // inside the 2-byte é
    writeFileSync(f, bytes.subarray(0, cut));
    expect(t.poll()).toEqual([]);
    appendFileSync(f, bytes.subarray(cut));
    const lines = t.poll();
    expect(lines).toEqual(["café ok"]);
    expect(lines[0]).not.toContain("�");
    expect(lines[0]).not.toContain("\0");
  });
  it("keeps a cut character between tail and poll", () => {
    const f = file();
    const bytes = Buffer.from("a\nhéllo\n", "utf8");
    const cut = bytes.indexOf(0xc3) + 1;
    writeFileSync(f, bytes.subarray(0, cut));
    const t = new Tail(f);
    expect(t.tail(1000)).toEqual(["a"]);
    appendFileSync(f, bytes.subarray(cut));
    expect(t.poll()).toEqual(["héllo"]);
  });
});

const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
function repo() {
  const dir = mkdtempSync(join(tmpdir(), "roboto-watch-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "T");
  git(dir, "config", "user.email", "t@example.com");
  writeFileSync(join(dir, "roboto.toml"), "push_after_merge = false\nstep_delay_seconds = 3600\n");
  writeFileSync(join(dir, "backlog.md"), "# Backlog\n- [ ] T1 First task\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "chore: start");
  return dir;
}

describe("roboto watch", () => {
  const opts = (dir: string, extra: object = {}) => {
    const written: string[] = [];
    return { written, o: { dir, now: () => NOW, signal: new AbortController().signal, sleep: async () => {}, write: (s: string) => void written.push(s), paint: plain, animate: false, width: () => 80, pidAlive: () => false, ...extra } };
  };

  it("one frame after a real run shows what it did", async () => {
    const dir = repo();
    await runCommand({ dir, once: true, fake: true, now: () => new Date("2026-11-27T12:00:00Z"), sleep: async () => {}, runner: new DemoAgent(), signal: new AbortController().signal }, { line: () => {} });
    const { written, o } = opts(dir, { once: true, animate: true });
    await watchCommand(o);
    const text = written.join("");
    expect(text).toContain("○ not running");
    expect(text).toContain("merged T1");
    expect(text).toContain("■ observer success");
  });

  it("ignores lines that are not objects with a string type", async () => {
    const dir = repo();
    mkdirSync(join(dir, ".roboto"), { recursive: true });
    const good = (n: number, text: string) => JSON.stringify(ev({ seq: n, type: "assistant.text", text }));
    writeFileSync(join(dir, ".roboto", "events.jsonl"), ["42", "null", "[]", "{}", '{"type":"assistant.te', good(1, "first valid"), good(2, "second valid")].join("\n") + "\n");
    const out: string[] = [];
    const io: Env = {
      stdout: { write: (s) => void out.push(s), isTTY: false },
      stderr: { write: (s) => void out.push(s) },
      env: { ROBOTO_HOME: mkdtempSync(join(tmpdir(), "roboto-home-")) },
      now: () => NOW,
      sleep: async () => {},
      columns: () => 80,
    };
    expect(await run(["watch", dir, "--once", "--plain"], io)).toBe(0);
    const text = out.join("");
    expect(text).toContain("first valid");
    expect(text).toContain("second valid");
    expect(text).not.toContain("undefined");
    expect(text).not.toContain("42");
    expect(text).not.toContain("assistant.te");
  });

  describe("the task's description", () => {
    const once = async (dir: string) => {
      mkdirSync(join(dir, ".roboto"), { recursive: true });
      appendFileSync(join(dir, ".roboto", "events.jsonl"), JSON.stringify({ type: "activity", at: "2026-11-27T12:00:00Z", kind: "info", text: "  … task T1: First task" }) + "\n");
      const { written, o } = opts(dir, { once: true, animate: false });
      await watchCommand(o);
      return written.join("");
    };
    it("is read from the backlog", async () => {
      const dir = repo();
      writeFileSync(join(dir, "backlog.md"), "# Backlog\n- [ ] T1 First task\n  Do the first thing.\n  Then the second.\n");
      const text = await once(dir);
      expect(text).toContain("  First task");
      expect(text).toContain("Do the first thing. Then the second.");
    });
    it("is left out when the task has none", async () => {
      const text = await once(repo());
      expect(text).toContain("task T1");
      expect(text).not.toContain("Do the first thing");
    });
    it("is left out when the backlog file is missing", async () => {
      const dir = repo();
      rmSync(join(dir, "backlog.md"));
      expect(await once(dir)).toContain("task T1");
    });
  });

  it("follows a run as it happens, in plain lines", async () => {
    const dir = repo();
    mkdirSync(join(dir, ".roboto"), { recursive: true });
    const events = join(dir, ".roboto", "events.jsonl");
    const ctl = new AbortController();
    let calls = 0;
    const { written, o } = opts(dir, {
      signal: ctl.signal,
      sleep: async () => {
        calls++;
        if (calls === 2) appendFileSync(events, JSON.stringify(ev({ type: "step.started", role: "executor", model: "sonnet", cwd: "/", maxBudgetUsd: 1 })) + "\n" + JSON.stringify(ev({ type: "tool.call", tool: "Bash", input: '{"command":"pnpm test"}' })) + "\n");
        if (calls === 4) ctl.abort();
      },
    });
    await watchCommand(o);
    const text = written.join("");
    expect(text).toMatch(/^not running: /);
    expect(text).toContain("▶ executor (sonnet)");
    expect(text).toContain("· running pnpm test");
  });

  it("animates in a terminal: takes the screen, redraws in place, and gives the terminal back", async () => {
    const dir = repo();
    acquireLock(dir, NOW, 77, () => true);
    const ctl = new AbortController();
    let calls = 0;
    const { written, o } = opts(dir, { animate: true, pidAlive: () => true, signal: ctl.signal, sleep: async () => void (++calls === 6 && ctl.abort()) });
    await watchCommand(o);
    expect(written[0]).toBe("\u001b[?1049h\u001b[?25l");
    expect(written.at(-1)).toBe("\u001b[?25h\u001b[?1049l");
    const frames = written.filter((w) => w.startsWith("\u001b[H"));
    expect(frames).toHaveLength(6);
    expect(frames[0]).toContain("● RUNNING");
    expect(frames[0]).not.toBe(frames[4]); // it moved
  });

  it("gives the terminal back even when drawing fails", async () => {
    const dir = repo();
    const { written, o } = opts(dir, { animate: true });
    o.write = (s: string) => {
      written.push(s);
      if (s.startsWith("\u001b[H")) throw new Error("terminal closed");
    };
    await expect(watchCommand(o)).rejects.toThrow("terminal closed");
    expect(written.at(-1)).toBe("\u001b[?25h\u001b[?1049l");
  });
});

describe("what a run leaves for the watcher", () => {
  it("records its phases, its results and its rests", async () => {
    const dir = repo();
    const ctl = new AbortController();
    await runCommand({ dir, once: false, fake: true, now: () => new Date("2026-11-27T12:00:00Z"), sleep: async () => void ctl.abort(), runner: new DemoAgent(), signal: ctl.signal }, { line: () => {} });
    const lines = readFileSync(join(dir, ".roboto", "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((l) => l.type === "activity");
    expect(lines.map((l) => l.kind)).toContain("info");
    expect(lines.find((l) => l.kind === "result")?.text).toContain("✓ merged T1");
    const wait = lines.find((l) => l.kind === "wait");
    expect(wait).toMatchObject({ text: "resting before the next task", until: "2026-11-27T13:00:00.000Z" });
  });
});

describe("roboto run --watch", () => {
  const harness = (tty: boolean) => {
    const out: string[] = [];
    const io: Env = {
      stdout: { write: (s) => void out.push(s), isTTY: tty },
      stderr: { write: (s) => void out.push(s) },
      env: { ROBOTO_HOME: mkdtempSync(join(tmpdir(), "roboto-home-")) }, // never the real ~/.roboto: its machine cap would stop the run
      now: () => new Date(),
      sleep: (ms, signal) => new Promise((r) => { const t = setTimeout(r, Math.min(ms, 5)); signal.addEventListener("abort", () => (clearTimeout(t), r()), { once: true }); }),
      columns: () => 80,
    };
    return { io, out, text: () => out.join("") };
  };

  it("in a terminal: shows the live picture while it works, then gives the screen back with what happened", async () => {
    const dir = repo();
    writeFileSync(join(dir, "roboto.toml"), 'push_after_merge = false\n[checks]\ncommands = ["sleep 0.5"]\n');
    git(dir, "commit", "-qam", "chore: a check that takes a moment");
    const h = harness(true);
    expect(await run(["run", dir, "--once", "--fake", "--watch"], h.io)).toBe(0);
    const text = h.text();
    expect(h.out[0]).toBe(ENTER);
    expect(text.split("\u001b[H").length).toBeGreaterThan(2); // frames were drawn
    expect(text).toContain("Ctrl-C stops after this step.");
    const leave = text.lastIndexOf(LEAVE);
    expect(leave).toBeGreaterThan(0);
    expect(text.slice(leave)).toContain("✓ merged T1"); // the result is left in the terminal
    expect(text.slice(0, leave)).not.toContain("roboto run "); // the log is not mixed into the picture
  });

  it("without a terminal, or with --no-spiders, it is the usual log", async () => {
    for (const [tty, extra] of [[false, []], [true, ["--no-spiders"]]] as const) {
      const dir = repo();
      const h = harness(tty);
      expect(await run([...extra, "run", dir, "--once", "--fake", "--watch"], h.io)).toBe(0);
      expect(h.text()).not.toContain(ENTER);
      expect(h.text()).toContain("✓ merged T1");
    }
  });

  it("a run that cannot start still gives the screen back and says why", async () => {
    const dir = repo();
    acquireLock(dir, new Date(), process.pid, () => true);
    const h = harness(true);
    expect(await run(["run", dir, "--once", "--fake", "--watch"], h.io)).toBe(1);
    const text = h.text();
    expect(text.lastIndexOf(LEAVE)).toBeGreaterThan(0);
    expect(text.slice(text.lastIndexOf(LEAVE))).toContain("already running in this workspace");
  });
});
