import { describe, expect, it } from "vitest";
import { BacklogError, duplicateKeys, matchesAny, parseBacklog, ready, setStatus } from "../src/index.js";

const TEXT = `# Backlog

## Now
- [ ] A1 First thing
  Do it carefully.
  Then test it.
- [x] A0 Already done
- [ ] A2 Second thing (after: A1)
- [ ] A3 Third thing (after: A0, A9)
- [!] A4 Needs a person

Some prose that is not a task.
- [ ] A5 Fifth (after: A0)
`;

describe("backlog", () => {
  const tasks = parseBacklog(TEXT);

  it("reads status, title, dependencies and body", () => {
    expect(tasks.map((t) => t.key)).toEqual(["A1", "A0", "A2", "A3", "A4", "A5"]);
    expect(tasks[0]).toEqual({ key: "A1", title: "First thing", status: "open", deps: [], body: "Do it carefully.\nThen test it." });
    expect(tasks[1]?.status).toBe("done");
    expect(tasks[2]).toMatchObject({ title: "Second thing", deps: ["A1"] });
    expect(tasks[3]?.deps).toEqual(["A0", "A9"]);
    expect(tasks[4]?.status).toBe("human");
  });

  it("a heading or prose ends a task's body", () => {
    expect(tasks[4]?.body).toBe("");
  });

  it("lists what is ready: open, dependencies done, in file order", () => {
    expect(ready(tasks).map((t) => t.key)).toEqual(["A1", "A5"]); // A2 waits for A1, A3 for A9 which does not exist
  });

  it("changes one status and leaves the rest alone", () => {
    const next = setStatus(TEXT, "A1", "done");
    expect(next).toContain("- [x] A1 First thing");
    expect(next.replace("- [x] A1", "- [ ] A1")).toBe(TEXT);
    expect(ready(parseBacklog(next)).map((t) => t.key)).toEqual(["A2", "A5"]);
  });

  it("can leave a note for a human under the task", () => {
    const next = setStatus(TEXT, "A2", "human", "the reviewer\n blocked it");
    expect(next).toContain("- [!] A2 Second thing (after: A1)\n  Roboto: the reviewer blocked it\n");
    expect(parseBacklog(next).find((t) => t.key === "A2")).toMatchObject({ status: "human", body: "Roboto: the reviewer blocked it" });
  });

  it("refuses a task that is not there", () => {
    expect(() => setStatus(TEXT, "ZZ", "done")).toThrow(BacklogError);
  });
});

describe("globs", () => {
  it("matches the patterns a project protects", () => {
    expect(matchesAny("SPEC.md", ["SPEC.md"])).toBe(true);
    expect(matchesAny("docs/SPEC.md", ["SPEC.md"])).toBe(false);
    expect(matchesAny("agents/executor.md", ["agents/**"])).toBe(true);
    expect(matchesAny("agents/deep/x.md", ["agents/**"])).toBe(true);
    expect(matchesAny("agentsX/x.md", ["agents/**"])).toBe(false);
    expect(matchesAny("src/a.ts", ["**/*.ts"])).toBe(true);
    expect(matchesAny("a.ts", ["**/*.ts"])).toBe(true);
    expect(matchesAny("src/a/b.ts", ["src/*.ts"])).toBe(false);
    expect(matchesAny("src/a.ts", ["src/*.ts"])).toBe(true);
    expect(matchesAny("./SPEC.md", ["SPEC.md"])).toBe(true);
    expect(matchesAny("a.b", ["a.b"])).toBe(true);
    expect(matchesAny("axb", ["a.b"])).toBe(false);
  });
});

describe("duplicate keys", () => {
  const DUP = "- [ ] D1 First copy\n- [ ] D2 Other\n- [ ] D1 Second copy\n- [x] D2 Done copy\n- [ ] D1 Third copy\n";

  it("ready() returns the first copy only", () => {
    const r = ready(parseBacklog(DUP));
    expect(r.map((t) => t.title)).toEqual(["First copy", "Other"]);
  });

  it("duplicateKeys lists each repeated key once", () => {
    expect(duplicateKeys(parseBacklog(DUP))).toEqual(["D1", "D2"]);
  });

  it("a backlog with no duplicates behaves as before", () => {
    const tasks = parseBacklog(TEXT);
    expect(duplicateKeys(tasks)).toEqual([]);
    expect(ready(tasks).map((t) => t.key)).toEqual(["A1", "A5"]);
  });
});
