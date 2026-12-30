import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decisionFor, superviseDecision, type AgentRunner, type StepEventBody, type StepRequest, type StepResult } from "@roboto/core";
import { describe, expect, it } from "vitest";
import { answerDecision, saveDecision } from "../src/decisions.js";
import { DemoAgent } from "../src/demo-agent.js";
import { run, type Env } from "../src/main.js";
import { runCommand } from "../src/run.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** A real repository with a roboto.toml and a backlog, committed, on `main`. */
function project(opts: { config?: string; backlog?: string; remote?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "roboto-run-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test Person");
  git(dir, "config", "user.email", "test@example.com");
  writeFileSync(join(dir, "roboto.toml"), opts.config ?? "push_after_merge = false\n[guard]\nprotected = [\"SPEC.md\"]\n");
  writeFileSync(join(dir, "backlog.md"), opts.backlog ?? "# Backlog\n- [ ] T1 First task\n- [ ] T2 Second task\n");
  writeFileSync(join(dir, "SPEC.md"), "spec\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "chore: start");
  let bare = "";
  if (opts.remote) {
    bare = mkdtempSync(join(tmpdir(), "roboto-remote-"));
    git(bare, "init", "-q", "--bare", "-b", "main");
    git(dir, "remote", "add", "origin", bare);
    git(dir, "push", "-q", "-u", "origin", "main");
  }
  return { dir, bare };
}

function harness(over: Partial<Env> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const io: Env = { stdout: { write: (s) => out.push(s) }, stderr: { write: (s) => err.push(s) }, env: {}, now: () => new Date("2026-11-27T12:00:00Z"), ...over };
  return { io, out: () => out.join(""), err: () => err.join("") };
}

const lines = (file: string) => readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
const branches = (dir: string) => git(dir, "branch", "--format=%(refname:short)").split("\n").filter(Boolean).sort();

/** An executor that also edits a file the project protects. */
class Sneaky implements AgentRunner {
  async *run(req: StepRequest): AsyncGenerator<Extract<StepEventBody, { type: "assistant.text" }>, StepResult> {
    const ok = (text: string): StepResult => ({ outcome: "success", sessionId: "s", numTurns: 1, costUsd: 0.02, text, errors: [] });
    if (req.role === "dispatcher") return ok("TASK: T1 First task");
    if (req.role === "executor") {
      writeFileSync(join(req.cwd, "SPEC.md"), "rewritten by the executor\n");
      writeFileSync(join(req.cwd, "x.ts"), "export {};\n");
      spawnSync("git", ["add", "-A"], { cwd: req.cwd });
      spawnSync("git", ["commit", "-q", "-m", "feat: x"], { cwd: req.cwd });
      return ok("CHANGED");
    }
    return ok("VERDICT: approve");
  }
}

/** An executor that does its task and also marks it done in backlog.md, which only Roboto edits. */
class MarksItselfDone implements AgentRunner {
  async *run(req: StepRequest): AsyncGenerator<Extract<StepEventBody, { type: "assistant.text" }>, StepResult> {
    const ok = (text: string): StepResult => ({ outcome: "success", sessionId: "s", numTurns: 1, costUsd: 0.02, text, errors: [] });
    if (req.role === "dispatcher") return ok("TASK: T1 First task");
    if (req.role === "executor") {
      writeFileSync(join(req.cwd, "x.ts"), "export {};\n");
      writeFileSync(join(req.cwd, "backlog.md"), "# Backlog\n- [x] T1 First task\n- [ ] T2 Second task\n");
      spawnSync("git", ["add", "-A"], { cwd: req.cwd });
      spawnSync("git", ["commit", "-q", "-m", "feat: x"], { cwd: req.cwd });
      return ok("CHANGED: x.ts");
    }
    return ok("VERDICT: approve");
  }
}

describe("roboto run --once --fake, on a real repository", () => {
  it("an executor that edits backlog.md has it put back and the task still merges", async () => {
    const { dir } = project();
    const h = harness({ runner: new MarksItselfDone() });
    expect(await run(["run", dir, "--once"], h.io)).toBe(0);
    expect(h.out()).toContain("which only Roboto changes: putting it back");
    expect(h.out()).toContain("✓ merged T1");
    expect(existsSync(join(dir, "x.ts"))).toBe(true);
    expect(readFileSync(join(dir, "backlog.md"), "utf8")).toContain("- [x] T1 First task"); // Roboto marked it, once
    expect(git(dir, "log", "--format=%s")).toContain("chore: leave backlog.md to Roboto");
    expect(git(dir, "status", "--porcelain")).toBe("");
  });

  it("builds the first task in a worktree, merges it, marks it done, and cleans up", async () => {
    const { dir } = project();
    const h = harness();
    expect(await run(["run", dir, "--once", "--fake"], h.io)).toBe(0);
    expect(h.out()).toContain("✓ merged T1 (1 round");

    // the change is on main, as a merge commit, with the demo file
    expect(existsSync(join(dir, "DEMO.md"))).toBe(true);
    expect(git(dir, "log", "--first-parent", "--format=%s").split("\n")).toEqual(["chore(backlog): T1 done", "Merge T1: First task", "chore: start"]);
    expect(git(dir, "log", "--no-merges", "--format=%s").split("\n")).toContain("feat: demo change");
    expect(git(dir, "log", "--merges", "--format=%s")).toBe("Merge T1: First task");
    // the backlog says so, and only that task
    expect(readFileSync(join(dir, "backlog.md"), "utf8")).toBe("# Backlog\n- [x] T1 First task\n- [ ] T2 Second task\n");
    // no branch and no worktree left behind, and the tree is clean for the next run
    expect(branches(dir)).toEqual(["main"]);
    expect(git(dir, "worktree", "list").split("\n")).toHaveLength(1);
    expect(git(dir, "status", "--porcelain")).toBe("");
    // events, cost and the run were recorded
    expect(lines(join(dir, ".roboto", "ledger.jsonl")).map((l) => l.role)).toEqual(["dispatcher", "executor", "observer"]);
    expect(lines(join(dir, ".roboto", "runs.jsonl"))).toEqual([{ at: "2026-11-27T12:00:00.000Z", taskKey: "T1", merged: true, kind: "merged" }]);
  });

  it("runs the project's checks in the worktree, and a failing check blocks the merge", async () => {
    const { dir } = project({ config: 'push_after_merge = false\nmax_review_rounds = 2\n[checks]\ncommands = ["test -f ok.flag"]\n' });
    const h = harness();
    expect(await run(["run", dir, "--once", "--fake"], h.io)).toBe(1);
    expect(h.out()).toContain("stopped (human) on T1");
    expect(h.out()).toContain("checks still fail after 2 rounds");
    expect(h.out()).toContain("The checks failed");
    // the task is marked for a human, with the reason, and its branch is kept for a look
    expect(readFileSync(join(dir, "backlog.md"), "utf8")).toContain("- [!] T1 First task\n  Roboto: the checks still fail after 2 rounds");
    expect(branches(dir).filter((b) => b.startsWith("roboto/t1-first-task"))).toHaveLength(1);
    expect(existsSync(join(dir, "DEMO.md"))).toBe(false);
    expect(git(dir, "status", "--porcelain")).toBe("");
  });

  it("pushes the merge to the remote when the project wants it", async () => {
    const { dir, bare } = project({ config: "push_after_merge = true\n", remote: true });
    const h = harness();
    expect(await run(["run", dir, "--once", "--fake"], h.io)).toBe(0);
    expect(h.out()).toContain(", pushed");
    expect(git(bare, "log", "--format=%s", "-n", "1", "main")).toBe("chore(backlog): T1 done");
  });

  it("reports a push that fails, and the merge still stands", async () => {
    const { dir } = project({ config: "push_after_merge = true\n" }); // no remote
    const h = harness();
    expect(await run(["run", dir, "--once", "--fake"], h.io)).toBe(0);
    expect(h.out()).toContain("NOT pushed");
    expect(existsSync(join(dir, "DEMO.md"))).toBe(true);
  });

  it("never merges a change to a protected file, and keeps the branch", async () => {
    const { dir } = project();
    const h = harness({ runner: new Sneaky() });
    expect(await run(["run", dir, "--once"], h.io)).toBe(1);
    expect(h.out()).toContain("stopped (guard) on T1");
    expect(h.out()).toContain("SPEC.md");
    expect(readFileSync(join(dir, "SPEC.md"), "utf8")).toBe("spec\n");
    expect(existsSync(join(dir, "x.ts"))).toBe(false);
    expect(readFileSync(join(dir, "backlog.md"), "utf8")).toContain("- [!] T1"); // handed to a person, so the loop can go on
    expect(branches(dir).filter((b) => b.startsWith("roboto/"))).toHaveLength(1);
  });

  it("a plan that breaks the rules stops the run and leaves the backlog alone", async () => {
    const answers: string[] = [
      "I think you should improve things.", // no goal
      "GOAL: g\n- [ ] T1 Reuses a taken id", // collides with the backlog
      "GOAL: g\n- [ ] N1 Waits for a ghost (after: GHOST)",
    ];
    for (const answer of answers) {
      const { dir } = project({ backlog: "# Backlog\n- [x] T1 Done\n" });
      const runner: AgentRunner = { async *run() { return { outcome: "success", sessionId: "s", numTurns: 1, costUsd: 0.2, text: answer, errors: [] } as StepResult; } };
      const h = harness({ runner });
      expect(await run(["run", dir, "--once"], h.io)).toBe(1);
      expect(h.out()).toContain("stopped (bad_plan)");
      expect(readFileSync(join(dir, "backlog.md"), "utf8")).toBe("# Backlog\n- [x] T1 Done\n");
      expect(git(dir, "log", "--oneline")).not.toContain("plan");
      expect(lines(join(dir, ".roboto", "ledger.jsonl")).map((l) => l.role)).toEqual(["planner"]); // the failed attempt is still paid for, and shown
    }
  });

  it("a refused plan is kept, and the next run's planner is told why, then it is cleared", async () => {
    const { dir } = project({ backlog: "# Backlog\n- [x] T1 Done\n" });
    const prompts: string[] = [];
    const answers = ["I think you should improve things.", "GOAL: g\n- [ ] D1 A good task\n  Do it."];
    const runner: AgentRunner = {
      async *run(req) {
        if (req.role === "planner") prompts.push(req.prompt);
        const text = req.role === "planner" ? (answers.shift() ?? "GOAL: none\nDONE: nothing left") : "VERDICT: approve";
        return { outcome: "success", sessionId: "s", numTurns: 1, costUsd: 0.01, text, errors: [] } as StepResult;
      },
    };
    expect(await run(["run", dir, "--once"], harness({ runner }).io)).toBe(1);
    const kept = readFileSync(join(dir, ".roboto", "last-plan-error.txt"), "utf8");
    expect(kept.length).toBeGreaterThan(1);
    expect(prompts[0]).not.toContain("Your last answer was refused");

    await run(["run", dir, "--once"], harness({ runner }).io);
    expect(prompts[1]).toContain(`Your last answer was refused: ${kept.trim()}`);
    // the second answer was accepted (or at least parsed), so the error is gone
    expect(existsSync(join(dir, ".roboto", "last-plan-error.txt"))).toBe(false);
  });

  it("refuses to run on a dirty tree, or off the base branch, and spends nothing", async () => {
    const { dir } = project();
    writeFileSync(join(dir, "mine.ts"), "unfinished\n");
    const dirty = harness();
    expect(await run(["run", dir, "--once", "--fake"], dirty.io)).toBe(1);
    expect(dirty.out()).toContain("stopped (dirty_tree)");
    expect(dirty.out()).toContain("mine.ts");
    expect(existsSync(join(dir, ".roboto", "ledger.jsonl"))).toBe(false);

    const clean = project();
    git(clean.dir, "checkout", "-q", "-b", "feature");
    const off = harness();
    expect(await run(["run", clean.dir, "--once", "--fake"], off.io)).toBe(1);
    expect(off.out()).toContain('on "feature", not "main"');
  });

  it("with nothing open, plans from the repository and builds the plan", async () => {
    const { dir } = project({ config: "push_after_merge = false\nimprove = false\n", backlog: "# Backlog\n- [x] T1 Done\n" });
    const h = harness();
    expect(await run(["run", dir, "--once", "--fake"], h.io)).toBe(0);
    expect(h.out()).toContain("planned 1 task toward: Show the demo agent planning its own work.");
    expect(h.out()).toContain("✓ merged D1");
    const backlog = readFileSync(join(dir, "backlog.md"), "utf8");
    expect(backlog).toContain("> Goal: Show the demo agent planning its own work.");
    expect(backlog).toContain("- [x] D1 Add a line to DEMO.md");
    expect(backlog).toContain("- [x] T1 Done"); // what was there stays
    const log = git(dir, "log", "--first-parent", "--format=%s");
    expect(log).toContain("chore(backlog): plan D1");
    expect(git(dir, "status", "--porcelain")).toBe("");
  });

  it("with no backlog file at all, writes one", async () => {
    const { dir } = project();
    git(dir, "rm", "-q", "backlog.md");
    git(dir, "commit", "-qm", "chore: no backlog");
    expect(await run(["run", dir, "--once", "--fake"], harness().io)).toBe(0);
    expect(readFileSync(join(dir, "backlog.md"), "utf8")).toMatch(/^# Backlog\n\n> Goal: /);
  });

  it("is idle when the planner says nothing is left, and does not ask again at the same commit", async () => {
    const { dir } = project({ config: "push_after_merge = false\nimprove = false\n", backlog: "# Backlog\n- [x] D1 Already done\n" });
    const first = harness();
    expect(await run(["run", dir, "--once", "--fake"], first.io)).toBe(0);
    expect(first.out()).toContain("idle: the planner found nothing left to do: the demo plan has been carried out");
    const ledgerLines = () => readFileSync(join(dir, ".roboto", "ledger.jsonl"), "utf8").trim().split("\n").length;
    expect(ledgerLines()).toBe(1); // one planner step
    const again = harness();
    await run(["run", dir, "--once", "--fake"], again.io);
    expect(again.out()).toContain("idle: no task is ready");
    expect(ledgerLines()).toBe(1); // nothing new was spent
  });

  it("a task that waits on a [!] one does not keep Roboto idle: nothing is ready, so it plans", async () => {
    const waiting = project({ config: "push_after_merge = false\nimprove = true\n", backlog: "# Backlog\n- [ ] T1 Blocked (after: H1)\n- [!] H1 Needs a decision\n" });
    const h = harness();
    await run(["run", waiting.dir, "--once", "--fake"], h.io);
    expect(h.out()).toContain("no ready task: auditing the project");
    expect(existsSync(join(waiting.dir, ".roboto", "ledger.jsonl"))).toBe(true); // the planner step was paid for
  });

  it("does not start while paused, and starts after resume", async () => {
    const { dir } = project();
    await run(["pause", dir], harness().io);
    const paused = harness();
    expect(await run(["run", dir, "--once", "--fake"], paused.io)).toBe(0);
    expect(paused.out()).toContain("paused (roboto resume");
    expect(existsSync(join(dir, "DEMO.md"))).toBe(false);
    await run(["resume", dir], harness().io);
    expect(await run(["run", dir, "--once", "--fake"], harness().io)).toBe(0);
    expect(existsSync(join(dir, "DEMO.md"))).toBe(true);
  });

  it("a PAUSE made mid-run ends the loop with exit code 1: no second task, and the stop is `paused`, not a stall", async () => {
    const { dir } = project();
    let executors = 0;
    class Pausing implements AgentRunner {
      async *run(req: StepRequest): AsyncGenerator<Extract<StepEventBody, { type: "assistant.text" }>, StepResult> {
        const result = (outcome: StepResult["outcome"], text: string): StepResult => ({ outcome, sessionId: "s", numTurns: 1, costUsd: 0.01, text, errors: [] });
        if (req.role === "dispatcher") return result("success", "TASK: T1 First task");
        executors++;
        mkdirSync(join(dir, ".roboto"), { recursive: true });
        writeFileSync(join(dir, ".roboto", "PAUSE"), ""); // the owner pauses while the executor works
        return result("aborted", "");
      }
    }
    // A fake sleep and a timeout: if the loop wrongly waits instead of returning, the test fails rather than hangs.
    const sleeps: number[] = [];
    const h = harness({
      runner: new Pausing(),
      env: { ROBOTO_HOME: mkdtempSync(join(tmpdir(), "roboto-home-")) },
      sleep: async (ms) => {
        sleeps.push(ms);
        throw new Error("the loop must not rest after a paused stop");
      },
    });
    expect(await run(["run", dir], h.io)).toBe(1);
    expect(sleeps).toEqual([]);
    expect(executors).toBe(1);
    expect(readFileSync(join(dir, "backlog.md"), "utf8")).toContain("- [ ] T2 Second task");
    expect(readFileSync(join(dir, "backlog.md"), "utf8")).not.toContain("- [x]");
    const runs = lines(join(dir, ".roboto", "runs.jsonl"));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ kind: "stopped", code: "paused" });
    expect(h.out()).toContain("stopped (paused)");
    expect(h.out()).not.toContain("stall");
    expect(h.out()).not.toContain("not giving up");
  }, 20000);

  it("an abort during an executor step (stop --now) exits 0, so the supervisor does not start Roboto again", async () => {
    const { dir } = project();
    const ctl = new AbortController();
    class Stopping implements AgentRunner {
      async *run(req: StepRequest): AsyncGenerator<Extract<StepEventBody, { type: "assistant.text" }>, StepResult> {
        const result = (outcome: StepResult["outcome"], text: string): StepResult => ({ outcome, sessionId: "s", numTurns: 1, costUsd: 0.01, text, errors: [] });
        if (req.role === "dispatcher") return result("success", "TASK: T1 First task");
        ctl.abort(); // the owner runs `roboto stop --now` while the executor works
        return result("aborted", "");
      }
    }
    const out: string[] = [];
    const code = await runCommand({ dir, once: false, fake: false, runner: new Stopping(), now: () => new Date("2026-11-27T12:00:00Z"), signal: ctl.signal, sleep: async () => { throw new Error("the loop must not rest after an abort"); } }, { line: (s = "") => void out.push(s) });
    expect(code).toBe(0);
    expect(out.join("\n")).toContain("stopped (paused)");
    expect(readFileSync(join(dir, "backlog.md"), "utf8")).toContain("- [ ] T1 First task");
    expect(superviseDecision({ code, ranMs: 1000 }, { quickCrashes: 0, unconfirmed: false, stopRequested: false }).action).toBe("stop");
  }, 20000);

  it("a project's own agents override Roboto's, and the budget is enforced by cost", async () => {
    const { dir } = project({ config: "push_after_merge = false\n[budget]\ndaily_usd = 0.02\n" });
    const h = harness();
    // the demo agent costs $0.01 a step: the dispatcher and executor spend the $0.02 day, so the observer is not started
    expect(await run(["run", dir, "--once", "--fake"], h.io)).toBe(1);
    expect(h.out()).toContain("stopped (budget_day)");
    expect(existsSync(join(dir, "DEMO.md"))).toBe(false);
  });
});

describe("keep improving", () => {
  const plannerSteps = (dir: string) => lines(join(dir, ".roboto", "ledger.jsonl")).filter((l) => l.role === "planner").length;

  it("with nothing open it audits the project and adds tasks, committed, then builds them", async () => {
    const { dir } = project({ config: "push_after_merge = false\nimprove = true\n", backlog: "# Backlog\n- [x] T1 Done\n" });
    const h = harness();
    expect(await run(["run", dir, "--once", "--fake"], h.io)).toBe(0);
    expect(h.out()).toContain("auditing the project for what to improve");
    expect(h.out()).toContain("audit found 1 task");
    expect(git(dir, "log", "--first-parent", "--format=%s")).toContain("chore(backlog): audit adds D1");
  });

  it("an audit that finds nothing is not repeated until the pause is over, even at a new commit", async () => {
    const { dir } = project({ config: "push_after_merge = false\nimprove = true\nimprove_pause_minutes = 30\n", backlog: "# Backlog\n- [x] D1 Already done\n" });
    const first = harness();
    await run(["run", dir, "--once", "--fake"], first.io);
    expect(first.out()).toContain("idle: the audit found nothing worth changing: the demo plan has been carried out");
    expect(plannerSteps(dir)).toBe(1);

    writeFileSync(join(dir, "NOTE.md"), "a person changed the project\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "docs: a note");
    const soon = harness({ now: () => new Date("2026-11-27T12:10:00Z") });
    await run(["run", dir, "--once", "--fake"], soon.io);
    expect(soon.out()).toContain("idle: audited the project and found nothing worth changing");
    expect(plannerSteps(dir)).toBe(1);

    const later = harness({ now: () => new Date("2026-11-27T12:31:00Z") });
    await run(["run", dir, "--once", "--fake"], later.io);
    expect(later.out()).toContain("auditing the project for what to improve");
    expect(plannerSteps(dir)).toBe(2);
  });

  it("recent stops are handed to the audit as problems to look into", async () => {
    const { dir } = project({ config: "push_after_merge = false\nimprove = true\n", backlog: "# Backlog\n- [x] T1 Done\n" });
    mkdirSync(join(dir, ".roboto"), { recursive: true });
    writeFileSync(join(dir, ".roboto", "runs.jsonl"), JSON.stringify({ at: "2026-11-27T10:00:00Z", taskKey: "T9", merged: false, kind: "stopped", code: "guard" }) + "\n");
    const prompts: string[] = [];
    const { DemoAgent } = await import("../src/demo-agent.js");
    const spy = { run: (req: Parameters<InstanceType<typeof DemoAgent>["run"]>[0]) => (req.role === "planner" && prompts.push(req.prompt), new DemoAgent().run(req)) };
    await run(["run", dir, "--once", "--fake"], harness({ runner: spy as never }).io);
    expect(prompts[0]).toContain("BOUNDED AUDIT");
    expect(prompts[0]).toContain("T9 stopped with guard");
    expect(prompts[0]).toContain("IMP-1");
  });
});

describe("the loop", () => {
  it("works through the backlog, waits between runs, then idles, and stops on a signal", async () => {
    const { dir } = project({ config: "push_after_merge = false\nimprove = false\nstep_delay_seconds = 3600\ntick_seconds = 600\n" });
    const ctl = new AbortController();
    const waits: number[] = [];
    const out: string[] = [];
    const code = await runCommand(
      {
        dir,
        once: false,
        fake: true,
        now: () => new Date("2026-11-27T12:00:00Z"),
        signal: ctl.signal,
        sleep: async (ms) => {
          waits.push(ms);
          if (waits.length === 4) ctl.abort(); // after three merges and one idle wait
        },
      },
      { line: (s = "") => void out.push(s) },
    );
    expect(code).toBe(0);
    expect(waits).toEqual([3_600_000, 3_600_000, 3_600_000, 600_000]);
    expect(out.join("\n")).toContain("✓ merged T1");
    expect(out.join("\n")).toContain("✓ merged T2");
    expect(out.join("\n")).toContain("✓ merged D1"); // the planner added it when the backlog ran out
    expect(out.join("\n")).toContain("idle: backlog completed; waiting for owner tasks");
    expect(readFileSync(join(dir, "backlog.md"), "utf8")).toMatch(/- \[x\] T1 First task\n- \[x\] T2 Second task\n[\s\S]*- \[x\] D1 /);
    expect(out[out.length - 1]).toBe("stopped.");
  });

  it("goes on to the next task after one needs a human, but stops for a stop it cannot fix", async () => {
    const { dir } = project({ config: 'push_after_merge = false\nmax_review_rounds = 1\n[checks]\ncommands = ["test -f ok.flag"]\n' });
    const ctl = new AbortController();
    const waits: number[] = [];
    const out: string[] = [];
    await runCommand({ dir, once: false, fake: true, now: () => new Date("2026-11-27T12:00:00Z"), signal: ctl.signal, sleep: async (ms) => void (waits.push(ms), waits.length === 2 && ctl.abort()) }, { line: (s = "") => void out.push(s) });
    // T1 and T2 each fail the check, each is handed to a human, and the loop carries on between them
    expect(readFileSync(join(dir, "backlog.md"), "utf8")).toMatch(/- \[!\] T1[\s\S]*- \[!\] T2/);
    expect(waits).toHaveLength(2);

    // a task that needs a protected file is handed to a person; the loop does not end
    const sneaky = project();
    const out2: string[] = [];
    const ctl2 = new AbortController();
    const code = await runCommand({ dir: sneaky.dir, once: false, fake: false, runner: new Sneaky(), now: () => new Date("2026-11-27T12:00:00Z"), signal: ctl2.signal, sleep: async () => ctl2.abort() }, { line: (s = "") => void out2.push(s) });
    expect(code).toBe(0);
    expect(out2.join("\n")).toContain("stopped (guard) on T1");
    expect(out2.join("\n")).not.toContain("Roboto stops here");
    expect(readFileSync(join(sneaky.dir, "backlog.md"), "utf8")).toMatch(/- \[!\] T1 First task\n\s+Roboto: it needs to change protected files \(SPEC\.md\)/);
  });

  it("a stop it can only wait out is waited out with growing pauses, never the end of the loop", async () => {
    const { dir } = project();
    writeFileSync(join(dir, "dirty.txt"), "someone's unfinished work\n"); // an untracked file is enough for dirty_tree
    const ctl = new AbortController();
    const waits: number[] = [];
    const out: string[] = [];
    const code = await runCommand({ dir, once: false, fake: true, now: () => new Date("2026-11-27T12:00:00Z"), signal: ctl.signal, sleep: async (ms) => void (waits.push(ms), waits.length === 3 && ctl.abort()) }, { line: (s = "") => void out.push(s) });
    expect(code).toBe(0);
    expect(waits).toEqual([300_000, 600_000, 1_200_000]);
    expect(out.join("\n")).toContain("not giving up");
    expect(out.join("\n")).not.toContain("Roboto stops here");
  });

  it("a planner that keeps answering without a GOAL is retried only up to the restart limit, then the stall guard stops asking the planner", async () => {
    const { dir } = project({ config: "push_after_merge = false\nstep_delay_seconds = 100\n", backlog: "# Backlog\n- [x] T1 Done\n" });
    const home = mkdtempSync(join(tmpdir(), "roboto-home-"));
    let planned = 0;
    const runner: AgentRunner = {
      async *run(req) {
        if (req.role === "planner") planned++;
        return { outcome: "success", sessionId: "s", numTurns: 1, costUsd: 0.01, text: "I think you should improve things.", errors: [] } as StepResult;
      },
    };
    const ctl = new AbortController();
    const waits: number[] = [];
    const out: string[] = [];
    const code = await runCommand(
      { dir, home, once: false, fake: false, runner, now: () => new Date("2026-11-27T12:00:00Z"), signal: ctl.signal, sleep: async (ms) => void (waits.push(ms), waits.length === 6 && ctl.abort()) },
      { line: (s = "") => void out.push(s) },
    );
    const text = out.join("\n");
    expect(code).toBe(0);
    // three quick restarts (the limit), then the stop is waited out with growing pauses instead of being retried at once
    expect(waits).toEqual([100_000, 100_000, 100_000, 300_000, 600_000, 1_200_000]);
    expect(text).toContain("(restart 3)");
    expect(text).not.toContain("(restart 4)");
    expect(text).toContain("bad_plan: not giving up");
    // the stall guard (stall_runs = 4) stops the planner from being asked a fifth time in the window
    expect(planned).toBe(4);
    expect(text).toContain("stall: not giving up");
    expect(readFileSync(join(dir, "backlog.md"), "utf8")).toBe("# Backlog\n- [x] T1 Done\n");
  });

  it("a setting edited during a run (improve) takes effect on the next round", async () => {
    const config = "push_after_merge = false\nstep_delay_seconds = 100\n";
    const { dir } = project({ config: `${config}improve = false\n`, backlog: "# Backlog\n- [ ] T1 First task\n" });
    const home = mkdtempSync(join(tmpdir(), "roboto-home-"));
    const ctl = new AbortController();
    const out: string[] = [];
    let waits = 0;
    await runCommand(
      {
        dir,
        home,
        once: false,
        fake: true,
        now: () => new Date("2026-11-27T12:00:00Z"),
        signal: ctl.signal,
        sleep: async () => {
          if (++waits > 1) return ctl.abort();
          expect(out.join("\n")).not.toContain("auditing the project");
          writeFileSync(join(dir, "roboto.toml"), `${config}improve = true\n`);
          git(dir, "commit", "-q", "-am", "chore: improve on"); // a dirty tree would stop the next round
        },
      },
      { line: (s = "") => void out.push(s) },
    );
    expect(out.join("\n")).toContain("settings reloaded");
    expect(out.join("\n")).toContain("auditing the project for what to improve");
  });

  it("waits for the budget to reset, then carries on", async () => {
    const { dir } = project({ config: "push_after_merge = false\n[budget]\ndaily_usd = 0.01\n" });
    let now = new Date("2026-11-27T22:00:00Z");
    const ctl = new AbortController();
    const waits: number[] = [];
    const out: string[] = [];
    await runCommand(
      {
        dir,
        once: false,
        fake: true,
        now: () => now,
        signal: ctl.signal,
        sleep: async (ms) => {
          waits.push(ms);
          if (waits.length === 1) now = new Date("2026-11-28T00:01:00Z");
          else ctl.abort();
        },
      },
      { line: (s = "") => void out.push(s) },
    );
    expect(waits[0]).toBe((2 * 3600 + 60) * 1000); // to 00:00 UTC, plus a minute
    expect(out.join("\n")).toContain("waiting 121 min for the budget to reset");
  });
});

describe("the demo agent", () => {
  it("picks the first ready task named in the prompt", async () => {
    const gen = new DemoAgent().run({ role: "dispatcher", prompt: "Tasks ready to start (x), in priority order: Z9, Z10.\nrest", spec: {} as never, cwd: ".", maxBudgetUsd: 1 });
    let r = await gen.next();
    while (!r.done) r = await gen.next();
    expect(r.value.text).toContain("TASK: Z9");
  });
});

describe("backlog changes made outside a run", () => {
  it("a decision answer is committed without being blamed on Jira", async () => {
    const { dir } = project({ config: "push_after_merge = false\n", backlog: "# Backlog\n- [!] T1 First task\n" });
    writeFileSync(join(dir, ".git", "info", "exclude"), ".roboto/\n");
    const now = new Date("2026-11-27T12:00:00Z");
    saveDecision(dir, decisionFor({ code: "review_block", message: "Msg.", task: "T1" }, { id: "d1", now })!);
    answerDecision(dir, "d1", "1", "ana", now); // retry with feedback: reopens T1
    expect(git(dir, "status", "--porcelain")).toContain("backlog.md");
    const h = harness({ env: { ROBOTO_HOME: mkdtempSync(join(tmpdir(), "roboto-home-")) } });
    expect(await run(["run", dir, "--once", "--fake"], h.io)).toBe(0);
    expect(h.out()).toContain("backlog: committed changes made outside a run");
    expect(h.out()).not.toContain("Jira");
    const subjects = git(dir, "log", "--format=%s");
    expect(subjects).toContain("chore(backlog): changes made outside a run");
    expect(subjects).not.toContain("Jira");
  });

  it("are committed before the next task, so the tree is clean and the run does not stop on dirty_tree", async () => {
    const { dir } = project({ config: "push_after_merge = false\n", backlog: "# Backlog\n- [x] T1 Done\n" });
    writeFileSync(join(dir, "backlog.md"), "# Backlog\n- [x] T1 Done\n- [ ] J1 From Jira\n"); // what the worker's append leaves behind
    const h = harness();
    expect(await run(["run", dir, "--once", "--fake"], h.io)).toBe(0);
    expect(h.out()).toContain("committed changes made outside a run");
    expect(h.out()).not.toContain("dirty_tree");
    expect(git(dir, "log", "--format=%s")).toContain("chore(backlog): changes made outside a run");
    expect(git(dir, "status", "--porcelain")).toBe("");
  });

  it("are left alone on a branch that is not the base: Roboto must not commit on someone's feature branch", async () => {
    const { dir } = project({ backlog: "# Backlog\n- [x] T1 Done\n" });
    git(dir, "checkout", "-q", "-b", "feature");
    writeFileSync(join(dir, "backlog.md"), "# Backlog\n- [x] T1 Done\n- [ ] J1 From Jira\n");
    const { GitCli } = await import("../src/git.js");
    const g = new GitCli(dir, join(dir, ".roboto", "worktrees"));
    expect(await g.commitIfDirty(["backlog.md"], "chore: x", "main")).toBe(false);
    expect(git(dir, "status", "--porcelain")).toContain("backlog.md");
    git(dir, "checkout", "-q", "main");
  });
});

describe("roboto run, at the start", () => {
  it("sweeps old writeFileAtomic temp files from the project, .roboto, decisions and notes, and keeps fresh ones", async () => {
    const { dir } = project();
    const h = harness();
    const now = h.io.now().getTime();
    const folders = [dir, join(dir, ".roboto"), join(dir, ".roboto", "decisions"), join(dir, ".roboto", "notes")];
    const old = new Date(now - 10 * 60_000);
    for (const f of folders) {
      mkdirSync(f, { recursive: true });
      writeFileSync(join(f, "x.json.1.0.tmp"), "old");
      utimesSync(join(f, "x.json.1.0.tmp"), old, old);
      writeFileSync(join(f, "y.json.1.1.tmp"), "fresh");
      utimesSync(join(f, "y.json.1.1.tmp"), new Date(now), new Date(now));
    }
    await run(["run", dir, "--once", "--fake"], h.io);
    for (const f of folders) {
      expect(existsSync(join(f, "x.json.1.0.tmp"))).toBe(false);
      expect(existsSync(join(f, "y.json.1.1.tmp"))).toBe(true);
    }
  });
});
