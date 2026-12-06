import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ps } from "../src/commands.js";
import { entryProblem, listInstances, readInstances, registerInstance } from "../src/instance.js";

const setup = () => {
  const home = mkdtempSync(join(tmpdir(), "roboto-skip-"));
  registerInstance(home, { path: "/work/a", pid: 11, started: "2026-11-28T10:00:00Z", heartbeat: "2026-11-28T10:00:30Z", task: "S1" });
  writeFileSync(join(home, "instances", "corrupt.json"), "{not json");
  return home;
};
const names = (home: string) => readdirSync(join(home, "instances")).sort();

describe("a damaged registry file", () => {
  it("is reported through onSkip, the valid entry is listed, and nothing is deleted", () => {
    const home = setup();
    const before = names(home);
    const skipped: Array<[string, string]> = [];
    const all = readInstances(home, (file, reason) => skipped.push([file, reason]));
    expect(all.map((i) => i.pid)).toEqual([11]);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]![0]).toBe("corrupt.json");
    expect(skipped[0]![1]).not.toBe("");
    expect(names(home)).toEqual(before);
  });

  it("reports a file that parses but is not an instance entry", () => {
    const home = setup();
    writeFileSync(join(home, "instances", "odd.json"), JSON.stringify({ path: "/x" }));
    const skipped: string[] = [];
    readInstances(home, (file) => skipped.push(file));
    expect(skipped).toEqual(["corrupt.json", "odd.json"]);
  });

  it.each([
    ["no started", { path: "/x", pid: 5, heartbeat: "h" }, "started"],
    ["a non-string heartbeat", { path: "/x", pid: 5, started: "s", heartbeat: 7 }, "heartbeat"],
  ])("gives the same verdict in readInstances and listInstances for an entry with %s", (_n, entry, field) => {
    const a = mkdtempSync(join(tmpdir(), "roboto-skip-"));
    const b = mkdtempSync(join(tmpdir(), "roboto-skip-"));
    for (const h of [a, b]) {
      mkdirSync(join(h, "instances"), { recursive: true });
      writeFileSync(join(h, "instances", "bad.json"), JSON.stringify(entry));
    }
    const skipped: Array<[string, string]> = [];
    expect(readInstances(a, (f, r) => skipped.push([f, r]))).toEqual([]);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]![1]).toContain(`"${field}"`);
    expect(entryProblem(entry)).toBe(skipped[0]![1]);
    expect(listInstances(b, () => true)).toEqual([]);
  });

  it("still works without a callback", () => {
    expect(readInstances(setup())).toHaveLength(1);
  });

  it("makes `roboto ps` print one skipped line, and keeps both files", () => {
    const home = setup();
    const l: string[] = [];
    ps(home, () => true, { line: (s = "") => void l.push(s) });
    expect(l).toHaveLength(2);
    expect(l[0]).toContain("/work/a  pid 11  task S1");
    expect(l[1]).toBe("skipped 1 unreadable instance files: corrupt.json");
    expect(names(home)).toHaveLength(2);
  });

  it("prints no skipped line when every file is readable", () => {
    const home = mkdtempSync(join(tmpdir(), "roboto-skip-"));
    registerInstance(home, { path: "/work/a", pid: 11, started: "s", heartbeat: "h" });
    const l: string[] = [];
    ps(home, () => true, { line: (s = "") => void l.push(s) });
    expect(l).toHaveLength(1);
  });
});
