/** The bare-`roboto` prompt screen loop. Streams and the timer come in, so tests drive it with fakes. */

import { SPIDER_FRAME_COUNT } from "./prompt-art.js";
import { parsePromptInput, renderPromptScreen, type PromptCommandName } from "./prompt-ui.js";

export interface PromptStdin {
  setRawMode?(on: boolean): unknown;
  resume?(): unknown;
  pause?(): unknown;
  on(event: "data", fn: (chunk: Buffer | string) => void): unknown;
  off(event: "data", fn: (chunk: Buffer | string) => void): unknown;
}

export interface PromptHandlers {
  /** Plain text: becomes a task. */
  ask(text: string, say: (line: string) => void): void | Promise<void>;
  /** A slash command, except /help (which the loop answers itself). */
  command(name: Exclude<PromptCommandName, "help">, say: (line: string) => void): void | Promise<void>;
  /** The live status line, read on every redraw. */
  status(): string;
}

export interface PromptScreenOptions {
  stdin: PromptStdin;
  stdout: { write(s: string): unknown };
  isTTY: boolean;
  /** Starts a repeating timer; returns its cancel function. */
  every: (fn: () => void, ms: number) => () => void;
  frameMs?: number;
  columns: () => number;
  animate: boolean;
  handlers: PromptHandlers;
}

export const PROMPT_HELP = "/status  /pause  /resume  /stop  /tasks  /help  (Esc or Ctrl-C leaves; Roboto keeps running). Anything else is a new task.";

const CLEAR = "\x1b[2J\x1b[H";

/** Runs the screen until Esc or Ctrl-C. Returns false (and draws nothing) when there is no TTY. */
export async function runPromptScreen(o: PromptScreenOptions): Promise<boolean> {
  if (!o.isTTY) return false;
  let frame = 0;
  let buf = "";
  let notes: string[] = [];
  let busy = false;
  let closed = false;

  const draw = () => {
    if (closed) return;
    const lines = renderPromptScreen({ frame, status: o.handlers.status(), animate: o.animate, width: o.columns() });
    const prompt = lines.pop() ?? "> ";
    o.stdout.write(CLEAR + [...lines, ...notes.slice(-6), prompt + buf].join("\n"));
  };

  return new Promise<boolean>((done) => {
    let cancel = () => {};
    const leave = () => {
      closed = true;
      cancel();
      o.stdin.off("data", onData);
      o.stdin.setRawMode?.(false);
      o.stdin.pause?.();
      o.stdout.write("\n");
      done(true);
    };
    const say = (l: string) => void notes.push(l);
    const submit = async (line: string) => {
      const p = parsePromptInput(line);
      notes = [];
      busy = true;
      try {
        if (p.kind === "ask") await o.handlers.ask(p.text, say);
        else if (p.kind === "command") {
          if (p.name === "help") say(PROMPT_HELP);
          else await o.handlers.command(p.name, say);
        } else if (p.kind === "unknown") say(`unknown command /${p.name}. ${PROMPT_HELP}`);
      } catch (e) {
        say(e instanceof Error ? e.message : String(e));
      }
      busy = false;
      if (!closed) draw();
    };
    function onData(chunk: Buffer | string) {
      const s = String(chunk);
      if (closed) return;
      if (s === "\x03" || s === "\x1b") return leave();
      // An escape sequence (arrow keys and the like) is not input: drop the whole chunk.
      if (s.startsWith("\x1b")) return;
      for (const ch of s) {
        if (ch === "\x03") return leave();
        if (ch === "\r" || ch === "\n") {
          const line = buf;
          buf = "";
          if (!busy) void submit(line);
        } else if (ch === "\x7f" || ch === "\b") buf = buf.slice(0, -1);
        else if (ch >= " " && ch !== "\x7f") buf += ch;
      }
      draw();
    }
    o.stdin.setRawMode?.(true);
    o.stdin.resume?.();
    o.stdin.on("data", onData);
    cancel = o.every(() => {
      if (o.animate) frame = (frame + 1) % SPIDER_FRAME_COUNT;
      if (!busy) draw();
    }, o.frameMs ?? 400);
    draw();
  });
}
