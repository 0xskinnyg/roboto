import { describe, expect, it } from "vitest";
import { KEY, MAX_BODY, MAX_PLAN_TASKS, MAX_TITLE, stripLabelMarkup } from "../src/plan.js";
import { applyDrops, compactBacklog, goalOf, nextImproveKey, parsePlan, planPrompt, ready, renderPlan, parseBacklog, type Task } from "../src/index.js";

const existing = (text: string): Task[] => parseBacklog(text);
const GOOD = `GOAL: A working CLI with tests.
- [ ] P1 Add a test runner
  Install vitest and add one passing test.
- [ ] P2 Add the parser (after: P1)
  Write parse() and test it.
- [!] P3 Choose a license
  Needs a decision from the owner.`;

describe("parsePlan", () => {
  it("reads a goal and tasks", () => {
    const p = parsePlan(GOOD, []);
    expect(p).toMatchObject({ ok: true, done: false, goal: "A working CLI with tests." });
    if (!p.ok || p.done) throw new Error("expected a plan");
    expect(p.tasks.map((t) => [t.key, t.status, t.deps])).toEqual([["P1", "open", []], ["P2", "open", ["P1"]], ["P3", "human", []]]);
    expect(p.tasks[0]!.body).toBe("Install vitest and add one passing test.");
  });
  it("accepts a plan wrapped in a code fence or after some prose", () => {
    expect(parsePlan("Here is the plan:\n```\n" + GOOD + "\n```", []).ok).toBe(true);
  });
  it("reads DONE as nothing left to do", () => {
    expect(parsePlan("DONE: the README is fully implemented.", [])).toEqual({ ok: true, done: true, why: "the README is fully implemented.", drops: [] });
  });
  it("does not read an indented DONE line in a task body as the planner's DONE", () => {
    expect(parsePlan("- [ ] P1 Do it\n  DONE: all tests pass", [])).toMatchObject({ ok: false, error: expect.stringContaining("no GOAL") });
    expect(parsePlan("DONE: nothing left", [])).toMatchObject({ ok: true, done: true, why: "nothing left" });
  });
  it("does not read an indented GOAL line in a task body as the goal", () => {
    const p = parsePlan("GOAL: real\n- [ ] P1 Do it\n  GOAL: x", []);
    expect(p).toMatchObject({ ok: true, done: false, goal: "real" });
  });
  it("keeps a DONE reason that runs over several lines", () => {
    expect(parsePlan("DONE: a\nb", [])).toEqual({ ok: true, done: true, why: "a b", drops: [] });
    expect(parsePlan("DONE:\nreason on the next line", [])).toEqual({ ok: true, done: true, why: "reason on the next line", drops: [] });
  });
  it("keeps DROP lines out of a multi-line DONE reason", () => {
    const existing = parseBacklog("- [!] H1 Stuck\n");
    expect(parsePlan("DONE: a\nb\nDROP: H1 - gone\n", existing)).toMatchObject({ ok: true, done: true, why: "a b", drops: [{ key: "H1", why: "gone" }] });
  });
  it("refuses an answer with no goal, no tasks, or an empty goal", () => {
    expect(parsePlan("- [ ] P1 Do it", [])).toMatchObject({ ok: false, error: expect.stringContaining("no GOAL") });
    expect(parsePlan("GOAL: x", [])).toMatchObject({ ok: false, error: expect.stringContaining("no tasks") });
    expect(parsePlan("GOAL:\n- [ ] P1 Do it", [])).toMatchObject({ ok: false, error: expect.stringContaining("empty") });
    expect(parsePlan("", []).ok).toBe(false);
  });
  it("refuses a GOAL line with no task lines and no DONE, with a clear reason, never a plan with zero tasks", () => {
    for (const answer of ["GOAL: x", "GOAL: x\n", "GOAL: x\r\n", "Here is my plan:\nGOAL: x\nSome prose, no tasks."]) {
      expect(parsePlan(answer, [])).toEqual({ ok: false, error: "the plan has a goal but no tasks" });
    }
  });
  it("accepts a GOAL label wrapped in bold or backticks, and a valid task after it", () => {
    for (const label of ["**GOAL:**", "**GOAL**:", "__GOAL:__", "`GOAL:`", "`GOAL`:"]) {
      expect(parsePlan(`${label} x\n- [ ] P1 Do it\n  Details.`, [])).toMatchObject({ ok: true, done: false, goal: "x", tasks: [{ key: "P1" }] });
    }
  });
  it("accepts a DONE label wrapped in bold or backticks", () => {
    expect(parsePlan("**DONE:** why", [])).toEqual({ ok: true, done: true, why: "why", drops: [] });
    expect(parsePlan("`DONE:` why", [])).toEqual({ ok: true, done: true, why: "why", drops: [] });
  });
  it("reads a DROP key wrapped in bold or backticks", () => {
    const ex = parseBacklog("- [!] IMP-5 Stuck\n");
    for (const line of ["DROP: **IMP-5** - why", "DROP: `IMP-5` - why", "DROP: IMP-5 - why"]) {
      expect(parsePlan(`${line}\nDONE: x`, ex)).toMatchObject({ ok: true, done: true, drops: [{ key: "IMP-5", why: "why" }] });
    }
  });

  it("reads a DROP key in a matching pair of markers, and not one in mismatched or one-sided markers", () => {
    const ex = parseBacklog("- [!] IMP-3 Stuck\n");
    for (const key of ["**IMP-3**", "__IMP-3__", "`IMP-3`"]) {
      expect(parsePlan(`DROP: ${key} - why\nDONE: x`, ex)).toMatchObject({ ok: true, done: true, drops: [{ key: "IMP-3", why: "why" }] });
    }
    for (const key of ["**IMP-3`", "**IMP-3", "IMP-3**", "__IMP-3**"]) {
      expect(parsePlan(`DROP: ${key} - why\nDONE: x`, ex)).toMatchObject({ ok: true, done: true, drops: [] });
    }
  });

  it("reads a DROP key followed by a colon, with or without a space before the reason", () => {
    const ex = parseBacklog("- [!] IMP-5 Stuck\n");
    for (const line of ["DROP: IMP-5: why", "DROP: IMP-5:why", "DROP: **IMP-5:** why", "DROP: **IMP-5**: why", "DROP: `IMP-5:` why"]) {
      expect(parsePlan(`${line}\nDONE: x`, ex)).toMatchObject({ ok: true, done: true, drops: [{ key: "IMP-5", why: "why" }] });
    }
    expect(parsePlan("DROP: IMP-5\nDONE: x", ex)).toEqual({ ok: false, error: "DROP IMP-5 has no reason" });
    expect(parsePlan("DROP: IMP-5:\nDONE: x", ex)).toEqual({ ok: false, error: "DROP IMP-5 has no reason" });
  });

  it("a wrapped DROP key that is still invalid stays unmatched, and IMP-5-why is not split", () => {
    const ex = parseBacklog("- [!] IMP-5 Stuck\n");
    expect(parsePlan("DROP: **5x** - why\nDONE: x", ex)).toMatchObject({ ok: true, done: true, drops: [] });
    expect(parsePlan("DROP: IMP-5-why\nDONE: x", ex)).toMatchObject({ ok: false });
  });

  it("a DROP line whose key is 17 characters is ignored, and does not refuse the plan", () => {
    const ex = parseBacklog("- [!] IMP-5 Stuck\n");
    const long = "ABCDEFGHIJKLMNOPQ";
    expect(long).toHaveLength(17);
    expect(parsePlan(`DROP: ${long} - why\nGOAL: g\n- [ ] IMP-1 New`, ex)).toMatchObject({ ok: true, done: false, drops: [] });
    expect(parsePlan(`DROP: ${long} - why\nDONE: nothing more`, ex)).toEqual({ ok: true, done: true, why: "nothing more", drops: [] });
  });

  it("a DROP key of 16 characters is still read, so the cut-off is at 17", () => {
    const ex = parseBacklog("- [!] IMP-5 Stuck\n");
    expect(parsePlan("DROP: ABCDEFGHIJKLMNOP - why\nDONE: x", ex)).toMatchObject({ ok: false, error: expect.stringContaining("not a task waiting for a person") });
  });

  it("a DROP label wrapped in bold still needs a [!] task", () => {
    expect(parsePlan("**DROP:** H1 - gone\n**DONE:** x", parseBacklog("- [!] H1 Stuck\n"))).toMatchObject({ ok: true, done: true, drops: [{ key: "H1", why: "gone" }] });
    expect(parsePlan("**DROP:** P9 - gone\n**DONE:** x", parseBacklog("- [ ] P9 Open\n"))).toMatchObject({ ok: false, error: expect.stringContaining("not a task waiting for a person") });
  });
  it("leaves bold text inside a task description unchanged", () => {
    const p = parsePlan("GOAL: x\n- [ ] P1 Do it\n  Use **GOAL:** and `DONE:` as words.\n  **DONE:** stays.", []);
    if (!p.ok || p.done) throw new Error("expected a plan");
    expect(p.tasks[0]!.body).toBe("Use **GOAL:** and `DONE:` as words.\n**DONE:** stays.");
  });
  it("keeps the first maxTasks tasks of an oversized plan and drops the rest", () => {
    const many = "GOAL: g\n" + Array.from({ length: 10 }, (_, i) => `- [ ] P${i + 1} Task ${i}`).join("\n");
    const p = parsePlan(many, []);
    if (!p.ok || p.done) throw new Error("expected a plan");
    expect(p.tasks.map((t) => t.key)).toEqual(["P1", "P2", "P3", "P4", "P5", "P6", "P7", "P8"]);
    const q = parsePlan(many, [], 3);
    if (!q.ok || q.done) throw new Error("expected a plan");
    expect(q.tasks.map((t) => t.key)).toEqual(["P1", "P2", "P3"]);
    expect(parsePlan(many, [], 10)).toMatchObject({ ok: true });
  });
  it("a dropped task that waits for an earlier task causes no error", () => {
    const text = "GOAL: g\n- [ ] P1 A\n- [ ] P2 B (after: P1)\n- [ ] P3 C (after: P1)\n- [ ] P4 D (after: P2)";
    const p = parsePlan(text, [], 2);
    if (!p.ok || p.done) throw new Error("expected a plan");
    expect(p.tasks.map((t) => [t.key, t.deps])).toEqual([["P1", []], ["P2", ["P1"]]]);
  });
  it("with maxTasks = 2, a four-task plan keeps tasks 1 and 2 in order, and task 2 still waits for task 1", () => {
    const p = parsePlan("GOAL: g\n- [ ] P1 A\n- [ ] P2 B (after: P1)\n- [ ] P3 C (after: P2)\n- [ ] P4 D", [], 2);
    expect(p.ok).toBe(true);
    if (!p.ok || p.done) throw new Error("expected a plan");
    expect(p.tasks.map((t) => [t.key, t.deps])).toEqual([["P1", []], ["P2", ["P1"]]]);
  });
  it("with maxTasks = 2, a four-task plan whose kept task waits for a cut task is refused", () => {
    const p = parsePlan("GOAL: g\n- [ ] P1 A\n- [ ] P2 B (after: P4)\n- [ ] P3 C\n- [ ] P4 D", [], 2);
    expect(p).toMatchObject({ ok: false, error: expect.stringContaining("not an earlier task") });
  });
  it("keeps exactly the first two tasks of a three-task plan", () => {
    const p = parsePlan("GOAL: g\n- [ ] P1 A\n- [ ] P2 B\n- [ ] P3 C", [], 2);
    if (!p.ok || p.done) throw new Error("expected a plan");
    expect(p.tasks.map((t) => t.key)).toEqual(["P1", "P2"]);
  });
  it("a kept task that waits for a cut task is refused: a cut task is not an earlier task", () => {
    expect(parsePlan("GOAL: g\n- [ ] P1 A\n- [ ] P2 B (after: P3)\n- [ ] P3 C", [], 2)).toEqual({ ok: false, error: "P2 waits for P3, which is not an earlier task" });
  });
  it("a broken rule in a cut task does not refuse the plan", () => {
    const p = parsePlan("GOAL: g\n- [ ] P1 A\n- [ ] P2 B\n- [ ] 1bad C\n- [x] P4 D\n- [ ] P1 E", [], 2);
    if (!p.ok || p.done) throw new Error("expected a plan");
    expect(p.tasks.map((t) => t.key)).toEqual(["P1", "P2"]);
  });
  it("a broken rule inside the kept tasks still refuses the whole plan", () => {
    expect(parsePlan("GOAL: g\n- [ ] P1 A\n- [ ] P1 B\n- [ ] P3 C", [], 2)).toMatchObject({ ok: false, error: expect.stringContaining("P1 is already used") });
  });
  it("refuses an id that is taken, in the plan or in the backlog", () => {
    expect(parsePlan("GOAL: g\n- [ ] P1 A\n- [ ] P1 B", [])).toMatchObject({ ok: false, error: expect.stringContaining("P1 is already used") });
    expect(parsePlan("GOAL: g\n- [ ] S1 A", existing("- [x] S1 Old"))).toMatchObject({ ok: false, error: expect.stringContaining("S1 is already used") });
  });
  it("refuses a bad id, a done task, an over-long title or body", () => {
    expect(parsePlan("GOAL: g\n- [ ] 1bad A", [])).toMatchObject({ ok: false });
    expect(parsePlan("GOAL: g\n- [x] P1 A", [])).toMatchObject({ ok: false, error: expect.stringContaining("marked done") });
    expect(parsePlan(`GOAL: g\n- [ ] P1 ${"t".repeat(121)}`, [])).toMatchObject({ ok: false, error: expect.stringContaining("title") });
    expect(parsePlan(`GOAL: g\n- [ ] P1 A\n  ${"b".repeat(1600)}`, [])).toMatchObject({ ok: false, error: expect.stringContaining("description") });
  });
  it("accepts a title of exactly 120 characters, unchanged", () => {
    const title = "t".repeat(120);
    const p = parsePlan(`GOAL: g\n- [ ] P1 ${title}`, []);
    if (!p.ok || p.done) throw new Error("expected a plan");
    expect(p.tasks[0]!.title).toBe(title);
  });
  it("refuses a title of 121 characters, naming the task and the limit", () => {
    const p = parsePlan(`GOAL: g\n- [ ] P1 ${"t".repeat(121)}`, []);
    expect(p).toEqual({ ok: false, error: "P1: the title must be 1 to 120 characters" });
  });
  it("refuses a task line with a key and no title, the same way", () => {
    expect(parsePlan("GOAL: g\n- [ ] P1", [])).toEqual({ ok: false, error: "P1: the title must be 1 to 120 characters" });
    expect(parsePlan("GOAL: g\n- [ ] P1 \n  some body", [])).toEqual({ ok: false, error: "P1: the title must be 1 to 120 characters" });
  });
  it("accepts a description of exactly MAX_BODY characters, unchanged", () => {
    const body = "b".repeat(MAX_BODY);
    const p = parsePlan(`GOAL: g\n- [ ] P1 A\n  ${body}`, []);
    if (!p.ok || p.done) throw new Error("expected a plan");
    expect(p.tasks[0]!.body).toBe(body);
  });
  it("refuses a description of MAX_BODY + 1 characters, naming the task and the limit", () => {
    const p = parsePlan(`GOAL: g\n- [ ] P1 A\n  ${"b".repeat(MAX_BODY + 1)}`, []);
    expect(p).toEqual({ ok: false, error: `P1: the description is longer than ${MAX_BODY} characters` });
  });
  it("refuses a [x] task, naming the task", () => {
    expect(parsePlan("GOAL: g\n- [x] P1 A", [])).toEqual({ ok: false, error: "P1 is marked done; a new plan only has open or [!] tasks" });
  });
  it("refuses an id that is not a usable key", () => {
    for (const id of ["1abc", "_p1", `P${"x".repeat(16)}`]) {
      expect(KEY.test(id)).toBe(false);
      expect(parsePlan(`GOAL: g\n- [ ] ${id} A`, [])).toEqual({ ok: false, error: `"${id}" is not a usable task id` });
    }
  });
  it("refuses a task line whose key starts with a digit, naming the key", () => {
    expect(parsePlan("GOAL: g\n- [ ] 9IMP-1 A", [])).toEqual({ ok: false, error: `"9IMP-1" is not a usable task id` });
  });
  it("refuses a task line whose key is longer than 16 characters, naming the key, and accepts 16", () => {
    const long = "P" + "x".repeat(16);
    expect(long).toHaveLength(17);
    expect(parsePlan(`GOAL: g\n- [ ] ${long} A`, [])).toEqual({ ok: false, error: `"${long}" is not a usable task id` });
    expect(parsePlan(`GOAL: g\n- [ ] ${long.slice(1)} A`, [])).toMatchObject({ ok: true });
  });
  it("refuses a key with a space, naming the key", () => {
    // A task line key ends at the first space (`IMP 1 A` is key IMP, title "1 A"), so a key with a space
    // can only arrive in `after:`, where it is refused by name.
    expect(parsePlan("GOAL: g\n- [ ] P1 A (after: IMP 1)", [])).toEqual({ ok: false, error: "P1 waits for IMP 1, which is not an earlier task" });
    expect(KEY.test("IMP 1")).toBe(false);
    // A wrapper that is split by the space leaves a broken key, which is refused by name.
    expect(parsePlan("GOAL: g\n- [ ] **IMP 1** A", [])).toEqual({ ok: false, error: `"**IMP" is not a usable task id` });
  });
  it("only lets a task wait for earlier tasks or tasks already in the backlog", () => {
    expect(parsePlan("GOAL: g\n- [ ] P1 A (after: P2)\n- [ ] P2 B", [])).toMatchObject({ ok: false, error: expect.stringContaining("P1 waits for P2") });
    expect(parsePlan("GOAL: g\n- [ ] P1 A (after: NOPE)", [])).toMatchObject({ ok: false });
    expect(parsePlan("GOAL: g\n- [ ] P1 A (after: S1)", existing("- [x] S1 Old")).ok).toBe(true);
    expect(parsePlan("GOAL: g\n- [ ] P1 A (after: P1)", [])).toMatchObject({ ok: false }); // not itself
  });
  it("refuses two tasks in one plan with the same key, naming the key", () => {
    expect(parsePlan("GOAL: g\n- [ ] P1 A\n- [ ] P2 B\n- [ ] P2 C", [])).toEqual({ ok: false, error: "task id P2 is already used" });
  });
  it("refuses a task that waits for itself, naming the key", () => {
    expect(parsePlan("GOAL: g\n- [ ] P1 A\n- [ ] P2 B (after: P2)", [])).toEqual({ ok: false, error: "P2 waits for P2, which is not an earlier task" });
  });
  it("refuses a task that waits for a later task in the plan, naming both keys", () => {
    expect(parsePlan("GOAL: g\n- [ ] P1 A\n- [ ] P2 B (after: P3)\n- [ ] P3 C", [])).toEqual({ ok: false, error: "P2 waits for P3, which is not an earlier task" });
  });
});

describe("parsePlan with a decorated task key", () => {
  it.each(["IMP-9:", "**IMP-9**", "`IMP-9`", "__IMP-9__", "**IMP-9:**", "**IMP-9**:"])("reads %s as IMP-9, as a key and in after", (w) => {
    const p = parsePlan(`GOAL: g\n- [ ] ${w} First\n- [ ] IMP-10 Second (after: ${w})`, []);
    if (!p.ok || p.done) throw new Error("expected a plan");
    expect(p.tasks.map((t) => [t.key, t.deps])).toEqual([["IMP-9", []], ["IMP-10", ["IMP-9"]]]);
  });
  it("accepts an existing task named in after with a decorated key", () => {
    const p = parsePlan("GOAL: g\n- [ ] IMP-9: New (after: **IMP-8**)", existing("- [x] IMP-8 Old"));
    expect(p).toMatchObject({ ok: true, tasks: [{ key: "IMP-9", deps: ["IMP-8"] }] });
  });
  it("still refuses a bad key", () => {
    expect(parsePlan("GOAL: g\n- [ ] bad! A", [])).toEqual({ ok: false, error: `"bad!" is not a usable task id` });
    expect(parsePlan("GOAL: g\n- [ ] **bad!** A", [])).toEqual({ ok: false, error: `"bad!" is not a usable task id` });
    expect(parsePlan("GOAL: g\n- [ ] P1 A (after: bad key!)", [])).toMatchObject({ ok: false });
    expect(parsePlan("GOAL: g\n- [ ] **IMP-9 A", [])).toMatchObject({ ok: false });
  });
  it("a decorated key that is already used is refused", () => {
    expect(parsePlan("GOAL: g\n- [ ] S1: A", existing("- [x] S1 Old"))).toMatchObject({ ok: false, error: expect.stringContaining("S1 is already used") });
  });
});

describe("parsePlan with CRLF line endings", () => {
  const crlf = (s: string) => s.replace(/\n/g, "\r\n");
  const noCr = (v: unknown) => expect(JSON.stringify(v)).not.toMatch(/\\r|\r/);
  const waiting = parseBacklog("- [!] H1 Stuck\n");
  it("reads a GOAL plan with an indented body and (after: ...) the same as LF", () => {
    const lf = parsePlan(GOOD, []);
    const p = parsePlan(crlf(GOOD), []);
    expect(p).toEqual(lf);
    if (!p.ok || p.done) throw new Error("expected a plan");
    noCr(p);
    expect(p.tasks[1]!.deps).toEqual(["P1"]);
  });
  it("reads DONE with a reason the same as LF", () => {
    const text = "DONE: a\nb\n";
    const p = parsePlan(crlf(text), []);
    expect(p).toEqual(parsePlan(text, []));
    expect(p).toMatchObject({ ok: true, done: true, why: "a b" });
    noCr(p);
  });
  it("reads a DROP header followed by a GOAL plan the same as LF", () => {
    const text = `DROP: H1 - wrong spec\n${GOOD}\n`;
    const p = parsePlan(crlf(text), waiting);
    expect(p).toEqual(parsePlan(text, waiting));
    expect(p).toMatchObject({ ok: true, done: false, drops: [{ key: "H1", why: "wrong spec" }] });
    noCr(p);
  });
});

describe("renderPlan", () => {
  const plan = parsePlan(GOOD, []);
  if (!plan.ok || plan.done) throw new Error("fixture");
  it("starts a backlog when there is none, with the goal where a person can edit it", () => {
    const text = renderPlan("", plan);
    expect(text).toBe(`# Backlog\n\n> Goal: A working CLI with tests.\n> (Roboto plans toward this. Edit it to steer.)\n\n## Next\n- [ ] P1 Add a test runner\n  Install vitest and add one passing test.\n- [ ] P2 Add the parser (after: P1)\n  Write parse() and test it.\n- [!] P3 Choose a license\n  Needs a decision from the owner.\n`);
    expect(goalOf(text)).toBe("A working CLI with tests.");
    expect(parseBacklog(text).map((t) => t.key)).toEqual(["P1", "P2", "P3"]);
  });
  it("adds to an existing backlog without touching it, and gives it the goal", () => {
    const old = "# My project\n\n## Next\n- [x] A1 Done\n  Roboto: merged\n";
    const text = renderPlan(old, plan);
    expect(text).toContain("- [x] A1 Done\n  Roboto: merged\n- [ ] P1 Add a test runner");
    expect(goalOf(text)).toBe("A working CLI with tests.");
    expect(parseBacklog(text).map((t) => [t.key, t.status])).toEqual([["A1", "done"], ["P1", "open"], ["P2", "open"], ["P3", "human"]]);
  });
  it("never replaces a goal a person wrote", () => {
    const text = renderPlan("# B\n\n> Goal: Ship v1 by Friday.\n\n## Next\n- [x] A1 Done\n", plan);
    expect(goalOf(text)).toBe("Ship v1 by Friday.");
    expect(text.match(/Goal:/g)).toHaveLength(1);
  });
  it("adds a Next heading to a backlog that has none", () => {
    expect(renderPlan("# B\n- [x] A1 Done\n", plan)).toContain("## Next\n- [ ] P1");
  });
  it("what it writes is what parsePlan accepted: the round trip is lossless", () => {
    const back = parseBacklog(renderPlan("", plan));
    expect(back.map((t) => [t.key, t.title, t.status, t.deps, t.body])).toEqual(plan.tasks.map((t) => [t.key, t.title, t.status, t.deps, t.body]));
  });
});

describe("renderPlan into a CRLF backlog", () => {
  const plan = parsePlan(GOOD, []);
  if (!plan.ok || plan.done) throw new Error("fixture");
  const bare = /(?<!\r)\n/;
  const cases: [string, string][] = [
    ["a goal and a heading", "# B\r\n\r\n> Goal: Ship v1.\r\n\r\n## Next\r\n- [x] A1 Done\r\n  Roboto: merged\r\n"],
    ["a goal and no heading", "# B\r\n\r\n> Goal: Ship v1.\r\n\r\n- [x] A1 Done\r\n  Roboto: merged\r\n"],
    ["no goal and a heading", "# B\r\n\r\n## Next\r\n- [x] A1 Done\r\n  Roboto: merged\r\n"],
    ["no goal and no heading", "# B\r\n- [x] A1 Done\r\n  Roboto: merged\r\n"],
    ["no title, no goal, no heading", "- [x] A1 Done\r\n  Roboto: merged"],
  ];
  for (const [name, old] of cases) {
    it(`keeps CRLF with ${name}`, () => {
      const text = renderPlan(old, plan);
      expect(text).not.toMatch(bare);
      expect(text.endsWith("\r\n")).toBe(true);
      expect(text.startsWith(old.replace(/(?:\r\n)*$/, "")) || text.includes("- [x] A1 Done\r\n  Roboto: merged\r\n")).toBe(true);
      const tasks = parseBacklog(text);
      expect(tasks.map((t) => [t.key, t.title, t.status, t.deps, t.body])).toEqual([...parseBacklog(old), ...plan.tasks].map((t) => [t.key, t.title, t.status, t.deps, t.body]));
      expect(goalOf(text)).toBe(goalOf(old) ?? plan.goal);
    });
  }
});

describe("maxTasks that is not a whole number of at least 1", () => {
  const many = "GOAL: g\n" + Array.from({ length: MAX_PLAN_TASKS + 3 }, (_, i) => `- [ ] T${i + 1} Task ${i + 1}`).join("\n");
  const ctx = { readme: "# Hi", tree: ["a.ts"], commits: ["feat: a"], checks: ["pnpm test"], backlog: "" };
  it.each([0, -1, Number.NaN, 2.5, Infinity])("falls back to MAX_PLAN_TASKS for %s", (n) => {
    const p = parsePlan(many, [], n);
    if (!p.ok || p.done) throw new Error("expected a plan");
    expect(p.tasks.length).toBeGreaterThanOrEqual(1);
    expect(p.tasks.length).toBeLessThanOrEqual(MAX_PLAN_TASKS);
    expect(planPrompt({ ...ctx, maxTasks: n })).toContain(`at most ${MAX_PLAN_TASKS} tasks`);
  });
  it("still cuts to a valid maxTasks", () => {
    const p = parsePlan(many, [], 2);
    if (!p.ok || p.done) throw new Error("expected a plan");
    expect(p.tasks).toHaveLength(2);
    expect(planPrompt({ ...ctx, maxTasks: 2 })).toContain("at most 2 tasks");
  });
});

describe("planPrompt", () => {
  const base = { readme: "# Hi", tree: ["a.ts", "b.ts"], commits: ["feat: a"], checks: ["pnpm test"], backlog: "" };
  it("gives the planner the project and the limits", () => {
    const p = planPrompt(base);
    expect(p).toContain("at most 8 tasks");
    expect(p).toContain("pnpm test");
    expect(p).toContain("- feat: a");
    expect(p).toContain("a.ts\nb.ts");
    expect(p).toContain("There is no backlog yet.");
  });
  it("states the limits parsePlan enforces", () => {
    const p = planPrompt(base);
    expect(p).toContain(KEY.source);
    expect(p).toContain(`1 to ${MAX_TITLE} characters`);
    expect(p).toContain(`at most ${MAX_BODY} characters`);
    expect(p).toContain("only open [ ] or [!] tasks, never [x]");
  });
  it("tells the planner to give a reason for each DROP, in the format parsePlan requires", () => {
    const backlog = "- [!] H1 x\n";
    const p = planPrompt({ ...base, backlog, improve: true });
    expect(p).toContain("`DROP: KEY - the reason in one line`");
    expect(p).toContain("on its own line, before GOAL or DONE");
    expect(p).toContain("Only a [!] task can be dropped.");
    // The DROP rules are shown only when there is a [!] task to settle.
    expect(planPrompt({ ...base, improve: true })).not.toContain("DROP: KEY");
    const ex = parseBacklog(backlog);
    expect(parsePlan("DROP: H1 - some reason\nDONE: x", ex)).toMatchObject({ ok: true, drops: [{ key: "H1", why: "some reason" }] });
    expect(parsePlan("DROP: H1\nDONE: x", ex)).toEqual({ ok: false, error: "DROP H1 has no reason" });
  });
  it("puts a request first, keeps an existing goal, and says what to do without checks", () => {
    expect(planPrompt({ ...base, request: "add dark mode" })).toContain("The person asked for: add dark mode");
    expect(planPrompt({ ...base, backlog: "> Goal: Ship it.\n- [x] A1 Done" })).toContain("Keep it: Ship it.");
    expect(planPrompt({ ...base, checks: [] })).toContain("defines no checks");
  });
  it("tells the planner why its last answer was refused, only when there was one", () => {
    expect(planPrompt({ ...base, previousError: "too many tasks" })).toContain("Your last answer was refused: too many tasks. Fix that.");
    expect(planPrompt(base)).not.toContain("Your last answer was refused");
  });
  it("clips a previous refusal longer than 500 characters", () => {
    const p = planPrompt({ ...base, previousError: "x".repeat(600) });
    const line = p.split("\n").find((l) => l.startsWith("Your last answer was refused:"))!;
    expect(line).toBeDefined();
    expect(p).not.toContain("x".repeat(501));
    expect(line).toContain(`${"x".repeat(500)}… [100 more characters]`);
    expect(line.length).toBeLessThan(500 + 100);
    expect(line.endsWith(". Fix that.")).toBe(true);
  });
  it("is bounded, however big the repository", () => {
    const p = planPrompt({ ...base, readme: "r".repeat(100_000), tree: Array.from({ length: 5000 }, (_, i) => `f${i}`), commits: Array.from({ length: 500 }, () => "c") });
    expect(p.length).toBeLessThan(20_000);
    expect(p).toContain("first 200");
  });
});

describe("keep improving", () => {
  const ctx = { readme: "r", tree: ["a.ts"], commits: [], checks: ["pnpm test"], backlog: "# B\n- [x] IMP-2 Old\n- [x] IMP-7 Older\n- [!] H1 Needs a person\n" };
  it("numbers new tasks after the highest IMP id", () => {
    expect(nextImproveKey("")).toBe("IMP-1");
    expect(nextImproveKey(ctx.backlog)).toBe("IMP-8");
  });
  it("ignores an IMP id mentioned in the goal or in an indented description", () => {
    const tasks = Array.from({ length: 12 }, (_, i) => `- [x] IMP-${i + 1} Task ${i + 1}\n  Settled by IMP-999.`).join("\n");
    expect(nextImproveKey(`GOAL: see IMP-999\n${tasks}\n`)).toBe("IMP-13");
    expect(nextImproveKey("GOAL: mentions IMP-999 only\n  - [ ] IMP-500 indented\n")).toBe("IMP-1");
  });
  it("counts [ ], [x] and [!] tasks", () => {
    expect(nextImproveKey("- [ ] IMP-3 a\n- [x] IMP-9 b\n- [!] IMP-5 c\n")).toBe("IMP-10");
    expect(nextImproveKey("- [!] IMP-20 c\n- [ ] IMP-3 a\n")).toBe("IMP-21");
  });
  it("counts a done task written with an uppercase [X]", () => {
    expect(nextImproveKey("- [X] IMP-7 a\n- [ ] IMP-3 b")).toBe("IMP-8");
  });
  it("counts task keys in a CRLF backlog", () => {
    expect(nextImproveKey("GOAL: x\r\n- [x] IMP-4 a\r\n  IMP-99 note\r\n- [ ] IMP-6 b\r\n")).toBe("IMP-7");
  });
  it("asks for an audit, never repeating tasks, with the recent problems", () => {
    const p = planPrompt({ ...ctx, improve: true, signals: ["T3 stopped with guard at 10:00"] });
    expect(p).toContain("KEEP IMPROVING");
    expect(p).toContain("IMP-8");
    expect(p).toContain("Never repeat or reopen a task");
    expect(p).toContain("T3 stopped with guard at 10:00");
    expect(p).toContain("Answer DONE only when a real audit");
  });
  it("is silent about all this when not improving", () => {
    expect(planPrompt(ctx)).not.toContain("KEEP IMPROVING");
  });
});

describe("labels written as a heading or list item", () => {
  const existing = parseBacklog("- [!] H1 Stuck\n");
  it("reads `## GOAL:` with a task", () => {
    expect(parsePlan("## GOAL: x\n- [ ] IMP-1 New", existing)).toMatchObject({ ok: true, done: false, goal: "x", tasks: [{ key: "IMP-1" }] });
  });
  it("reads `### DONE:`", () => {
    expect(parsePlan("### DONE: why", existing)).toMatchObject({ ok: true, done: true, why: "why" });
  });
  it("reads `## DROP:` before GOAL", () => {
    expect(parsePlan("## DROP: H1 - gone\nGOAL: g\n- [ ] IMP-1 New", existing)).toMatchObject({ ok: true, done: false, drops: [{ key: "H1", why: "gone" }] });
  });
  it("reads a list item `- DROP:`", () => {
    expect(parsePlan("- DROP: H1 - gone\n- DONE: x", existing)).toMatchObject({ ok: true, done: true, drops: [{ key: "H1", why: "gone" }] });
  });
  it("leaves task lines and indented lines unchanged", () => {
    expect(stripLabelMarkup("- [ ] P1 GOAL: not a label")).toBe("- [ ] P1 GOAL: not a label");
    expect(stripLabelMarkup("  ## GOAL: y")).toBe("  ## GOAL: y");
    const p = parsePlan("GOAL: g\n- [ ] IMP-1 New\n  ## GOAL: y\n", existing);
    expect(p).toMatchObject({ ok: true, goal: "g", tasks: [{ key: "IMP-1" }] });
    expect(parsePlan("- [ ] P1 GOAL: not a label\n", existing)).toMatchObject({ ok: false, error: expect.stringContaining("no GOAL") });
  });
});

describe("DROP: settling tasks that wait for a person", () => {
  const existing = parseBacklog("- [!] H1 Stuck\n- [ ] T1 Open\n- [x] D1 Done\n");
  it("reads drops before DONE, and before a plan", () => {
    expect(parsePlan("DROP: H1 - only a manual check was left\nDONE: nothing more", existing)).toEqual({ ok: true, done: true, why: "nothing more", drops: [{ key: "H1", why: "only a manual check was left" }] });
    const p = parsePlan("DROP: H1 \u2014 wrong spec\nGOAL: g\n- [ ] IMP-1 New", existing);
    expect(p).toMatchObject({ ok: true, done: false, drops: [{ key: "H1", why: "wrong spec" }] });
  });
  it("ignores a DROP-looking line inside a task description", () => {
    const p = parsePlan("GOAL: g\n- [ ] IMP-1 New\n  Quote the TRIAGE rules:\n  DROP: X reason\n", existing);
    expect(p).toMatchObject({ ok: true, done: false, drops: [], tasks: [{ key: "IMP-1" }] });
  });
  it("ignores a DROP line after the first task when there is no GOAL", () => {
    expect(parsePlan("- [ ] IMP-1 New\n  DROP: X reason\n", existing)).toMatchObject({ ok: false, error: expect.stringContaining("no GOAL") });
  });
  it("reads a DROP line before the first task line when there is no GOAL", () => {
    const ex = parseBacklog("- [!] P1 Stuck\n");
    expect(parsePlan("DROP: P1 - reason\n- [!] P2 New\n", ex)).toEqual({ ok: true, done: true, why: "settled P1", drops: [{ key: "P1", why: "reason" }] });
  });
  it("ignores a DROP line below the first task line when there is no GOAL, and does not refuse it as a drop", () => {
    const ex = parseBacklog("- [!] P1 Stuck\n");
    const p = parsePlan("- [!] P2 New\nDROP: P1 - reason\n", ex);
    expect(p).toMatchObject({ ok: false, error: expect.stringContaining("no GOAL") });
    if (!p.ok) expect(p.error).not.toContain("DROP");
    // Even a DROP that would be refused (an open task) is not read there.
    expect(parsePlan("- [!] P2 New\nDROP: T1 - reason\n", existing)).toMatchObject({ ok: false, error: expect.stringContaining("no GOAL") });
  });
  it("keeps a [!] task in a new plan, and a dependency on a task that the same answer drops", () => {
    const ex = parseBacklog("- [!] H1 Stuck\n");
    const p = parsePlan("DROP: H1 - why\nGOAL: g\n- [!] P1 Pick a name\n- [ ] P2 Build (after: H1, P1)", ex);
    expect(p.ok).toBe(true);
    if (!p.ok || p.done) return;
    expect(p.tasks).toHaveLength(2);
    expect(p.tasks[0]).toMatchObject({ key: "P1", status: "human" });
    expect(p.drops.map((d) => d.key)).toEqual(["H1"]);
  });
  it("a drop alone, with no plan, is accepted", () => {
    expect(parsePlan("DROP: H1 - gone", existing)).toMatchObject({ ok: true, done: true, drops: [{ key: "H1" }] });
  });
  const notWaiting = (key: string) => ({ ok: false, error: `DROP ${key}: that is not a task waiting for a person ([!])` });
  it("refuses a drop of an open task", () => {
    expect(parsePlan("DROP: T1 - x\nDONE: x", existing)).toEqual(notWaiting("T1"));
  });
  it("refuses a drop of a done task", () => {
    expect(parsePlan("DROP: D1 - x\nDONE: x", existing)).toEqual(notWaiting("D1"));
  });
  it("refuses a drop of an unknown task", () => {
    expect(parsePlan("DROP: Z9 - x\nDONE: x", existing)).toEqual(notWaiting("Z9"));
  });
  it("refuses a drop of a key that is not in the backlog, with or without a plan after it", () => {
    const ex = parseBacklog("- [!] IMP-1 Stuck\n");
    for (const rest of ["\nDONE: x", "\nGOAL: g\n- [ ] IMP-2 New"]) {
      const p = parsePlan(`DROP: IMP-99 - reason${rest}`, ex);
      expect(p).toMatchObject({ ok: false });
      if (!p.ok) expect(p.error).toContain("IMP-99");
    }
  });
  it("matches a DROP key case-sensitively: imp-1 does not drop IMP-1", () => {
    const ex = parseBacklog("- [!] IMP-1 Stuck\n");
    for (const rest of ["\nDONE: x", "\nGOAL: g\n- [ ] IMP-2 New"]) {
      const p = parsePlan(`DROP: imp-1 - reason${rest}`, ex);
      expect(p).toMatchObject({ ok: false });
      if (!p.ok) expect(p.error).toContain("imp-1");
    }
  });
  it("refuses a drop with no reason", () => {
    expect(parsePlan("DROP: H1\nDONE: x", existing)).toEqual({ ok: false, error: "DROP H1 has no reason" });
  });
  it("refuses a drop with a separator but no reason", () => {
    expect(parsePlan("DROP: H1 -\nDONE: x", existing)).toEqual({ ok: false, error: "DROP H1 has no reason" });
  });
  it("refuses a drop with a colon but no reason", () => {
    expect(parsePlan("DROP: H1:\nDONE: x", existing)).toEqual({ ok: false, error: "DROP H1 has no reason" });
  });
  it("refuses a drop with a key and no reason in every form, with or without DONE or a plan after it", () => {
    for (const line of ["DROP: H1", "DROP: H1 ", "DROP: H1 -", "DROP: H1 - ", "DROP: H1:", "DROP: H1: "]) {
      for (const rest of ["\nDONE: x", "", "\nGOAL: g\n- [ ] N1 New"]) {
        const p = parsePlan(`${line}${rest}`, existing);
        expect(p, JSON.stringify(line + rest)).toMatchObject({ ok: false });
        if (!p.ok) {
          expect(p.error).toContain("H1");
          expect(p.error).toContain("no reason");
        }
      }
    }
  });
  it("reads DROP lines with CRLF endings and a trailing space as clean one-line reasons", () => {
    const answer = "DROP: H1 - wrong spec \r\nDROP: H2 - only a manual check\r\nGOAL: g\r\n- [ ] IMP-1 New\r\n";
    const p = parsePlan(answer, two);
    expect(p).toMatchObject({ ok: true, done: false, drops: [{ key: "H1", why: "wrong spec" }, { key: "H2", why: "only a manual check" }] });
    if (p.ok) for (const d of p.drops) {
      expect(d.why).not.toContain("\r");
      expect(d.why).not.toMatch(/\s$/);
    }
  });
  it("keeps the drop reason out of the DONE reason when other tasks are open", () => {
    const k = parseBacklog("- [!] K1 Old\n- [ ] T1 Open\n");
    expect(parsePlan("DROP: K1 - old spec\nDONE: nothing else", k)).toEqual({ ok: true, done: true, why: "nothing else", drops: [{ key: "K1", why: "old spec" }] });
  });
  const two = parseBacklog("- [!] H1 Stuck\n- [!] H2 Stuck too\n");
  const settled = { ok: true, done: true, why: "settled H1, H2", drops: [{ key: "H1", why: "a" }, { key: "H2", why: "b" }] };
  it("settles drops alone, with no DONE and no GOAL", () => {
    expect(parsePlan("DROP: H1 - a\nDROP: H2 - b", two)).toEqual(settled);
  });
  it("settles drops followed by a GOAL with no tasks", () => {
    expect(parsePlan("DROP: H1 - a\nDROP: H2 - b\nGOAL: g", two)).toEqual(settled);
  });
  it("a GOAL with no tasks and no drop is still refused", () => {
    expect(parsePlan("GOAL: g", two)).toEqual({ ok: false, error: "the plan has a goal but no tasks" });
  });
  it("lists a task dropped twice once", () => {
    expect(parsePlan("DROP: H1 - a\nDROP: H1 - again", two)).toEqual({ ok: true, done: true, why: "settled H1", drops: [{ key: "H1", why: "a" }] });
  });
  it("a key dropped twice, with another drop between and a plan after, gives one drop and keeps the first reason", () => {
    const p = parsePlan("DROP: H1 - first\nDROP: H2 - b\nDROP: H1 - second\nGOAL: g\n- [ ] IMP-1 New", two);
    expect(p).toMatchObject({ ok: true, done: false, drops: [{ key: "H1", why: "first" }, { key: "H2", why: "b" }] });
    expect(p.ok && p.drops).toHaveLength(2);
  });
  it("a refused drop of an open or a done task names the key, even after a valid drop and with a plan", () => {
    const mixed = parseBacklog("- [!] H1 Stuck\n- [ ] T1 Open\n- [x] D1 Done\n");
    for (const key of ["T1", "D1"]) {
      const p = parsePlan(`DROP: H1 - ok\nDROP: ${key} - no\nGOAL: g\n- [ ] IMP-1 New`, mixed);
      expect(p).toMatchObject({ ok: false, error: expect.stringContaining(key) });
    }
  });
  it("applyDrops closes the task and writes why under it, so what waited for it can run", () => {
    const text = applyDrops("- [!] H1 Stuck\n- [ ] T1 After (after: H1)\n", [{ key: "H1", why: "replaced" }]);
    expect(text).toContain("- [x] H1 Stuck\n  Roboto: settled by the audit without a person: replaced");
    expect(ready(parseBacklog(text)).map((t) => t.key)).toEqual(["T1"]);
  });
  it("applyDrops keeps every CRLF ending and writes the note line", () => {
    const text = applyDrops("# Backlog\r\n- [!] H1 Stuck\r\n- [ ] T1 After (after: H1)\r\n", [{ key: "H1", why: "replaced" }]);
    expect(text).toBe("# Backlog\r\n- [x] H1 Stuck\r\n  Roboto: settled by the audit without a person: replaced\r\n- [ ] T1 After (after: H1)\r\n");
    expect(text.replace(/\r\n/g, "")).not.toContain("\n");
  });
  it("applyDrops settles two tasks in one call, each with its own note", () => {
    const text = applyDrops("- [!] H1 A\n- [!] H2 B\n", [{ key: "H1", why: "one" }, { key: "H2", why: "two" }]);
    expect(text).toBe("- [x] H1 A\n  Roboto: settled by the audit without a person: one\n- [x] H2 B\n  Roboto: settled by the audit without a person: two\n");
  });
  it("applyDrops replaces an older Roboto note instead of doubling it", () => {
    const text = applyDrops("- [!] H1 A\n  Roboto: old reason\n- [ ] T1 B\n", [{ key: "H1", why: "new" }]);
    expect(text).toBe("- [x] H1 A\n  Roboto: settled by the audit without a person: new\n- [ ] T1 B\n");
    expect(text.match(/Roboto:/g)).toHaveLength(1);
  });
  it("the planner is told to settle [!] tasks only when there are some, and only when improving", () => {
    const base = { readme: "", tree: [], commits: [], checks: [] };
    expect(planPrompt({ ...base, improve: true, backlog: "- [!] H1 x\n" })).toContain("TRIAGE");
    expect(planPrompt({ ...base, improve: true, backlog: "- [x] H1 x\n" })).not.toContain("TRIAGE");
    expect(planPrompt({ ...base, improve: false, backlog: "- [!] H1 x\n" })).not.toContain("TRIAGE");
  });
});

describe("compactBacklog in the planner prompt", () => {
  const base = { readme: "# Hi", tree: ["a.ts"], commits: [], checks: ["pnpm test"] };
  const done = Array.from({ length: 200 }, (_, i) => `- [x] IMP-${i + 1} Finished task number ${i + 1}\n  ${"details ".repeat(10)}`).join("\n");

  it("shows an open task at the bottom of a long backlog, with its body", () => {
    const backlog = `# Backlog\n> Goal: Ship it.\n\n${done}\n- [ ] IMP-201 The newest open task\n  Its body says what to build.\n`;
    expect(backlog.length).toBeGreaterThan(6_000);
    const p = planPrompt({ ...base, backlog });
    expect(p).toContain("IMP-201 The newest open task");
    expect(p).toContain("Its body says what to build.");
    expect(p).toContain("> Goal: Ship it.");
    expect(p).toContain("older done tasks not shown");
    expect(p).not.toContain("details details");
  });

  it("leaves a short backlog unchanged", () => {
    const backlog = "# B\n- [x] A1 Done\n  body\n- [ ] A2 Open\n";
    expect(compactBacklog(backlog, 6_000)).toBe(backlog);
    expect(planPrompt({ ...base, backlog })).toContain(backlog);
  });

  it("shows the highest IMP key and keeps [!] tasks in full", () => {
    const backlog = `${done}\n- [!] IMP-150 Waits for a person\n  needs a key\n- [x] IMP-999 Newest done\n`;
    const p = planPrompt({ ...base, backlog });
    expect(p).toContain("IMP-999");
    expect(p).toContain("needs a key");
  });

  describe("a long backlog with open and [!] tasks among many done ones", () => {
    const open = [
      "- [ ] IMP-301 First open\n  body one a\n  body one b",
      "- [!] IMP-302 Waits for a person\n  body two a\n\n  body two b",
      "- [ ] IMP-303 Second open (after: IMP-301)\n  body three",
      "- [!] IMP-304 Another waiting\n  body four",
    ];
    const doneAt = (i: number) => `- [x] IMP-${i} Finished task ${i} (after: IMP-${i - 1})\n  ${"details ".repeat(10)}`;
    const parts: string[] = ["# Backlog", "> Goal: Ship it.", ""];
    for (let i = 1; i <= 200; i++) {
      parts.push(doneAt(i));
      if (i % 50 === 0) parts.push(open[i / 50 - 1]!);
    }
    const backlog = parts.join("\n") + "\n";
    const note = /^\(\d+ older done tasks? not shown\)$/;

    it("keeps every open and [!] task with its body and shrinks done lines to `- [x] KEY Title`", () => {
      expect(backlog.length).toBeGreaterThan(6_000);
      for (const out of [compactBacklog(backlog, 6_000), planPrompt({ ...base, backlog })]) {
        for (const t of open) expect(out).toContain(t);
        const lines = out.split("\n");
        const doneLines = lines.filter((l) => l.startsWith("- [x]"));
        expect(doneLines.length).toBeGreaterThan(0);
        for (const l of doneLines) expect(l).toMatch(/^- \[x\] IMP-\d+ Finished task \d+$/);
        expect(out).not.toContain("details details");
        expect(out).not.toContain("(after: IMP-1)");
        expect(lines.filter((l) => note.test(l))).toHaveLength(1);
      }
      expect(planPrompt({ ...base, backlog }).match(/older done tasks? not shown/g)).toHaveLength(1);
    });

    it("leaves no \\r when the backlog uses CRLF line endings", () => {
      const crlf = backlog.replace(/\n/g, "\r\n");
      const out = compactBacklog(crlf, 6_000);
      expect(out).not.toContain("\r");
      expect(out).toBe(compactBacklog(backlog, 6_000));
      const p = planPrompt({ ...base, backlog: crlf });
      expect(p.slice(p.indexOf("The backlog so far"))).not.toContain("\r");
      expect(p.match(/older done tasks? not shown/g)).toHaveLength(1);
    });
  });

  it("places the note where the dropped done tasks were when done and blank lines repeat", () => {
    const dup = "- [x] IMP-1 Same title\n  " + "details ".repeat(10);
    const dups = Array.from({ length: 60 }, () => dup).join("\n\n");
    const tail = ["- [ ] IMP-2 Open task", "  open body line one", "", "  open body line two", "", "- [!] IMP-3 Needs a person", "  person body", "", "- [x] IMP-4 Same title", ""].join("\n");
    const backlog = `# Backlog\n> Goal: Ship it.\n\n${dups}\n\n${tail}`;
    expect(backlog.length).toBeGreaterThan(2_000);
    const max = 1_000;
    const out = compactBacklog(backlog, max);
    const lines = out.split("\n");
    const note = lines.findIndex((l) => /older done tasks? not shown/.test(l));
    expect(note).toBeGreaterThan(-1);
    expect(lines.filter((l) => /not shown/.test(l))).toHaveLength(1);
    // the note sits right after the header and goal, where the dropped done tasks were
    expect(lines.slice(0, 3)).toEqual(["# Backlog", "> Goal: Ship it.", ""]);
    expect(note).toBe(3);
    // open and [!] tasks are still whole
    expect(out).toContain("- [ ] IMP-2 Open task\n  open body line one\n\n  open body line two\n\n- [!] IMP-3 Needs a person\n  person body");
    // the newest done line is kept after the note
    expect(lines.indexOf("- [x] IMP-4 Same title")).toBeGreaterThan(note);
  });
});
