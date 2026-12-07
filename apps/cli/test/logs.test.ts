import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { logsCommand } from "../src/logs.js";

const text = (n: number) => JSON.stringify({ seq: n, at: "2026-11-27T12:00:00Z", stepId: "s1", type: "assistant.text", text: `event ${n}` });

function project(lines: string[] | null): string {
  const dir = mkdtempSync(join(tmpdir(), "roboto-logs-"));
  mkdirSync(join(dir, ".roboto"));
  if (lines) writeFileSync(join(dir, ".roboto", "events.jsonl"), lines.map((l) => l + "\n").join(""));
  return dir;
}
const collect = () => {
  const lines: string[] = [];
  return { lines, out: { line: (s = "") => void lines.push(s) } };
};

describe("roboto logs", () => {
  it("prints everything when there are fewer events than the count", async () => {
    const { lines, out } = collect();
    await logsCommand({ dir: project([text(1), text(2)]), count: 30 }, out);
    expect(lines).toEqual(["event 1", "event 2"]);
  });

  it("prints only the last N", async () => {
    const { lines, out } = collect();
    await logsCommand({ dir: project([1, 2, 3, 4, 5].map(text)), count: 2 }, out);
    expect(lines).toEqual(["event 4", "event 5"]);
  });

  it("skips corrupt and blank lines, and activity lines", async () => {
    const { lines, out } = collect();
    const activity = JSON.stringify({ type: "activity", at: "x", kind: "info", text: "hi" });
    await logsCommand({ dir: project([text(1), "{not json", "", activity, text(2)]), count: 30 }, out);
    expect(lines).toEqual(["event 1", "event 2"]);
  });

  it("reads only a window from the end of a big file and prints the last N in order, with no cut line", async () => {
    const { lines, out } = collect();
    const all = Array.from({ length: 200 }, (_, i) => text(i + 1));
    await logsCommand({ dir: project(all), count: 5, windowBytes: 600 }, out);
    expect(lines).toEqual(["event 196", "event 197", "event 198", "event 199", "event 200"]);
  });

  it("grows the window when it holds fewer than N events", async () => {
    const { lines, out } = collect();
    const all = Array.from({ length: 50 }, (_, i) => text(i + 1));
    await logsCommand({ dir: project(all), count: 20, windowBytes: 300 }, out);
    expect(lines).toEqual(Array.from({ length: 20 }, (_, i) => `event ${i + 31}`));
  });

  it("says so in a workspace with no events file", async () => {
    const dir = project(null);
    writeFileSync(join(dir, "roboto.toml"), "");
    const { lines, out } = collect();
    await logsCommand({ dir, count: 30 }, out);
    expect(lines).toEqual(["no events yet."]);
  });

  it.each([false, true])("rejects a folder that is not a workspace (follow: %s)", async (follow) => {
    const dir = project(null);
    const { lines, out } = collect();
    const abort = new AbortController();
    const sleep = async () => abort.abort();
    await expect(logsCommand({ dir, count: 30, follow, signal: abort.signal, sleep }, out)).rejects.toThrow(`no roboto.toml in ${dir}. Run: roboto init ${dir}`);
    expect(lines).toEqual([]);
  });

  it("rejects a path that does not exist", async () => {
    const dir = join(project(null), "typo");
    const { out } = collect();
    await expect(logsCommand({ dir, count: 30 }, out)).rejects.toThrow(`no roboto.toml in ${dir}`);
  });

  it("with follow, prints a line appended after the start until aborted", async () => {
    const dir = project([text(1)]);
    const { lines, out } = collect();
    const abort = new AbortController();
    let polls = 0;
    const sleep = async () => {
      if (++polls === 1) appendFileSync(join(dir, ".roboto", "events.jsonl"), text(2) + "\n");
      else abort.abort();
    };
    await logsCommand({ dir, count: 30, follow: true, signal: abort.signal, sleep }, out);
    expect(lines).toEqual(["event 1", "event 2"]);
  });
});
