import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import type { Prompter } from "./discord-setup.js";

/** Questions in a terminal. A secret is not echoed. */
export function terminalPrompter(input: NodeJS.ReadableStream, write: (s: string) => void): Prompter & { ask(question: string): Promise<string> } {
  // One interface for the whole session. A new one per question left the old ones attached to the terminal, so every
  // later answer was echoed once more per question already asked, and pasted text could be read by the wrong one.
  let muted = false;
  let rl: ReturnType<typeof createInterface> | undefined;
  let waiting: { done(a: string): void; fail(e: Error): void } | undefined;
  // Lines that arrive before a question is asked (a paste with an extra Enter, several lines at once) wait here.
  const early: string[] = [];
  const sink = new Writable({ write: (chunk, _e, cb) => (muted ? undefined : write(String(chunk)), cb()) });
  const open = () => {
    if (rl) return rl;
    rl = createInterface({ input, output: sink, terminal: Boolean((input as { isTTY?: boolean }).isTTY) });
    rl.on("line", (line) => {
      if (waiting) {
        const w = waiting;
        waiting = undefined;
        w.done(line);
      } else early.push(line);
    });
    rl.on("close", () => {
      rl = undefined;
      const w = waiting;
      waiting = undefined;
      w?.fail(new Error("input closed before an answer"));
    });
    return rl;
  };
  const ask = (question: string, hidden: boolean) =>
    new Promise<string>((done, fail) => {
      const r = open();
      write(question);
      const finish = (answer: string) => {
        muted = false;
        if (hidden) write("\n");
        // Paused, so a finished setup does not keep the process waiting for input.
        r.pause();
        done(answer);
      };
      // A blank line that arrived before the question is a stray Enter, not an answer.
      while (early[0] === "") early.shift();
      if (early.length) return finish(early.shift()!);
      muted = hidden;
      waiting = { done: finish, fail };
      r.resume();
    });
  return {
    secret: (q) => ask(q, true),
    ask: (q) => ask(q, false),
    async choose(q, options) {
      for (;;) {
        write(`${q}\n${options.map((o, i) => `  ${i + 1}) ${o}`).join("\n")}\n`);
        const n = Number((await ask("number: ", false)).trim());
        if (Number.isInteger(n) && n >= 1 && n <= options.length) return n - 1;
        write("Type one of the numbers.\n");
      }
    },
  };
}
