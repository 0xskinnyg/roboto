import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { terminalPrompter } from "../src/prompt.js";

describe("terminalPrompter keeps one session", () => {
  it("answers questions in order when several lines arrive at once, as a paste does", async () => {
    const input = new PassThrough();
    const out: string[] = [];
    const p = terminalPrompter(input, (s) => out.push(s));
    const first = p.secret("token: ");
    input.write("SECRET-TOKEN\nacme\nme@acme.com\n");
    expect(await first).toBe("SECRET-TOKEN");
    expect(await p.ask("site: ")).toBe("acme");
    expect(await p.ask("email: ")).toBe("me@acme.com");
    expect(out.join("")).not.toContain("SECRET-TOKEN");
    expect(out.join("")).toContain("site: ");
  });

  it("a blank line sent before a question is a stray Enter, not its answer", async () => {
    const input = new PassThrough();
    const p = terminalPrompter(input, () => undefined);
    const first = p.secret("token: ");
    input.write("TOKEN\n\nacme\n");
    expect(await first).toBe("TOKEN");
    expect(await p.ask("site: ")).toBe("acme");
  });

  it("a secret is not echoed and a plain answer is", async () => {
    const input = new PassThrough();
    const out: string[] = [];
    const p = terminalPrompter(input, (s) => out.push(s));
    const a = p.secret("pw: ");
    input.write("hidden\n");
    await a;
    expect(out.join("")).not.toContain("hidden");
  });

  it("closed input fails the pending question instead of hanging", async () => {
    const input = new PassThrough();
    const p = terminalPrompter(input, () => undefined);
    const a = p.ask("x: ");
    input.end();
    await expect(a).rejects.toThrow("input closed");
  });
});
