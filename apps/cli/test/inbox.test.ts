import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { STATE_DIR } from "../src/commands.js";
import { appendInbox, takeInbox } from "../src/inbox.js";

let dir: string;
const inboxFile = () => join(dir, STATE_DIR, "inbox.md");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "roboto-inbox-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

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
});
