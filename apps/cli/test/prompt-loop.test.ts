import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { runPromptScreen, type PromptHandlers } from "../src/prompt-loop.js";

function rig(opts: { isTTY?: boolean; animate?: boolean } = {}) {
  const stdin = Object.assign(new EventEmitter(), { raw: false, setRawMode(on: boolean) { this.raw = on; } });
  let out = "";
  let tick = () => {};
  const calls: string[] = [];
  const handlers: PromptHandlers = {
    ask: (t, say) => (calls.push(`ask:${t}`), say("queued")),
    command: (n, say) => (calls.push(n), say(`did ${n}`)),
    status: () => "STATUS",
  };
  const done = runPromptScreen({
    stdin, stdout: { write: (s) => void (out += s) }, isTTY: opts.isTTY ?? true, columns: () => 80,
    animate: opts.animate ?? true, handlers, every: (fn) => ((tick = fn), () => (tick = () => {})),
  });
  const type = (s: string) => stdin.emit("data", Buffer.from(s));
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return { stdin, type, flush, done, calls, out: () => out, clear: () => (out = ""), tick: () => tick() };
}

describe("runPromptScreen", () => {
  it("does nothing without a TTY", async () => {
    const r = rig({ isTTY: false });
    expect(await r.done).toBe(false);
    expect(r.out()).toBe("");
  });
  it("shows the status line and sets raw mode", () => {
    const r = rig();
    expect(r.out()).toContain("STATUS");
    expect(r.stdin.raw).toBe(true);
  });
  it("sends text to ask", async () => {
    const r = rig();
    r.type("fix the bug\r");
    await r.flush();
    expect(r.calls).toEqual(["ask:fix the bug"]);
    expect(r.out()).toContain("queued");
  });
  it.each(["status", "pause", "resume", "stop", "tasks"])("dispatches /%s", async (n) => {
    const r = rig();
    r.type(`/${n}\r`);
    await r.flush();
    expect(r.calls).toEqual([n]);
  });
  it("answers /help and unknown commands with help", async () => {
    const r = rig();
    r.type("/help\r");
    await r.flush();
    expect(r.out()).toContain("Esc or Ctrl-C");
    r.clear();
    r.type("/nope\r");
    await r.flush();
    expect(r.out()).toContain("unknown command /nope");
    expect(r.calls).toEqual([]);
  });
  it.each([["Esc", "\x1b"], ["Ctrl-C", "\x03"]])("%s leaves without stopping", async (_n, key) => {
    const r = rig();
    r.type(key);
    expect(await r.done).toBe(true);
    expect(r.calls).toEqual([]);
    expect(r.stdin.raw).toBe(false);
    expect(r.stdin.listenerCount("data")).toBe(0);
  });
  it("advances the frame on a tick, and stays static with no spiders", () => {
    const a = rig();
    const first = a.out();
    a.clear();
    a.tick();
    expect(a.out()).not.toBe(first);
    const b = rig({ animate: false });
    const f0 = b.out();
    b.clear();
    b.tick();
    expect(b.out()).toBe(f0);
  });
  it("ignores escape sequences such as arrow keys", async () => {
    const r = rig();
    r.type("\x1b[A");
    r.type("\r");
    await r.flush();
    expect(r.calls).toEqual([]);
    expect(r.out()).not.toContain("[A");
  });
  it("draws nothing after leaving while a handler is pending", async () => {
    const stdin = Object.assign(new EventEmitter(), { setRawMode() {} });
    let out = "";
    let release = () => {};
    const done = runPromptScreen({
      stdin, stdout: { write: (s) => void (out += s) }, isTTY: true, columns: () => 80, animate: true,
      every: () => () => {},
      handlers: { ask: () => new Promise<void>((r) => (release = r)), command: () => {}, status: () => "S" },
    });
    stdin.emit("data", Buffer.from("hi\r"));
    stdin.emit("data", Buffer.from("\x1b"));
    await done;
    const after = out;
    release();
    await new Promise((r) => setTimeout(r, 0));
    expect(out).toBe(after);
  });
  it("backspace edits the line", async () => {
    const r = rig();
    r.type("abc\x7f\r");
    await r.flush();
    expect(r.calls).toEqual(["ask:ab"]);
  });
});

describe("bare roboto", () => {
  it("keeps the banner without a TTY on stdin", async () => {
    const { run } = await import("../src/main.js");
    let out = "";
    const code = await run([], {
      stdout: { write: (s) => void (out += s), isTTY: true }, stderr: { write: () => {} }, env: {}, now: () => new Date(0),
      stdin: Object.assign(new EventEmitter(), { isTTY: false }),
    });
    expect(code).toBe(0);
    expect(out).toContain("roboto 0.0.1. Next:");
  });
});
