import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { STATE_DIR } from "../src/commands.js";
import { appendInbox, commitInbox, takeInbox } from "../src/inbox.js";
import { run, type Env } from "../src/main.js";

let dir: string;
const inboxFile = () => join(dir, STATE_DIR, "inbox.md");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "roboto-inbox-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("takeInbox", () => {
  it("skips blank and whitespace-only lines, keeping order", () => {
    mkdirSync(join(dir, STATE_DIR), { recursive: true });
    writeFileSync(inboxFile(), "a\n\n   \nb\n");
    expect(takeInbox(dir).split("\n").filter((l) => l !== "")).toEqual(["a", "b"]);
  });

  it("returns nothing for an all-blank inbox, and commit removes the taking file", () => {
    mkdirSync(join(dir, STATE_DIR), { recursive: true });
    writeFileSync(inboxFile(), "\n  \n\t\n");
    expect(takeInbox(dir)).toBe("");
    commitInbox(dir);
    expect(existsSync(join(dir, STATE_DIR, "inbox.taking"))).toBe(false);
    expect(takeInbox(dir)).toBe("");
  });
});

describe("appendInbox", () => {
  it("does not glue a new line onto an unfinished last line", () => {
    mkdirSync(join(dir, STATE_DIR), { recursive: true });
    writeFileSync(inboxFile(), "a");
    appendInbox(dir, "b");
    expect(takeInbox(dir).split("\n").filter(Boolean)).toEqual(["a", "b"]);
  });

  it("works on a missing inbox", () => {
    appendInbox(dir, "a");
    expect(readFileSync(inboxFile(), "utf8")).toBe("a\n");
  });

  it("works on an empty inbox, with no leading blank line", () => {
    mkdirSync(join(dir, STATE_DIR), { recursive: true });
    writeFileSync(inboxFile(), "");
    appendInbox(dir, "a");
    expect(readFileSync(inboxFile(), "utf8")).toBe("a\n");
  });

  it("adds no blank line after a finished line", () => {
    appendInbox(dir, "a");
    appendInbox(dir, "b");
    expect(readFileSync(inboxFile(), "utf8")).toBe("a\nb\n");
  });

  it("does nothing for blank text", () => {
    for (const text of ["", "   ", "\n\r\n\t"]) appendInbox(dir, text);
    expect(existsSync(inboxFile())).toBe(false);
    appendInbox(dir, "a");
    appendInbox(dir, "  \n ");
    expect(readFileSync(inboxFile(), "utf8")).toBe("a\n");
  });

  it("keeps multi-line text on one line, one line per call", () => {
    appendInbox(dir, "a\nb\r\nc");
    appendInbox(dir, "d\n\ne");
    expect(readFileSync(inboxFile(), "utf8")).toBe("a b c\nd e\n");
  });

  it("writes @reopen KEY as is", () => {
    appendInbox(dir, "@reopen IMP-1");
    appendInbox(dir, "  @reopen\nIMP-2 ");
    expect(readFileSync(inboxFile(), "utf8")).toBe("@reopen IMP-1\n@reopen IMP-2\n");
  });
});

describe("roboto ask", () => {
  const ask = async (...words: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const io: Env = { stdout: { write: (s) => out.push(s) }, stderr: { write: (s) => err.push(s) }, env: {}, now: () => new Date("2026-11-27T12:00:00Z") };
    const code = await run(["ask", "-d", dir, ...(words.length ? words : ["add", "a", "README"])], io);
    return { code, out: out.join(""), err: err.join("") };
  };

  it("fails in a folder without roboto.toml and creates nothing", async () => {
    const r = await ask();
    expect(r.code).not.toBe(0);
    expect(r.err).toContain(`no roboto.toml in ${dir}. Run: roboto init ${dir}`);
    expect(r.out).not.toContain("queued");
    expect(existsSync(join(dir, STATE_DIR))).toBe(false);
  });

  it.each([["  "], [""], [" ", "\t\n"]])("refuses blank text and queues nothing: %j", async (...words) => {
    writeFileSync(join(dir, "roboto.toml"), "");
    const r = await ask(...words);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("Say what to do: `roboto ask <text>`");
    expect(r.out).not.toContain("queued");
    expect(existsSync(inboxFile())).toBe(false);
  });

  it("queues the line in a workspace", async () => {
    writeFileSync(join(dir, "roboto.toml"), "");
    const r = await ask();
    expect(r.code).toBe(0);
    expect(r.out).toContain("queued");
    expect(readFileSync(inboxFile(), "utf8")).toBe("add a README\n");
  });
});
