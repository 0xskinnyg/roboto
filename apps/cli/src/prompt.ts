import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import type { Prompter } from "./discord-setup.js";

/** Questions in a terminal. A secret is not echoed. */
export function terminalPrompter(input: NodeJS.ReadableStream, write: (s: string) => void): Prompter & { ask(question: string): Promise<string> } {
  const ask = (question: string, hidden: boolean) =>
    new Promise<string>((done, fail) => {
      let muted = false;
      const sink = new Writable({ write: (chunk, _e, cb) => (muted ? undefined : write(String(chunk)), cb()) });
      const rl = createInterface({ input, output: sink, terminal: Boolean((input as { isTTY?: boolean }).isTTY) });
      rl.once("close", () => fail(new Error("input closed before an answer")));
      write(question);
      muted = hidden;
      rl.question("", (answer) => {
        muted = false;
        if (hidden) write("\n");
        rl.removeAllListeners("close");
        rl.close();
        done(answer);
      });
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
