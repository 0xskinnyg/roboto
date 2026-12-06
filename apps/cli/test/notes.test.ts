import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileStore } from "../src/store.js";
import { emptyState, reduce } from "../src/watch-view.js";

const AT = "2026-11-28T10:00:00Z";

describe("long text is kept whole in a file", () => {
  afterEach(() => vi.useRealTimers());

  it("two stores over one project do not overwrite each other's notes", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(AT));
    const dir = mkdtempSync(join(tmpdir(), "roboto-notes-"));
    const a = new FileStore(dir);
    const b = new FileStore(dir);
    a.appendEvent({ type: "assistant.text", text: "from a\n" + "aaa ".repeat(40) } as never);
    b.appendEvent({ type: "assistant.text", text: "from b\n" + "bbb ".repeat(40) } as never);
    const files = readdirSync(join(dir, ".roboto", "notes"));
    expect(files).toHaveLength(2);
    const texts = files.map((f) => readFileSync(join(dir, ".roboto", "notes", f), "utf8"));
    expect(texts[0]).not.toBe(texts[1]);
    expect(texts.join()).toContain("aaa");
    expect(texts.join()).toContain("bbb");
  });

  it("writes a note for a long or multi-line message and points to it", () => {
    const dir = mkdtempSync(join(tmpdir(), "roboto-notes-"));
    const store = new FileStore(dir);
    const text = "First line\n" + "detail ".repeat(40);
    store.appendActivity({ type: "activity", at: AT, kind: "result", text: `✗ stopped (human) on S2: ${text}` });
    store.appendActivity({ type: "activity", at: AT, kind: "info", text: "short" });
    const lines = readFileSync(join(dir, ".roboto", "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines[0].file).toMatch(/^\.roboto\/notes\/.+\.md$/);
    expect(lines[1].file).toBeUndefined();
    expect(existsSync(join(dir, lines[0].file))).toBe(true);
    expect(readFileSync(join(dir, lines[0].file), "utf8")).toContain("detail detail");
  });

  it("shows a link line under the item and counts both lines", () => {
    const s = reduce(emptyState(), { src: "activity", a: { type: "activity", at: AT, kind: "result", text: "✗ stopped (human) on S2: why", file: ".roboto/notes/x.md" } });
    expect(s.recent.slice(-2)).toEqual(["✗ stopped (human) on S2: why", "  ↳ full text: .roboto/notes/x.md"]);
    expect(s.count).toBe(2);
  });
});
