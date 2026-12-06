import { describe, expect, it } from "vitest";
import { BacklogError, compactBacklog, describeStuck, duplicateKeys, insertAfterPriority, matchesAny, parseBacklog, ready, setStatus, stuckDeps } from "../src/index.js";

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

  it("keeps CRLF line endings when it adds a note", () => {
    const crlf = TEXT.replace(/\n/g, "\r\n");
    const next = setStatus(crlf, "A2", "human", "blocked");
    expect(next).toContain("- [!] A2 Second thing (after: A1)\r\n  Roboto: blocked\r\n");
    expect(next.replace(/\r\n/g, "")).not.toContain("\n");
    expect(next.replace(/\r\n/g, "")).not.toContain("\r");
    expect(parseBacklog(next).find((t) => t.key === "A2")?.status).toBe("human");
  });

  it("replaces an older Roboto note instead of adding another", () => {
    const once = setStatus(TEXT, "A2", "human", "first reason");
    const twice = setStatus(once, "A2", "open", "second reason");
    expect(twice.match(/Roboto:/g)).toHaveLength(1);
    expect(twice).toContain("- [ ] A2 Second thing (after: A1)\n  Roboto: second reason\n");
    expect(twice).not.toContain("first reason");
  });

  it("changes only the mark when there is no note", () => {
    const once = setStatus(TEXT, "A2", "human", "why");
    const next = setStatus(once, "A2", "open");
    expect(next).toBe(once.replace("- [!] A2", "- [ ] A2"));
    expect(parseBacklog(next).map((t) => t.key)).toEqual(["A1", "A0", "A2", "A3", "A4", "A5"]);
  });

  it("refuses a task that is not there", () => {
    expect(() => setStatus(TEXT, "ZZ", "done")).toThrow(BacklogError);
  });
});

describe("insertAfterPriority", () => {
  it("keeps a priority task's body whole when it has a blank line", () => {
    const text = "- [ ] ASK-1 First\n  Para one.\n\n  Para two.\n- [ ] B1 Later\n";
    const next = insertAfterPriority(text, ["- [ ] ASK-2 Second\n  Own body."]);
    const tasks = parseBacklog(next);
    expect(tasks.map((t) => t.key)).toEqual(["ASK-1", "ASK-2", "B1"]);
    expect(tasks[0]?.body).toBe("Para one.\nPara two.");
    expect(tasks[1]?.body).toBe("Own body.");
  });

  it("a blank line before the next task or heading still ends the scan", () => {
    const task = "- [ ] ASK-1 First\n  Para one.\n\n";
    expect(insertAfterPriority(task + "- [ ] B1 Later\n", ["- [ ] ASK-2 Second"])).toBe(
      "- [ ] ASK-1 First\n  Para one.\n- [ ] ASK-2 Second\n\n- [ ] B1 Later\n",
    );
    expect(insertAfterPriority(task + "## Next\n", ["- [ ] ASK-2 Second"])).toBe(
      "- [ ] ASK-1 First\n  Para one.\n- [ ] ASK-2 Second\n\n## Next\n",
    );
    expect(insertAfterPriority("- [ ] ASK-1 First\n  Para one.\n", ["- [ ] ASK-2 Second"])).toBe(
      "- [ ] ASK-1 First\n  Para one.\n- [ ] ASK-2 Second\n",
    );
  });

  it("keeps CRLF line endings on every inserted line", () => {
    const text = "- [ ] ASK-1 First\r\n  Body.\r\n- [ ] B1 Later\r\n";
    const next = insertAfterPriority(text, ["- [ ] ASK-2 Second\n  Own body."]);
    expect(next).toBe("- [ ] ASK-1 First\r\n  Body.\r\n- [ ] ASK-2 Second\r\n  Own body.\r\n- [ ] B1 Later\r\n");
    expect(next.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
  });

  it("does not double a \\r already in an entry, and ends a CRLF file with \\r\\n", () => {
    const next = insertAfterPriority("- [x] D done\r\n", ["- [ ] ASK-1 First\r\n  Body.\r\n"]);
    expect(next).toBe("- [x] D done\r\n- [ ] ASK-1 First\r\n  Body.\r\n");
    expect(insertAfterPriority("- [x] D done\r\n- [x] E", ["- [ ] ASK-1 First"])).toBe("- [x] D done\r\n- [x] E\r\n- [ ] ASK-1 First\r\n");
  });

  it("leaves LF output unchanged", () => {
    expect(insertAfterPriority("- [x] D done\n", ["- [ ] ASK-1 First\n  Body."])).toBe("- [x] D done\n- [ ] ASK-1 First\n  Body.\n");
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

describe("stuckDeps", () => {
  it("reports a key that is not in the backlog", () => {
    const s = stuckDeps(parseBacklog("- [ ] A1 One (after: XYZ)\n- [x] A0 Done\n"));
    expect(s).toEqual({ missing: [{ task: "A1", keys: ["XYZ"] }], cycles: [] });
    expect(describeStuck(s)).toBe("A1 waits for XYZ, which is not in the backlog");
  });

  it("reports a two-task loop once", () => {
    const s = stuckDeps(parseBacklog("- [ ] A (after: B)\n- [ ] B (after: A)\n"));
    expect(s.missing).toEqual([]);
    expect(s.cycles).toEqual([["A", "B"]]);
    expect(describeStuck(s)).toBe("A -> B -> A wait on each other in a loop");
  });

  it("reports a task that waits for itself", () => {
    expect(stuckDeps(parseBacklog("- [ ] A (after: A)\n")).cycles).toEqual([["A"]]);
  });

  it("reports nothing for a healthy chain, or a dependency on a done or human task", () => {
    const s = stuckDeps(parseBacklog("- [x] A0 Done\n- [!] H1 Human\n- [ ] A1 One (after: A0)\n- [ ] A2 Two (after: A1, H1)\n"));
    expect(s).toEqual({ missing: [], cycles: [] });
    expect(describeStuck(s)).toBe("");
  });
});

describe("a task line with a key and no title", () => {
  it("is parsed with an empty title", () => {
    expect(parseBacklog("- [ ] P7")).toEqual([{ key: "P7", title: "", status: "open", deps: [], body: "" }]);
    const [t] = parseBacklog("- [ ] P7 (after: P6)\n");
    expect(t).toMatchObject({ key: "P7", title: "", deps: ["P6"] });
  });

  it("is marked done by setStatus, and listed by ready", () => {
    const text = "- [ ] P7\n- [ ] P8 (after: P7)\n";
    expect(ready(parseBacklog(text)).map((t) => t.key)).toEqual(["P7"]);
    const out = setStatus(text, "P7", "done");
    expect(out).toBe("- [x] P7\n- [ ] P8 (after: P7)\n");
    expect(setStatus("- [ ] P7 (after: P6)\n", "P7", "human", "why")).toBe("- [!] P7 (after: P6)\n  Roboto: why\n");
  });

  it("is seen by insertAfterPriority", () => {
    expect(insertAfterPriority("- [ ] P7\n", ["- [ ] ASK-1 x"])).toBe("- [ ] ASK-1 x\n- [ ] P7\n");
  });
});

describe("body indent", () => {
  it("reads a body indented with one tab or one space", () => {
    const t = parseBacklog("- [ ] T1 One\n\tTabbed line.\n- [ ] T2 Two\n Spaced line.\n");
    expect(t[0]!.body).toBe("Tabbed line.");
    expect(t[1]!.body).toBe("Spaced line.");
  });
  it("ends the body at an unindented line", () => {
    const t = parseBacklog("- [ ] T1 One\n Body.\nProse.\n Not a body.\n");
    expect(t[0]!.body).toBe("Body.");
  });
  it("compactBacklog drops a one-space or one-tab body with its done task", () => {
    const text = "- [x] D1 Done\n one space\n\tone tab\n- [ ] T1 Open\n" + "x".repeat(200);
    const out = compactBacklog(text, 100);
    expect(out).not.toContain("one space");
    expect(out).not.toContain("one tab");
  });
});
