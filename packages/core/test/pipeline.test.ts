import { parseAgentFile, type AgentSpec } from "@roboto/shared";
import { describe, expect, it } from "vitest";
import {
  parseBacklog,
  STOPS,
  parseDispatch,
  parseVerdict,
  runOnce,
  slug,
  type AgentRunner,
  type BacklogPort,
  type ChecksPort,
  type GitPort,
  type PipelineConfig,
  type PipelineDeps,
  type RunOutcome,
  type StepEvent,
  type StepRequest,
  type StepResult,
  type StepRecord,
} from "../src/index.js";

const BACKLOG = `# Backlog
- [ ] A1 First thing
  Make it work.
- [ ] A2 Second thing (after: A1)
`;

const spec = (name: string, extra = ""): AgentSpec => parseAgentFile(`---\nname: ${name}\nmodel: sonnet\nmaxBudgetUsd: 1\n${extra}\n---\nPrompt.`, `${name}.md`);

type Reply = Partial<StepResult> & { text?: string };
/** Answers each role from a queue; records every request. */
class Script implements AgentRunner {
  requests: StepRequest[] = [];
  constructor(private replies: Record<string, Reply[]>) {}
  async *run(req: StepRequest): AsyncGenerator<never, StepResult> {
    this.requests.push(req);
    const r = this.replies[req.role]?.shift() ?? {};
    return { outcome: "success", sessionId: `${req.role}-session`, numTurns: 1, costUsd: 0.1, text: "ok", errors: [], ...r };
  }
  of(role: string) {
    return this.requests.filter((r) => r.role === role);
  }
}

class Git implements GitPort {
  calls: string[] = [];
  readyResult: { ok: true } | { ok: false; reason: string } = { ok: true };
  changed: string[][] = [["src/a.ts"]];
  mergeResult: { ok: true; sha: string } | { ok: false; error: string } = { ok: true, sha: "abc123" };
  pushResult: { ok: true } | { ok: false; error: string } = { ok: true };
  failCreate = false;
  committed: { files: string[]; message: string }[] = [];
  async ready() {
    return this.readyResult;
  }
  async createWorktree(branch: string) {
    if (this.failCreate) throw new Error("disk full");
    this.calls.push(`worktree ${branch}`);
    return "/wt";
  }
  async removeWorktree(_p: string, _b: string, deleteBranch: boolean) {
    this.calls.push(`remove ${deleteBranch ? "with-branch" : "keep-branch"}`);
  }
  async commitAll() {
    return false;
  }
  async changedFiles() {
    return this.changed.length > 1 ? this.changed.shift()! : (this.changed[0] ?? []);
  }
  restored: { files: string[]; message: string }[] = [];
  async restore(_p: string, _b: string, files: string[], message: string) {
    this.restored.push({ files, message });
    this.changed = [this.changed.at(-1)!.filter((f) => !files.includes(f))];
  }
  async diff() {
    return "diff --git a/src/a.ts";
  }
  async merge() {
    this.calls.push("merge");
    return this.mergeResult;
  }
  async commitFiles(files: string[], message: string) {
    this.committed.push({ files, message });
  }
  async push() {
    this.calls.push("push");
    return this.pushResult;
  }
}

class Checks implements ChecksPort {
  runs: { cwd: string; commands: readonly string[] }[] = [];
  constructor(public results: { ok: boolean; output: string }[] = [{ ok: true, output: "" }]) {}
  async run(cwd: string, commands: readonly string[]) {
    this.runs.push({ cwd, commands });
    return this.results.length > 1 ? this.results.shift()! : this.results[0]!;
  }
}

class Backlog implements BacklogPort {
  path = "backlog.md";
  constructor(public text = BACKLOG) {}
  read() {
    return this.text;
  }
  write(t: string) {
    this.text = t;
  }
}

const CFG: PipelineConfig = { baseBranch: "main", maxReviewRounds: 3, stallRuns: 3, dailyUsd: 5, pushAfterMerge: true, setup: [], checks: ["pnpm test"], protectedGlobs: ["SPEC.md", "agents/**"] };

function world(replies: Record<string, Reply[]>, over: Partial<PipelineDeps> = {}) {
  const agent = new Script(replies);
  const git = new Git();
  const checks = new Checks();
  const backlog = new Backlog();
  const records: StepRecord[] = [];
  const events: StepEvent[] = [];
  let spent = 0;
  let n = 0;
  const deps: PipelineDeps = {
    config: CFG,
    specs: { dispatcher: spec("dispatcher"), executor: spec("executor"), observer: spec("observer") },
    runner: agent,
    git,
    checks,
    backlog,
    spentToday: () => spent,
    recentRuns: () => [],
    record: (r) => {
      records.push(r);
      spent += r.result.costUsd;
    },
    emit: (e) => void events.push(e),
    now: () => new Date("2026-11-27T12:34:00Z"),
    newId: () => `id${++n}`,
    ...over,
  };
  return { agent, git, checks, backlog, records, events, deps, spend: (x: number) => void (spent += x) };
}

const DISPATCH = { text: "TASK: A1 First thing\nWHY: ok\nPLAN: 1. do it\nCHECKS: pnpm test" };
const APPROVE = { text: "VERDICT: approve\nREASONS: - fine\nFEEDBACK: none" };
const CHANGES = (fb: string) => ({ text: `VERDICT: changes\nREASONS: - meh\nFEEDBACK: ${fb}` });
const stopped = (o: RunOutcome) => {
  if (o.kind !== "stopped") throw new Error(`expected a stop, got ${JSON.stringify(o)}`);
  return o;
};

describe("a run that works", () => {
  it("dispatches, builds, checks, reviews, merges, marks the task done and pushes", async () => {
    const w = world({ dispatcher: [DISPATCH], executor: [{ text: "CHANGED: src/a.ts" }], observer: [APPROVE] });
    const out = await runOnce(w.deps);
    expect(out).toMatchObject({ kind: "merged", task: "A1", sha: "abc123", rounds: 1, pushed: true, costUsd: 0.3 });
    expect(w.git.calls.map((c) => c.split(" ")[0])).toEqual(["worktree", "merge", "remove", "push"]);
    expect(w.git.calls[0]).toMatch(/^worktree roboto\/a1-first-thing-\d+$/);
    expect(w.git.calls).toContain("remove with-branch");
    expect(parseBacklog(w.backlog.text).map((t) => t.status)).toEqual(["done", "open"]);
    expect(w.git.committed).toEqual([{ files: ["backlog.md"], message: "chore(backlog): A1 done" }]);
    expect(w.records.map((r) => r.role)).toEqual(["dispatcher", "executor", "observer"]);
    expect(w.checks.runs).toEqual([{ cwd: "/wt", commands: ["pnpm test"] }]);
  });

  it("logs one line naming a repeated task key and picks the first copy; logs nothing for a clean backlog", async () => {
    const lines: string[] = [];
    const w = world({ dispatcher: [DISPATCH], executor: [{ text: "CHANGED: src/a.ts" }], observer: [APPROVE] }, { log: (l) => void lines.push(l) });
    w.backlog.text = "# Backlog\n- [ ] A1 First thing\n- [ ] A1 Copy of it\n- [ ] A2 Second thing\n";
    expect(await runOnce(w.deps)).toMatchObject({ kind: "merged", task: "A1" });
    expect(lines.filter((l) => l.includes("repeats"))).toHaveLength(1);
    expect(lines.filter((l) => l.includes("A1") && l.includes("repeats"))).toHaveLength(1);
    expect(w.agent.of("dispatcher")[0]!.prompt).not.toMatch(/A1, A1/);
    expect(parseBacklog(w.backlog.text).map((t) => t.status)).toEqual(["done", "open", "open"]);

    const clean: string[] = [];
    const c = world({ dispatcher: [DISPATCH], executor: [{ text: "CHANGED: src/a.ts" }], observer: [APPROVE] }, { log: (l) => void clean.push(l) });
    await runOnce(c.deps);
    expect(clean.filter((l) => l.includes("repeats"))).toEqual([]);
  });

  it("a task cut to its first piece stays open with a note of what is left, instead of being marked done", async () => {
    const piece = { text: DISPATCH.text + "\nLEFT: the WebSocket server itself" };
    const w = world({ dispatcher: [piece], executor: [{ text: "CHANGED: src/a.ts" }], observer: [APPROVE] });
    expect(await runOnce(w.deps)).toMatchObject({ kind: "merged", task: "A1" });
    expect(parseBacklog(w.backlog.text).map((t) => t.status)).toEqual(["open", "open"]);
    expect(w.backlog.text).toContain("Roboto: first piece merged. Still to do: the WebSocket server itself");
    expect(w.git.committed[0]!.message).toBe("chore(backlog): A1 first piece merged");
    const whole = world({ dispatcher: [{ text: DISPATCH.text + "\nLEFT: none" }], executor: [{ text: "CHANGED: src/a.ts" }], observer: [APPROVE] });
    await runOnce(whole.deps);
    expect(parseBacklog(whole.backlog.text).map((t) => t.status)).toEqual(["done", "open"]);
  });

  it("the executor works in the worktree and the dispatcher reads the repository", async () => {
    const w = world({ dispatcher: [DISPATCH], observer: [APPROVE] });
    await runOnce(w.deps);
    expect(w.agent.of("dispatcher")[0]?.cwd).toBe(".");
    expect(w.agent.of("executor")[0]?.cwd).toBe("/wt");
    expect(w.agent.of("executor")[0]?.prompt).toContain("Make it work.");
    expect(w.agent.of("executor")[0]?.prompt).toContain("1. do it"); // the plan
    expect(w.agent.of("observer")[0]?.prompt).toContain("PASSED");
    expect(w.agent.of("observer")[0]?.prompt).toContain("diff --git");
  });

  it("a push that fails does not undo the merge", async () => {
    const w = world({ dispatcher: [DISPATCH], observer: [APPROVE] });
    w.git.pushResult = { ok: false, error: "rejected: non-fast-forward" };
    expect(await runOnce(w.deps)).toMatchObject({ kind: "merged", pushed: false, pushError: "rejected: non-fast-forward" });
  });

  it("does not push when the project does not want it", async () => {
    const w = world({ dispatcher: [DISPATCH], observer: [APPROVE] }, { config: { ...CFG, pushAfterMerge: false } });
    expect(await runOnce(w.deps)).toMatchObject({ kind: "merged", pushed: false });
    expect(w.git.calls).not.toContain("push");
  });

  it("sets the worktree up once before the executor starts", async () => {
    const w = world({ dispatcher: [DISPATCH], observer: [APPROVE] }, { config: { ...CFG, setup: ["pnpm install"] } });
    await runOnce(w.deps);
    expect(w.checks.runs[0]).toEqual({ cwd: "/wt", commands: ["pnpm install"] });
  });
});

describe("review rounds", () => {
  it("resumes the executor with the reviewer's feedback", async () => {
    const w = world({ dispatcher: [DISPATCH], executor: [{}, {}], observer: [CHANGES("rename x to y"), APPROVE] });
    const out = await runOnce(w.deps);
    expect(out).toMatchObject({ kind: "merged", rounds: 2 });
    const [first, second] = w.agent.of("executor");
    expect(first?.resume).toBeUndefined();
    expect(second?.resume).toBe("executor-session");
    expect(second?.prompt).toContain("rename x to y");
  });

  it("an approval cannot override failing checks", async () => {
    const w = world({ dispatcher: [DISPATCH], executor: [{}, {}], observer: [APPROVE, APPROVE] });
    w.checks.results = [{ ok: false, output: "2 tests failed" }, { ok: true, output: "" }];
    const out = await runOnce(w.deps);
    expect(out).toMatchObject({ kind: "merged", rounds: 2 });
    expect(w.agent.of("executor")[1]?.prompt).toContain("2 tests failed");
    expect(w.agent.of("observer")[0]?.prompt).toContain("FAILED");
  });

  it("asks again when the executor changed nothing", async () => {
    const w = world({ dispatcher: [DISPATCH], executor: [{}, {}], observer: [APPROVE] });
    w.git.changed = [[], ["src/a.ts"]];
    expect(await runOnce(w.deps)).toMatchObject({ kind: "merged", rounds: 2 });
    expect(w.agent.of("executor")[1]?.prompt).toContain("Nothing changed");
    expect(w.agent.of("observer")).toHaveLength(1);
  });

  it("after the last round it marks the task for a human and stops", async () => {
    const w = world({ dispatcher: [DISPATCH], executor: [{}, {}, {}], observer: [CHANGES("a"), CHANGES("b"), CHANGES("c")] });
    const out = stopped(await runOnce(w.deps));
    expect(out).toMatchObject({ code: "human", task: "A1" });
    expect(out.message).toContain("not approved after 3 rounds");
    expect(parseBacklog(w.backlog.text)[0]).toMatchObject({ status: "human" });
    expect(w.backlog.text).toContain("Roboto: it was not approved after 3 rounds");
    expect(w.git.committed[0]?.message).toBe("chore(backlog): A1 needs a human");
    expect(w.git.calls).not.toContain("merge");
    expect(w.git.calls).toContain("remove keep-branch");
  });

  it("says the checks fail, not that it was unapproved, when approved work never passes them", async () => {
    const w = world({ dispatcher: [DISPATCH], executor: [{}, {}, {}], observer: [APPROVE, APPROVE, APPROVE] });
    const bad = { ok: false, output: "1 test failed" };
    w.checks.results = [bad, bad, bad];
    const out = stopped(await runOnce(w.deps));
    expect(out).toMatchObject({ code: "human", task: "A1" });
    expect(out.message).toContain("the checks still fail after 3 rounds");
    expect(w.git.calls).not.toContain("merge");
  });

  it("a block goes straight to a human", async () => {
    const w = world({ dispatcher: [DISPATCH], observer: [{ text: "VERDICT: block\nREASONS: the task deletes the database\nFEEDBACK: none" }] });
    const out = stopped(await runOnce(w.deps));
    expect(out.code).toBe("human");
    expect(out.message).toContain("the task deletes the database");
    expect(w.agent.of("executor")).toHaveLength(1);
  });

  it("stops if the observer gives no verdict", async () => {
    const w = world({ dispatcher: [DISPATCH], observer: [{ text: "looks fine to me" }] });
    expect(stopped(await runOnce(w.deps)).code).toBe("sdk_error");
  });
});

describe("a runner that throws", () => {
  it("stops the run as sdk_error with the message, records the step, and leaves the backlog unchanged", async () => {
    const w = world({}, {
      runner: {
        // eslint-disable-next-line require-yield
        async *run(): AsyncGenerator<never, StepResult> {
          throw new Error("boom");
        },
      },
    });
    const out = stopped(await runOnce(w.deps));
    expect(out.code).toBe("sdk_error");
    expect(out.message).toContain("boom");
    expect(w.events.at(-1)).toMatchObject({ type: "step.finished", result: { outcome: "error_during_execution", errors: ["boom"] } });
    expect(w.records[0]?.result).toMatchObject({ outcome: "error_during_execution", errors: ["boom"] });
    expect(w.backlog.text).toBe(BACKLOG);
  });
});

describe("the sign-in's usage window", () => {
  it("is told apart from an answer: any role's reply that says so stops the run as sdk_error with that sentence", async () => {
    const LIMIT = { text: "You've hit your 5-hour limit · resets 12:40am (America/Sao_Paulo)" };
    const d = stopped(await runOnce(world({ dispatcher: [LIMIT] }).deps));
    expect(d.code).toBe("sdk_error");
    expect(d.message).toContain("5-hour limit");
    const e = stopped(await runOnce(world({ dispatcher: [DISPATCH], executor: [LIMIT] }).deps));
    expect(e.message).toContain("resets 12:40am");
  });
  it("does not stop a successful answer that only quotes the notice", async () => {
    const quoted = "The notice reads:\nYou've hit your 5-hour limit · resets 12:40am\nIt is now matched at the start only.";
    const w = world({ dispatcher: [{ text: `${DISPATCH.text}\n${quoted}` }], executor: [{ text: quoted }], observer: [APPROVE] });
    const out = await runOnce(w.deps);
    expect(out.kind).toBe("merged");
  });
  it("is found in a failed step's errors, and stops with the bare sentence as the detail", async () => {
    const notice = "You've hit your 5-hour limit · resets 12:40am";
    for (const error of [notice, `Claude Code returned an error result: ${notice}`, `request failed\n${notice}`]) {
      const out = stopped(await runOnce(world({ dispatcher: [{ outcome: "error_during_execution", errors: [error] }] }).deps));
      expect(out.code).toBe("sdk_error");
      expect(out.message).toBe(`${STOPS.sdk_error.message} ${notice}`);
    }
  });
});

describe("the scope guard", () => {
  it("never merges a change that touches a protected file", async () => {
    const w = world({ dispatcher: [DISPATCH], executor: [{}] });
    w.git.changed = [["src/a.ts", "SPEC.md"]];
    const out = stopped(await runOnce(w.deps));
    expect(out.code).toBe("guard");
    expect(out.message).toContain("SPEC.md");
    expect(w.agent.of("observer")).toHaveLength(0);
    expect(w.git.calls).not.toContain("merge");
    expect(w.git.calls).toContain("remove keep-branch");
    expect(w.backlog.text).toContain("- [!] A1 First thing");
    expect(w.backlog.text).toContain("which Roboto may not edit");
  });

  it("puts back Roboto's own files the executor edited, and carries on to the merge", async () => {
    const w = world({ dispatcher: [DISPATCH], executor: [{}], observer: [APPROVE] });
    w.git.changed = [["src/a.ts", "backlog.md", ".roboto/x.json"]];
    const out = await runOnce(w.deps);
    expect(out.kind).toBe("merged");
    expect(w.git.restored).toEqual([{ files: ["backlog.md", ".roboto/x.json"], message: "chore: leave backlog.md, .roboto/x.json to Roboto" }]);
    expect(w.git.calls).toContain("merge");
  });

  it("a protected file that is not Roboto's own is not put back: the task goes to a person", async () => {
    const w = world({ dispatcher: [DISPATCH], executor: [{}] });
    w.git.changed = [["src/a.ts", "backlog.md", "SPEC.md"]];
    const out = stopped(await runOnce(w.deps));
    expect(out.code).toBe("guard");
    expect(w.git.restored).toHaveLength(1); // backlog.md was put back first
    expect(out.message).toContain("SPEC.md");
    expect(out.message).not.toContain("backlog.md");
    expect(w.backlog.text).toContain("- [!] A1");
  });

  it("protects the configured globs, the backlog, and Roboto's own state, always", async () => {
    for (const bad of ["agents/executor.md", "backlog.md", "roboto.toml", ".roboto/events.jsonl", ".git/config"]) {
      const w = world({ dispatcher: [DISPATCH], executor: [{}] });
      w.git.changed = [[bad]];
      const g = w.git as unknown as { restore?: unknown };
      g.restore = undefined; // no way to put it back: that is a guard stop
      expect(stopped(await runOnce(w.deps)).code, bad).toBe("guard");
    }
    const ok = world({ dispatcher: [DISPATCH], observer: [APPROVE] });
    ok.git.changed = [["src/agents/x.ts", "docs/SPEC.md"]];
    expect((await runOnce(ok.deps)).kind).toBe("merged");
  });
});

describe("starting", () => {
  it("does nothing on a dirty tree, and spends nothing", async () => {
    const w = world({});
    w.git.readyResult = { ok: false, reason: "uncommitted changes in src/a.ts" };
    const before = w.backlog.text;
    const out = stopped(await runOnce(w.deps));
    expect(out).toMatchObject({ code: "dirty_tree", costUsd: 0 });
    expect(out.message).toContain("uncommitted changes in src/a.ts");
    expect(out.message).toContain("Commit or stash");
    expect(out.message).toContain("switch to main");
    expect(w.agent.requests).toHaveLength(0);
    expect(w.git.calls).toHaveLength(0);
    expect(w.backlog.text).toBe(before);
  });

  it("is idle when nothing is ready, and says who is waiting", async () => {
    const w = world({});
    w.backlog.text = "- [!] A1 Stuck\n- [x] A0 Done\n";
    const out = await runOnce(w.deps);
    expect(out).toEqual({ kind: "idle", reason: "no task is ready; 1 wait for a human (marked [!])" });
    expect(w.agent.requests).toHaveLength(0);
  });

  it("names the missing key when an open task waits for a task that is not in the backlog", async () => {
    const w = world({});
    w.backlog.text = "- [ ] A1 Stuck (after: XYZ)\n- [x] A0 Done\n";
    const out = await runOnce(w.deps);
    expect(out).toEqual({ kind: "idle", reason: "no task is ready; A1 waits for XYZ, which is not in the backlog" });
    expect(w.agent.requests).toHaveLength(0);
  });

  it("stalls after enough runs without a merge", async () => {
    const w = world({}, { recentRuns: () => [{ taskKey: "A1", merged: false }, { taskKey: "A1", merged: false }, { taskKey: "A1", merged: false }] });
    expect(stopped(await runOnce(w.deps)).code).toBe("stall");
    expect(w.agent.requests).toHaveLength(0);
  });

  it("waits for tomorrow when today's budget is spent", async () => {
    const w = world({});
    w.spend(5);
    expect(stopped(await runOnce(w.deps)).code).toBe("budget_day");
    expect(w.agent.requests).toHaveLength(0);
  });
});

describe("budget inside a run", () => {
  it("caps each step by what is left today", async () => {
    const w = world({ dispatcher: [DISPATCH], observer: [APPROVE] });
    w.spend(4.7); // $0.30 left; the specs allow $1 a step
    await runOnce(w.deps);
    expect(w.agent.of("dispatcher")[0]?.maxBudgetUsd).toBe(0.3);
  });

  it("stops the run when a step uses up the day", async () => {
    const w = world({ dispatcher: [{ ...DISPATCH, costUsd: 5 }] });
    const out = stopped(await runOnce(w.deps));
    expect(out.code).toBe("budget_day");
    expect(w.agent.of("executor")).toHaveLength(0);
  });
});

describe("the dispatcher's choice", () => {
  it("tries a ready task when the dispatcher says nothing is ready", async () => {
    const out = await runOnce(world({ dispatcher: [{ text: "TASK: none\nEverything depends on A9." }], observer: [APPROVE] }).deps);
    expect(out).toMatchObject({ kind: "merged" });
  });

  it("blocks only the task that needs a human decision", async () => {
    const w = world({ dispatcher: [{ text: "TASK: human\nShould the API be REST or GraphQL?" }] });
    const out = stopped(await runOnce(w.deps));
    expect(out).toMatchObject({ code: "human", task: "A1" });
    expect(out.message).toContain("REST or GraphQL");
    expect(parseBacklog(w.backlog.text).find(t => t.key === "A1")?.status).toBe("human");
  });

  it("refuses a task that is not ready, or no TASK line", async () => {
    expect(stopped(await runOnce(world({ dispatcher: [{ text: "TASK: A2\nbecause" }] }).deps)).message).toContain("not one of the ready tasks");
    expect(stopped(await runOnce(world({ dispatcher: [{ text: "I think we should refactor." }] }).deps)).code).toBe("sdk_error");
  });

  describe("a bad dispatcher answer gets one retry", () => {
    it("runs the task when the second answer is good, and names the error in the retry prompt", async () => {
      const w = world({ dispatcher: [{ text: "I think we should refactor." }, DISPATCH], executor: [{ text: "CHANGED: src/a.ts" }], observer: [APPROVE] });
      const out = await runOnce(w.deps);
      expect(out).toMatchObject({ kind: "merged", task: "A1" });
      const d = w.agent.of("dispatcher");
      expect(d).toHaveLength(2);
      expect(d[0]!.prompt).not.toContain("rejected");
      expect(d[1]!.prompt).toContain("did not answer with a TASK line");
    });

    it("retries when the first answer names a task that is not ready", async () => {
      const w = world({ dispatcher: [{ text: "TASK: A2 Second\nWHY: ok" }, DISPATCH], executor: [{ text: "CHANGED: src/a.ts" }], observer: [APPROVE] });
      expect(await runOnce(w.deps)).toMatchObject({ kind: "merged", task: "A1" });
      expect(w.agent.of("dispatcher")[1]!.prompt).toContain("chose A2");
    });

    it("stops with sdk_error naming both attempts when both answers are bad", async () => {
      const w = world({ dispatcher: [{ text: "no idea" }, { text: "TASK: A2 Second" }] });
      const out = stopped(await runOnce(w.deps));
      expect(out.code).toBe("sdk_error");
      expect(out.message).toContain("Attempt 1: The dispatcher did not answer with a TASK line.");
      expect(out.message).toContain("Attempt 2: The dispatcher chose A2");
      expect(w.agent.of("dispatcher")).toHaveLength(2);
      expect(w.agent.of("executor")).toHaveLength(0);
    });

    it("does not retry a good answer", async () => {
      const w = world({ dispatcher: [{ text: "TASK: none\nnothing" }] });
      await runOnce(w.deps);
      expect(w.agent.of("dispatcher")).toHaveLength(1);
    });

    it("still checks the budget before the retry", async () => {
      const w = world({ dispatcher: [{ text: "no idea", costUsd: 5 }, DISPATCH] });
      const out = stopped(await runOnce(w.deps));
      expect(out.code).toBe("budget_day");
      expect(w.agent.of("dispatcher")).toHaveLength(1);
    });
  });

  describe("a key that is not ready", () => {
    const MIXED = "# Backlog\n- [x] A0 Already done\n- [ ] A1 First thing\n- [ ] A2 Second thing (after: A9)\n- [ ] A3 Third thing\n- [ ] A9 Last thing (after: A2)\n";
    const cases: [string, string][] = [
      ["is not in the backlog", "Z9"],
      ["is already done", "A0"],
      ["has an unmet (after: ...)", "A2"],
    ];
    for (const [name, key] of cases) {
      it(`stops with sdk_error, lists the ready keys, and changes nothing when the key ${name}`, async () => {
        const w = world({ dispatcher: [{ text: `TASK: ${key} Whatever\nWHY: ok` }] });
        w.backlog.text = MIXED;
        const out = stopped(await runOnce(w.deps));
        expect(out.code).toBe("sdk_error");
        expect(out.message).toContain(`chose ${key}`);
        expect(out.message).toContain("(A1, A3)");
        expect(w.git.calls).toEqual([]);
        expect(w.git.committed).toEqual([]);
        expect(w.agent.of("executor")).toHaveLength(0);
        expect(w.backlog.text).toBe(MIXED);
      });
    }
  });
});

describe("failures", () => {
  /** A runner that never finishes on its own; it ends only when its signal aborts. */
  const hung: AgentRunner = {
    // eslint-disable-next-line require-yield
    async *run(req: StepRequest): AsyncGenerator<never, StepResult> {
      await new Promise<void>((resolve) => (req.signal?.aborted ? resolve() : req.signal?.addEventListener("abort", () => resolve())));
      return { outcome: "aborted", sessionId: null, numTurns: 0, costUsd: 0, text: null, errors: [] };
    },
  };

  it("stops with `timeout` when a step runs past its time limit", async () => {
    const w = world({}, { runner: hung, config: { ...CFG, stepTimeoutMs: 30 } });
    const out = stopped(await runOnce(w.deps));
    expect(out.code).toBe("timeout");
    expect(out.message).toContain("time limit");
  });

  it.each([3e9, 1e12])("does not abort a step when the time limit (%d ms) is longer than a timer holds", async (stepTimeoutMs) => {
    let aborted: boolean | undefined;
    const slow: AgentRunner = {
      // eslint-disable-next-line require-yield
      async *run(req: StepRequest): AsyncGenerator<never, StepResult> {
        await new Promise((resolve) => setTimeout(resolve, 10));
        aborted = req.signal?.aborted;
        return { outcome: aborted ? "aborted" : "success", sessionId: null, numTurns: 1, costUsd: 0, text: "TASK: none", errors: [] };
      },
    };
    const w = world({}, { runner: slow, config: { ...CFG, stepTimeoutMs } });
    const out = await runOnce(w.deps);
    expect(aborted).toBe(false);
    expect(w.records[0]?.result.outcome).toBe("success");
    expect(out).not.toMatchObject({ code: "timeout" });
  });

  it("still stops with `paused` when the person aborts, not the timeout", async () => {
    const ctl = new AbortController();
    const w = world({}, { runner: hung, config: { ...CFG, stepTimeoutMs: 60_000 }, signal: ctl.signal });
    setTimeout(() => ctl.abort(), 20);
    expect(stopped(await runOnce(w.deps)).code).toBe("paused");
  });

  it("maps an agent failure to its stop code, with the cost it still had", async () => {
    const w = world({ dispatcher: [{ outcome: "error_max_turns", costUsd: 0.25, errors: ["out of turns"] }] });
    const out = stopped(await runOnce(w.deps));
    expect(out).toMatchObject({ code: "max_turns", costUsd: 0.25 });
    expect(out.message).toContain("out of turns");
    expect(w.records).toHaveLength(1);
  });

  it("keeps the branch and does not mark done when the merge conflicts", async () => {
    const w = world({ dispatcher: [DISPATCH], observer: [APPROVE] });
    w.git.mergeResult = { ok: false, error: "CONFLICT in src/a.ts" };
    const out = stopped(await runOnce(w.deps));
    expect(out.code).toBe("merge_conflict");
    expect(w.backlog.text).toBe(BACKLOG);
    expect(w.git.calls).toContain("remove keep-branch");
    expect(w.git.calls).not.toContain("remove with-branch");
  });

  it("a failing worktree setup is a stop, not a merge", async () => {
    const w = world({ dispatcher: [DISPATCH] }, { config: { ...CFG, setup: ["pnpm install"] } });
    w.checks.results = [{ ok: false, output: "ERR_PNPM_FETCH" }];
    const out = stopped(await runOnce(w.deps));
    expect(out.code).toBe("sdk_error");
    expect(out.message).toContain("ERR_PNPM_FETCH");
    expect(w.agent.of("executor")).toHaveLength(0);
  });

  it.each([
    ["setup", false],
    ["setup", true],
    ["checks", false],
    ["checks", true],
  ] as const)("an abort during %s (result ok: %s) is `paused` and leaves the task open", async (during, ok) => {
    const ctl = new AbortController();
    const checks: ChecksPort = {
      async run() {
        ctl.abort();
        return { ok, output: "stopped" };
      },
    };
    const config = { ...CFG, setup: during === "setup" ? ["pnpm install"] : [] };
    const w = world({ dispatcher: [DISPATCH], observer: [APPROVE] }, { config, checks, signal: ctl.signal });
    const out = stopped(await runOnce(w.deps));
    expect(out.code).toBe("paused");
    expect(w.agent.of("executor")).toHaveLength(during === "setup" ? 0 : 1);
    expect(w.agent.of("observer")).toHaveLength(0);
    expect(w.backlog.text).toBe(BACKLOG);
    expect(w.git.calls).not.toContain("merge");
    expect(w.git.calls).toContain("remove keep-branch");
  });

  it("an unexpected error is a crash, and the worktree is still removed", async () => {
    const w = world({ dispatcher: [DISPATCH] });
    w.git.failCreate = true;
    expect(stopped(await runOnce(w.deps)).code).toBe("crash");
    const w2 = world({ dispatcher: [DISPATCH], executor: [{}] });
    w2.git.diff = async () => {
      throw new Error("git exploded");
    };
    expect(stopped(await runOnce(w2.deps)).code).toBe("crash");
    expect(w2.git.calls).toContain("remove keep-branch");
  });

  it("a failed commit is a crash that keeps the worktree, so the work is not lost", async () => {
    const w = world({ dispatcher: [DISPATCH], executor: [{}] });
    w.git.commitAll = async () => {
      throw new Error("git status: index file corrupt");
    };
    const out = stopped(await runOnce(w.deps));
    expect(out.code).toBe("crash");
    expect(JSON.stringify(out)).toContain("index file corrupt (the worktree is kept at /wt)");
    expect(w.git.calls.filter((c) => c.startsWith("remove"))).toEqual([]);
  });
});

describe("reading the agents' answers", () => {
  it("dispatch", () => {
    expect(parseDispatch("TASK: W3 Title\nWHY: x")).toEqual({ kind: "task", key: "W3" });
    expect(parseDispatch("TASK: W3 Title\nLEFT: the second half")).toEqual({ kind: "task", key: "W3", left: "the second half" });
    expect(parseDispatch("TASK: W3 Title\nLEFT: **none**")).toEqual({ kind: "task", key: "W3" });
    expect(parseDispatch("**TASK:** W3")).toBeNull(); // the format is a plain TASK: line
    expect(parseDispatch("TASK: `W3`.")).toEqual({ kind: "task", key: "W3" });
    expect(parseDispatch("TASK: none")).toEqual({ kind: "none", why: "" });
    expect(parseDispatch("hello")).toBeNull();
  });
  it("verdict", () => {
    expect(parseVerdict("VERDICT: approve\nREASONS: - a\nFEEDBACK: none")).toEqual({ verdict: "approve", reasons: "- a", feedback: "none" });
    expect(parseVerdict("VERDICT: changes\nREASONS: - x\n- y\nFEEDBACK: 1. fix\n2. test")).toEqual({ verdict: "changes", reasons: "- x\n- y", feedback: "1. fix\n2. test" });
    expect(parseVerdict("VERDICT: **block**\nREASONS: no")?.verdict).toBe("block");
    expect(parseVerdict("VERDICT: maybe")).toBeNull();
  });
  it("slug", () => {
    expect(slug("Add `roboto logs`: follow mode!")).toBe("add-roboto-logs-follow-mode");
    expect(slug("x".repeat(80))).toHaveLength(40);
  });
});

describe("never idle behind a task that waits for a person", () => {
  const STUCK = "# Backlog\n- [!] H1 Needs a decision\n  Roboto: the reviewer blocked it: the spec conflicts with the code.\n- [ ] T1 Waits on it (after: H1)\n";
  const plannerWorld = (replies: Record<string, Reply[]>, text = STUCK, improve = true, over: Partial<PipelineDeps> = {}) => {
    const w = world(replies, { specs: { dispatcher: spec("dispatcher"), executor: spec("executor"), observer: spec("observer"), planner: spec("planner") }, repoContext: () => ({ readme: "r", tree: ["a.ts"], commits: ["c"] }), ...over });
    w.deps.config = { ...CFG, improve };
    w.backlog.text = text;
    return w;
  };
  const SETTLE = { text: "DROP: H1 - the spec conflicts with the code, so it is replaced\nGOAL: keep going\n- [ ] IMP-1 The corrected version of H1\n  Evidence: x. Done when tests pass." };

  it("an open task that waits on a [!] one is not ready, so Roboto plans instead of idling", async () => {
    const w = plannerWorld({ planner: [SETTLE] });
    const out = await runOnce(w.deps);
    expect(w.records.map((r) => r.role)).toContain("planner");
    expect(out.kind).not.toBe("idle");
  });

  it("a DROP closes the [!] task with the reason, adds its replacement, and commits both", async () => {
    const w = plannerWorld({ planner: [SETTLE] });
    await runOnce(w.deps);
    const t = parseBacklog(w.backlog.text);
    expect(t.find((x) => x.key === "H1")?.status).toBe("done");
    expect(w.backlog.text).toContain("settled by the audit without a person: the spec conflicts with the code, so it is replaced");
    expect(t.find((x) => x.key === "IMP-1")?.status).toBe("open");
    expect(w.git.committed[0]?.message).toBe("chore(backlog): audit adds IMP-1; settle H1");
  });

  it("a plan that only settles tasks commits \"settle <keys>\" and writes no new task", async () => {
    const w = plannerWorld({ planner: [{ text: "DROP: H1 - the spec conflicts with the code\nDONE: x" }] });
    const before = parseBacklog(w.backlog.text).length;
    await runOnce(w.deps);
    const t = parseBacklog(w.backlog.text);
    expect(t.find((x) => x.key === "H1")?.status).toBe("done");
    expect(w.backlog.text).toContain("Roboto: settled by the audit without a person: the spec conflicts with the code");
    expect(t).toHaveLength(before);
    expect(w.git.committed[0]?.message).toBe("chore(backlog): settle H1");
  });

  it("a plan that settles a task makes the task behind it ready, and the same run builds it", async () => {
    const w = plannerWorld({ dispatcher: [{ text: "TASK: T1 Waits on it" }], planner: [{ text: "DROP: H1 - the spec conflicts with the code\nDONE: x" }], observer: [APPROVE] });
    const out = await runOnce(w.deps);
    expect(w.records.map((r) => r.role)).toEqual(expect.arrayContaining(["planner", "dispatcher", "executor"]));
    expect(w.agent.of("executor")).toHaveLength(1);
    expect(out).toMatchObject({ kind: "merged", task: "T1" });
    expect(w.git.committed[0]?.message).toBe("chore(backlog): settle H1");
  });

  it("when the dispatcher asks for a person, the planner settles what it can first, and the loop goes on", async () => {
    const text = "# Backlog\n- [!] H1 Old\n- [ ] A1 Manual check left\n";
    const w = plannerWorld({ dispatcher: [{ text: "TASK: human\nQUESTION: which one?" }], planner: [{ text: "DROP: H1 - only a manual check was left\nDONE: nothing else" }] }, text);
    w.backlog.text = text;
    const out = await runOnce(w.deps);
    expect(out).toMatchObject({ kind: "idle", reason: expect.stringContaining("settled") });
    expect(parseBacklog(w.backlog.text).find((x) => x.key === "H1")?.status).toBe("done");
  });

  it("if the planner can settle nothing, only the ready task is blocked", async () => {
    const text = "# Backlog\n- [!] H1 Real decision\n- [ ] A1 Needs it\n";
    const w = plannerWorld({ dispatcher: [{ text: "TASK: human\nQUESTION: which one?" }], planner: [{ text: "DONE: nothing I can settle" }] }, text);
    expect(stopped(await runOnce(w.deps))).toMatchObject({ code: "human", task: "A1" });
    expect(parseBacklog(w.backlog.text).find((x) => x.key === "H1")?.status).toBe("human");
  });

  it("without improving, the dispatcher's question goes straight to a person and no planner is paid for", async () => {
    const text = "# Backlog\n- [!] H1 Old\n- [ ] A1 Needs it\n";
    const w = plannerWorld({ dispatcher: [{ text: "TASK: human\nQUESTION: which one?" }] }, text, false);
    expect(stopped(await runOnce(w.deps)).code).toBe("human");
    expect(w.records.map((r) => r.role)).not.toContain("planner");
  });

  it("a plan that drops a task that is not waiting for a person is refused whole", async () => {
    const w = plannerWorld({ planner: [{ text: "DROP: T1 - not mine to drop\nGOAL: x\n- [ ] IMP-1 y" }] });
    expect(stopped(await runOnce(w.deps)).code).toBe("bad_plan");
    expect(parseBacklog(w.backlog.text).find((x) => x.key === "T1")?.status).toBe("open");
  });

  it("a bad_plan error is told to the next planner step, and forgotten once a plan is accepted", async () => {
    let err: string | null = null;
    const plans = { last: () => null, save: () => {}, lastError: () => err, saveError: (m: string | null) => void (err = m) };
    const w = plannerWorld({ planner: [{ text: "DROP: T1 - not mine to drop\nGOAL: x\n- [ ] IMP-1 y" }, { text: "DONE: nothing I can settle" }, { text: "DONE: nothing I can settle" }] }, STUCK, true, { plans });
    expect(stopped(await runOnce(w.deps)).code).toBe("bad_plan");
    expect(err).toContain("T1");
    await runOnce(w.deps);
    expect(err).toBeNull();
    await runOnce(w.deps);
    const prompts = w.agent.of("planner").map((r) => r.prompt);
    expect(prompts).toHaveLength(3);
    expect(prompts[0]).not.toContain("Your last answer was refused");
    expect(prompts[1]).toContain("Your last answer was refused:");
    expect(prompts[1]).toContain("T1");
    expect(prompts[2]).not.toContain("Your last answer was refused");
  });

  it("an answer with no GOAL line stops with bad_plan, the next planner prompt carries the reason, and a good plan clears it", async () => {
    let err: string | null = null;
    const plans = { last: () => null, save: () => {}, lastError: () => err, saveError: (m: string | null) => void (err = m) };
    const w = plannerWorld({ planner: [{ text: "- [ ] IMP-1 y" }, { text: "GOAL: x\n- [ ] IMP-1 y" }] }, STUCK, true, { plans });
    expect(stopped(await runOnce(w.deps)).code).toBe("bad_plan");
    const first = err as string | null;
    expect(first).toContain("no GOAL line");
    await runOnce(w.deps);
    const prompts = w.agent.of("planner").map((r) => r.prompt);
    expect(prompts[0]).not.toContain("Your last answer was refused");
    expect(prompts[1]).toContain("Your last answer was refused:");
    expect(prompts[1]).toContain(first as string);
    expect(err).toBeNull();
    expect(parseBacklog(w.backlog.text).some((x) => x.key === "IMP-1")).toBe(true);
  });

  it("a refused planner answer is saved clipped to 4000 characters, and cleared by the next accepted plan", async () => {
    const saved: (string | null)[] = [];
    const plans = { last: () => null, save: () => {}, saveRefused: (t: string | null) => void saved.push(t) };
    const long = "- [ ] IMP-1 y" + "é".repeat(5000);
    const w = plannerWorld({ planner: [{ text: long }, { text: "GOAL: x\n- [ ] IMP-1 y" }] }, STUCK, true, { plans });
    expect(stopped(await runOnce(w.deps)).code).toBe("bad_plan");
    expect(saved).toEqual([long.slice(0, 4000)]);
    await runOnce(w.deps);
    expect(saved).toEqual([long.slice(0, 4000), null]);
  });
  it.each([
    ["no GOAL line", "- [ ] IMP-1 y", "no GOAL line"],
    ["an empty GOAL", "GOAL:\n- [ ] IMP-1 y", "the GOAL line is empty"],
    ["a goal with no tasks", "GOAL: x", "a goal but no tasks"],
    ["a done task", "GOAL: x\n- [x] IMP-1 y", "IMP-1 is marked done"],
    ["a bad key", "GOAL: x\n- [ ] bad!id y", "is not a usable task id"],
    ["a duplicate key", "GOAL: x\n- [ ] T1 y", "task id T1 is already used"],
    ["a bad after link", "GOAL: x\n- [ ] IMP-1 y (after: ZZ-9)", "waits for ZZ-9, which is not an earlier task"],
    ["a title that is too long", `GOAL: x\n- [ ] IMP-1 ${"t".repeat(121)}`, "IMP-1: the title must be 1 to 120 characters"],
    ["a description that is too long", `GOAL: x\n- [ ] IMP-1 y\n  ${"d".repeat(1501)}`, "IMP-1: the description is longer than 1500 characters"],
  ])("a refused plan with %s names the rule in the bad_plan message and leaves the backlog alone", async (_name, answer, rule) => {
    const w = plannerWorld({ planner: [{ text: answer }] });
    const before = w.backlog.text;
    const out = stopped(await runOnce(w.deps));
    expect(out.code).toBe("bad_plan");
    expect(out.message).toContain(rule);
    expect(w.backlog.text).toBe(before);
  });
});

describe("bounded autonomous audits", () => {
  const goal = "Ship the product";
  const backlog = `# Backlog\n> Goal: ${goal}\n- [x] IMP-1 Earlier fix\n- [x] IMP-2 Earlier fix\n- [x] IMP-3 Earlier fix\n`;
  const specs = { dispatcher: spec("dispatcher"), executor: spec("executor"), observer: spec("observer"), planner: spec("planner") };

  it("does not call the planner after the per-goal limit, even when HEAD changes", async () => {
    const saved = { head: "old", done: false, auditGoal: goal, auditTasks: 3 };
    const w = world({}, { specs, repoContext: () => ({ readme: "", tree: [], commits: [] }),
      config: { ...CFG, improve: true, improveTotalTasks: 3 },
      plans: { last: () => saved, save: () => {} } });
    w.backlog.text = backlog;
    expect(await runOnce(w.deps)).toMatchObject({ kind: "idle", reason: expect.stringContaining("audit limit reached") });
    expect(w.records).toHaveLength(0);
  });

  it("counts legacy improvement tasks on upgrade", async () => {
    const w = world({}, { specs, repoContext: () => ({ readme: "", tree: [], commits: [] }),
      config: { ...CFG, improve: true, improveTotalTasks: 3 } });
    w.backlog.text = backlog;
    expect(await runOnce(w.deps)).toMatchObject({ kind: "idle", reason: expect.stringContaining("3/3") });
    expect(w.records).toHaveLength(0);
  });

  it("stops after a completed backlog when audits are disabled", async () => {
    const w = world({}, { specs, repoContext: () => ({ readme: "", tree: [], commits: [] }),
      config: { ...CFG, improve: false } });
    w.backlog.text = backlog;
    expect(await runOnce(w.deps)).toMatchObject({ kind: "idle", reason: expect.stringContaining("backlog completed") });
    expect(w.records).toHaveLength(0);
  });

  it("allows a new goal and persists the count of planned audit tasks", async () => {
    let saved = { head: "old", done: false, auditGoal: "Old goal", auditTasks: 3 };
    const w = world({ planner: [{ text: "GOAL: Ship the product\n- [ ] IMP-4 Fix a reproduced error" }],
      dispatcher: [{ text: "TASK: none" }], observer: [APPROVE] }, {
      specs, repoContext: () => ({ readme: "", tree: [], commits: [] }),
      config: { ...CFG, improve: true, improveTotalTasks: 1 },
      plans: { last: () => saved, save: p => { saved = { ...saved, ...p }; } },
    });
    w.backlog.text = backlog;
    expect(await runOnce(w.deps)).toMatchObject({ kind: "merged" });
    expect(saved).toMatchObject({ auditGoal: goal, auditTasks: 1 });
    expect(await runOnce(w.deps)).toMatchObject({ kind: "idle", reason: expect.stringContaining("audit limit reached") });
  });
});
