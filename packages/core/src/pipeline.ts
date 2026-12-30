import type { AgentSpec, StopCode } from "@roboto/shared";
import { usageLimitText } from "./limit.js";
import { describeStuck, duplicateKeys, findTask, parseBacklog, ready, setStatus, stuckDeps, type Task } from "./backlog.js";
import { MAX_PLAN_TASKS, applyDrops, goalOf, parsePlan, planPrompt, renderPlan, type PlanContext } from "./plan.js";
import { checkBudgets, dayKey } from "./budget.js";
import { matchesAny } from "./glob.js";
import { dispatchPrompt, executePrompt, parseDispatch, parseVerdict, reviewPrompt, slug } from "./prompts.js";
import { STOPS } from "./stop.js";
import { stopCodeFor, executeStep, type AgentRunner, type StepEvent, type StepResult } from "./step.js";
import { isStalled, type RunSummary } from "./stall.js";
import { stepCap } from "./budget.js";
import { cutAtCodePoint } from "./memory.js";

export interface GitPort {
  /** Is the base checkout clean and on the base branch? Roboto never merges into unfinished work. */
  ready(base: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** The base checkout's current commit, to tell whether anything changed since the last plan. */
  head?(): Promise<string>;
  /** A new worktree on a new branch off `base`; returns its folder. */
  createWorktree(branch: string, base: string): Promise<string>;
  removeWorktree(path: string, branch: string, deleteBranch: boolean): Promise<void>;
  /** Commit whatever is uncommitted in the worktree. True when it committed something. */
  commitAll(path: string, message: string): Promise<boolean>;
  /** Files the branch changed since it left `base`. */
  changedFiles(path: string, base: string): Promise<string[]>;
  /** Put these files back to what they were where the branch left `base`, and commit that. Without it, a stray edit to them is a guard stop. */
  restore?(path: string, base: string, files: string[], message: string): Promise<void>;
  diff(path: string, base: string): Promise<string>;
  /** Merge the branch into the base checkout with a merge commit. */
  merge(branch: string, message: string): Promise<{ ok: true; sha: string } | { ok: false; error: string }>;
  /** Commit these files in the base checkout. */
  commitFiles(files: string[], message: string): Promise<void>;
  push(base: string): Promise<{ ok: true } | { ok: false; error: string }>;
}

export interface ChecksPort {
  run(cwd: string, commands: readonly string[]): Promise<{ ok: boolean; output: string }>;
}

export interface BacklogPort {
  read(): string;
  write(text: string): void;
  /** The file's path relative to the repository, for committing. */
  readonly path: string;
}

export interface PipelineConfig {
  baseBranch: string;
  maxReviewRounds: number;
  stallRuns: number;
  dailyUsd: number;
  /** The machine-wide cap over all instances; unset or 0 means none. */
  globalDailyUsd?: number;
  pushAfterMerge: boolean;
  setup: readonly string[];
  checks: readonly string[];
  protectedGlobs: readonly string[];
  /** The repository folder, where the read-only roles work. */
  cwd?: string;
  /** The most tasks one plan may add. */
  maxPlanTasks?: number;
  /** Keep improving: with nothing open, audit the project for bugs and gaps instead of going quiet. */
  improve?: boolean;
  /** The shortest wait between two audits that found nothing, in milliseconds. Default 30 minutes. */
  improveEveryMs?: number;
  /** Maximum number of autonomous audit tasks per goal. */
  improveTotalTasks?: number;
  /** The longest one step may run, in milliseconds. Default 30 minutes. */
  stepTimeoutMs?: number;
}

const DEFAULT_STEP_TIMEOUT_MS = 30 * 60_000;
/** The longest delay a timer holds. A longer one fires almost at once, or makes `AbortSignal.timeout` throw. */
const MAX_TIMER_MS = 2_147_483_647;

/** Files no executor may change, whatever the config says: Roboto's own state. SPEC.md section 7, rail 2. */
export const ALWAYS_PROTECTED = [".git/**", ".roboto/**", "roboto.toml"] as const;

export interface StepRecord {
  provider?: string;
  model?: string;
  role: string;
  stepId: string;
  result: StepResult;
}

export interface PipelineDeps {
  config: PipelineConfig;
  /** Without a planner, an empty backlog just means idle. */
  specs: { dispatcher: AgentSpec; executor: AgentSpec; observer: AgentSpec; planner?: AgentSpec };
  /** What the planner reads: README, files, recent commits. */
  repoContext?(): Pick<PlanContext, "readme" | "tree" | "commits">;
  /** What the person asked for, if the plan should serve a request. */
  request?(): string | undefined;
  /** Remembers the last plan, so an empty backlog is not planned again at the same commit. */
  plans?: {
    last(): { head: string; done: boolean; at?: string; auditGoal?: string; auditTasks?: number } | null;
    save(p: { head: string; done: boolean; at?: string; auditGoal?: string; auditTasks?: number }): void;
    /** Why the last planner answer was refused, if it was; fed to the next planner step. */
    lastError?(): string | null;
    /** Keep the reason a planner answer was refused; `null` clears it. */
    saveError?(msg: string | null): void;
    /** Keep the planner's refused answer (clipped to 4000 characters) so a `bad_plan` can be diagnosed; `null` clears it. */
    saveRefused?(text: string | null): void;
  };
  /** Recent stops and failed runs, newest first, which the audit looks into. */
  signals?(): string[];
  runner: AgentRunner;
  git: GitPort;
  checks: ChecksPort;
  backlog: BacklogPort;
  /** What was spent today (UTC), read fresh before every step. */
  spentToday(): number;
  /** What the other instances on this machine spent today. Best-effort; absent means 0. */
  othersSpentToday?(): number;
  /** Earlier runs, newest first, for stall detection. */
  recentRuns(): RunSummary[];
  /** A step finished: write its cost to the ledger. */
  record(r: StepRecord): void;
  emit(e: StepEvent): void;
  now(): Date;
  newId(): string;
  /** One-line progress for a human. */
  log?(line: string): void;
  signal?: AbortSignal;
}

export type RunOutcome =
  | { kind: "idle"; reason: string }
  | { kind: "merged"; task: string; sha: string; rounds: number; pushed: boolean; pushError?: string; costUsd: number }
  | { kind: "stopped"; code: StopCode; message: string; task?: string; costUsd: number };

/**
 * One run: pick a task, build it in a worktree, check it, have it reviewed, merge it.
 * SPEC.md section 5. Pure over its ports: no fs, no git, no clock of its own.
 */
export async function runOnce(deps: PipelineDeps): Promise<RunOutcome> {
  const { config: cfg, git, backlog } = deps;
  const log = deps.log ?? (() => {});
  let cost = 0;
  const stop = (code: StopCode, detail: string, task?: string): RunOutcome => ({
    kind: "stopped",
    code,
    message: detail ? `${STOPS[code].message} ${detail}` : STOPS[code].message,
    task,
    costUsd: usd(cost),
  });

  // 1. Is it safe to start?
  const rdy = await git.ready(cfg.baseBranch);
  if (!rdy.ok) return stop("dirty_tree", `${rdy.reason} Commit or stash your changes, and switch to ${cfg.baseBranch}, then run again.`);
  if (isStalled(deps.recentRuns(), cfg.stallRuns)) return stop("stall", `The last ${cfg.stallRuns} runs ended without a merge.`);
  const today = dayKey(deps.now());
  const budget = () => checkBudgets({ spentTodayUsd: deps.spentToday(), capUsd: cfg.dailyUsd, othersSpentTodayUsd: deps.othersSpentToday?.() ?? 0, globalCapUsd: cfg.globalDailyUsd });
  if (!budget().ok) return stop("budget_day", `Spent today (${today} UTC) reached the $${cfg.dailyUsd.toFixed(2)} cap, or the machine's $${(cfg.globalDailyUsd ?? 0).toFixed(2)} cap.`);

  let timedOut = false;
  /** One agent step, with its cost capped by what is left today and written to the ledger. */
  const stepAs = async (role: "dispatcher" | "executor" | "observer" | "planner", spec: AgentSpec, prompt: string, cwd: string, resume?: string) => {
    const left = budget();
    if (!left.ok) return { blocked: true as const };
    let stepId = "";
    const timeout = AbortSignal.timeout(Math.min(cfg.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS, MAX_TIMER_MS));
    const signal = deps.signal ? AbortSignal.any([deps.signal, timeout]) : timeout;
    const result = await executeStep(
      { role, spec, prompt, cwd, maxBudgetUsd: stepCap(spec.maxBudgetUsd, left.remainingUsd), resume, signal },
      { runner: deps.runner, now: deps.now, newId: deps.newId, emit: (e) => ((stepId = e.stepId), deps.emit(e)) },
    );
    cost += result.costUsd;
    // The timeout fired and the person did not abort: this step timed out.
    timedOut = timeout.aborted && !deps.signal?.aborted;
    deps.record({ role, stepId, result, provider: spec.provider, model: spec.model });
    return { blocked: false as const, result };
  };
  const step = (role: "dispatcher" | "executor" | "observer", prompt: string, cwd: string, resume?: string) => stepAs(role, deps.specs[role], prompt, cwd, resume);
  const failed = (result: StepResult, role: string, task?: string): RunOutcome | null => {
    // A failed step's errors are not an agent's answer, so any line of them may be the notice.
    const errorLines = result.outcome === "success" ? [] : result.errors.flatMap((e) => e.split("\n"));
    const limit = [result.text, ...errorLines].map(usageLimitText).find((l) => l !== null);
    if (limit) return stop("sdk_error", limit, task); // the sign-in's usage window is used up: not an answer, and not a failure of the task
    const code = timedOut && result.outcome !== "success" ? "timeout" : stopCodeFor(result.outcome);
    return code ? stop(code, `${role}: ${result.outcome}${result.errors.length ? `: ${result.errors.join("; ")}` : ""}`, task) : null;
  };

  let backlogText = backlog.read();
  let tasks = parseBacklog(backlogText);
  let candidates = ready(tasks);
  const repeated = duplicateKeys(tasks);
  if (repeated.length) log(`backlog.md repeats ${repeated.length > 1 ? "task keys" : "task key"} ${repeated.join(", ")}: only the first copy of each is used`);

  // 1b. Nothing is ready: plan, instead of waiting for a person. A task that is open but waits behind a [!] one is not ready either.
  // Once per run, and not again at an unchanged commit. With improving on, the planner also settles [!] tasks it can (TRIAGE in plan.ts).
  const improve = cfg.improve === true;
  /**
   * One planner step: audit or triage, then apply what it answered. "stop" is an outcome to return, "changed" says the backlog moved,
   * "nothing" says the planner found nothing to do. Never throws away the dispatcher's question when it changed nothing.
   */
  const planRound = async (triage?: string): Promise<{ stop: RunOutcome } | { changed: boolean; why: string }> => {
    const head = (await git.head?.()) ?? "";
    const last = deps.plans?.last();
    const goal = goalOf(backlogText) ?? "";
    // Existing projects may predate the counter. Count their IMP tasks on
    // migration so upgrading cannot restart an exhausted audit cycle.
    const auditTasks = last?.auditGoal === goal ? (last.auditTasks ?? 0)
      : last?.auditGoal !== undefined ? 0 : tasks.filter(t => /^IMP-\d+$/i.test(t.key)).length;
    const auditLimit = cfg.improveTotalTasks ?? 3;
    if (improve && auditTasks >= auditLimit && !triage) {
      return { changed: false, why: `autonomous audit limit reached (${auditTasks}/${auditLimit}); waiting for a new goal or owner tasks` };
    }
    if (!improve && goal && tasks.length && !tasks.some(t => t.status === "open") && !deps.request?.()) {
      return { changed: false, why: "backlog completed; waiting for owner tasks" };
    }
    const everyMs = cfg.improveEveryMs ?? 30 * 60_000;
    // Without improving, an empty backlog is planned once per commit. When improving, a round that found nothing waits a while instead.
    const quiet = improve
      ? Boolean(last?.done && last.at && deps.now().getTime() - Date.parse(last.at) < everyMs)
      : Boolean(last?.done && head && last.head === head);
    if (quiet) return { changed: false, why: improve ? "audited the project and found nothing worth changing; it looks again later" : "" };
    log(triage ? "nothing it can start: settling the tasks that wait for a person" : improve ? "no ready task: auditing the project for what to improve" : "no open task: planning");
    const max = improve ? Math.max(1, Math.min(cfg.maxPlanTasks ?? MAX_PLAN_TASKS, auditLimit - auditTasks)) : (cfg.maxPlanTasks ?? MAX_PLAN_TASKS);
    const previousError = deps.plans?.lastError?.() ?? undefined;
    const p = await stepAs("planner", deps.specs.planner!, planPrompt({ ...deps.repoContext!(), ...(previousError ? { previousError } : {}), request: deps.request?.(), checks: cfg.checks, backlog: backlogText, maxTasks: max, improve, ...(triage ? { triage } : {}), ...(improve ? { signals: deps.signals?.() ?? [] } : {}) }), cfg.cwd ?? ".");
    if (p.blocked) return { stop: stop("budget_day", "") };
    const pFail = failed(p.result, "planner");
    if (pFail) return { stop: pFail };
    const plan = parsePlan(p.result.text ?? "", tasks, max);
    if (!plan.ok) {
      deps.plans?.saveError?.(plan.error);
      deps.plans?.saveRefused?.(cutAtCodePoint(p.result.text ?? "", 4000));
      return { stop: stop("bad_plan", plan.error) };
    }
    deps.plans?.saveError?.(null);
    deps.plans?.saveRefused?.(null);
    const dropped = plan.drops.map((d) => d.key);
    if (plan.done && dropped.length === 0) {
      deps.plans?.save({ head, done: true, at: deps.now().toISOString(), auditGoal: goal, auditTasks });
      return { changed: false, why: improve ? `the audit found nothing worth changing: ${plan.why}` : `the planner found nothing left to do: ${plan.why}` };
    }
    if (improve && !plan.done && plan.tasks.length > Math.max(0, auditLimit - auditTasks)) {
      return { changed: false, why: "autonomous audit limit reached; waiting for owner tasks" };
    }
    const settled = applyDrops(backlogText, plan.drops);
    backlog.write(plan.done ? settled : renderPlan(settled, plan));
    const added = plan.done ? [] : plan.tasks.map((t) => t.key);
    await git.commitFiles([backlog.path], `chore(backlog): ${[added.length ? `${improve ? "audit adds" : "plan"} ${added.join(", ")}` : "", dropped.length ? `settle ${dropped.join(", ")}` : ""].filter(Boolean).join("; ")}`);
    deps.plans?.save({ head, done: false, at: deps.now().toISOString(), auditGoal: goal, auditTasks: auditTasks + (improve ? added.length : 0) });
    if (dropped.length) log(`settled without a person: ${plan.drops.map((d) => `${d.key} (${d.why})`).join("; ")}`);
    if (added.length && !plan.done) log(`${improve ? "audit found" : "planned"} ${added.length} task${added.length > 1 ? "s" : ""} toward: ${plan.goal}`);
    backlogText = backlog.read();
    tasks = parseBacklog(backlogText);
    candidates = ready(tasks);
    return { changed: true, why: "" };
  };
  const canPlan = Boolean(deps.specs.planner && deps.repoContext);
  if (candidates.length === 0 && canPlan) {
    const r = await planRound();
    if ("stop" in r) return r.stop;
    if (!r.changed && r.why) return { kind: "idle", reason: r.why };
  }
  if (candidates.length === 0) {
    const waiting = tasks.filter((t) => t.status === "human").length;
    const stuck = describeStuck(stuckDeps(tasks));
    const notes = [waiting ? `${waiting} wait for a human (marked [!])` : "", stuck].filter(Boolean);
    return { kind: "idle", reason: notes.length ? `no task is ready; ${notes.join("; ")}` : "no task is ready" };
  }


  // 2. Dispatch: which task?
  log("dispatching");
  // A reply with no usable TASK line gets one more try, with the error named. The retry goes through the same step(), so the budget still applies.
  const dispatchBase = dispatchPrompt(backlogText, candidates, cfg.checks);
  const dispatchErrors: string[] = [];
  let d!: Extract<Awaited<ReturnType<typeof step>>, { blocked: false }>;
  let dispatch!: NonNullable<ReturnType<typeof parseDispatch>>;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const prompt = dispatchErrors.length
      ? `${dispatchBase}\n\nYour previous answer was rejected: ${dispatchErrors[0]}\nAnswer again, with the TASK line first, naming one of the ready tasks (${candidates.map((t) => t.key).join(", ")}), or TASK: none, or TASK: human.`
      : dispatchBase;
    const r = await step("dispatcher", prompt, cfg.cwd ?? ".");
    if (r.blocked) return stop("budget_day", "");
    const dFail = failed(r.result, "dispatcher");
    if (dFail) return dFail;
    const parsed = parseDispatch(r.result.text ?? "");
    const error = !parsed
      ? "The dispatcher did not answer with a TASK line."
      : parsed.kind === "task" && !findTask(candidates, parsed.key)
        ? `The dispatcher chose ${parsed.key}, which is not one of the ready tasks (${candidates.map((t) => t.key).join(", ")}).`
        : null;
    if (!error) {
      d = r;
      dispatch = parsed!;
      break;
    }
    dispatchErrors.push(error);
    if (attempt === 2) return stop("sdk_error", `Attempt 1: ${dispatchErrors[0]} Attempt 2: ${dispatchErrors[1]}`);
    log(`the dispatcher's answer was not usable (${error}); asking once more`);
  }
  if (dispatch.kind === "none") {
    // Candidates are already dependency-ready. Let the executor attempt the
    // first one instead of idling the entire queue on a vague dispatcher answer.
    log(`dispatcher found nothing to do; trying ready task ${candidates[0]!.key}`);
    dispatch = { kind: "task", key: candidates[0]!.key };
  }
  if (dispatch.kind === "human") {
    // The dispatcher can start nothing and wants a person. Before waiting, let the planner settle what it can: rewrite what was
    // specified wrongly, split what is too big, and gather what only the owner can do. Only if that changes nothing does a person get asked.
    if (improve && canPlan) {
      const r = await planRound(dispatch.question);
      if ("stop" in r) return r.stop;
      if (r.changed) return { kind: "idle", reason: "settled the tasks that waited for a person; looking again" };
    }
    // A dispatcher question must not stall every independent ready task.
    // Scope the block to the named task, or the first ready task when unnamed.
    const mentioned = new Set(dispatch.question.toLowerCase().match(/[a-z0-9_.-]+/g) ?? []);
    const named = candidates.find(t => mentioned.has(t.key.toLowerCase()));
    return await needsHuman(named ?? candidates[0]!, `Dispatcher needs a decision: ${dispatch.question}`);
  }
  const task = findTask(candidates, dispatch.key);
  if (!task) return stop("sdk_error", `The dispatcher chose ${dispatch.key}, which is not one of the ready tasks.`);
  const plan = d.result.text ?? "";
  log(`task ${task.key}: ${task.title}`);

  // 3. Build it in its own worktree.
  const branch = `roboto/${task.key.toLowerCase()}-${slug(task.title || task.key)}-${deps.now().toISOString().slice(5, 16).replace(/\D/g, "")}`;
  let wt = "";
  let removed = false;
  let uncommitted = false;
  try {
    wt = await git.createWorktree(branch, cfg.baseBranch);
    if (cfg.setup.length) {
      log("setting up the worktree");
      const s = await deps.checks.run(wt, cfg.setup);
      if (deps.signal?.aborted) return stop("paused", "Stopped during setup.", task.key);
      if (!s.ok) return stop("sdk_error", `Setup failed: ${tail(s.output)}`, task.key);
    }

    let feedback: string | undefined;
    let sessionId: string | null = null;
    let lastChecksFailed = false;
    for (let round = 1; round <= cfg.maxReviewRounds; round++) {
      log(`round ${round}: executing`);
      const e = await step("executor", executePrompt(task, plan, cfg.checks, feedback), wt, round > 1 ? (sessionId ?? undefined) : undefined);
      if (e.blocked) return stop("budget_day", "", task.key);
      sessionId = e.result.sessionId ?? sessionId;
      const eFail = failed(e.result, "executor", task.key);
      if (eFail) return eFail;

      await git.commitAll(wt, `feat: ${task.title || task.key}`).catch((err: Error) => {
        uncommitted = true;
        throw new Error(`${err.message} (the worktree is kept at ${wt})`);
      });
      let changed = await git.changedFiles(wt, cfg.baseBranch);

      // The scope guard: some files are never the executor's to change.
      // Roboto's own bookkeeping (the backlog, .roboto, roboto.toml) is put back and the task carries on: the executor only
      // meant to mark its task done, which Roboto does itself. Throwing away good work for that would stall the whole loop.
      const own = changed.filter((f) => matchesAny(f, [...ALWAYS_PROTECTED, backlog.path]));
      if (own.length && git.restore) {
        log(`round ${round}: the executor changed ${own.join(", ")}, which only Roboto changes: putting it back`);
        await git.restore(wt, cfg.baseBranch, own, `chore: leave ${own.join(", ")} to Roboto`);
        changed = await git.changedFiles(wt, cfg.baseBranch);
        feedback = `Do not edit ${own.join(", ")}: Roboto changes it itself (it marks the task done). I put it back.`;
      }
      const touched = changed.filter((f) => matchesAny(f, [...ALWAYS_PROTECTED, backlog.path, ...cfg.protectedGlobs]));
      // A task that needs a protected file is handed to a person and the loop goes on to the next task.
      if (touched.length) return await needsHuman(task, `it needs to change protected files (${touched.join(", ")}), which Roboto may not edit. Widen the guard or reword the task`, branch, "guard");
      if (changed.length === 0) {
        feedback = "Nothing changed: the branch has no commits. Make the change and commit it.";
        continue;
      }

      log(`round ${round}: running checks`);
      const checks = cfg.checks.length ? await deps.checks.run(wt, cfg.checks) : null;
      if (deps.signal?.aborted) return stop("paused", "Stopped during the checks.", task.key);
      lastChecksFailed = !!checks && !checks.ok;

      log(`round ${round}: reviewing`);
      const diff = await git.diff(wt, cfg.baseBranch);
      const o = await step("observer", reviewPrompt(task, plan, e.result.text ?? "", diff, checks, cfg.baseBranch), wt);
      if (o.blocked) return stop("budget_day", "", task.key);
      const oFail = failed(o.result, "observer", task.key);
      if (oFail) return oFail;
      const verdict = parseVerdict(o.result.text ?? "");
      if (!verdict) return stop("sdk_error", "The observer gave no VERDICT line.", task.key);

      if (verdict.verdict === "block") return await needsHuman(task, `the reviewer blocked it: ${verdict.reasons || verdict.feedback}`, branch);
      if (verdict.verdict === "changes" || (checks && !checks.ok)) {
        feedback = [verdict.feedback || verdict.reasons, checks && !checks.ok ? `The checks failed:\n${tail(checks.output)}` : ""].filter(Boolean).join("\n\n");
        continue;
      }

      // 4. Approved, and the checks pass: merge.
      const merged = await git.merge(branch, `Merge ${task.key}: ${task.title}`);
      if (!merged.ok) return stop("merge_conflict", tail(merged.error), task.key);
      // A piece of a larger task leaves the task open, with a note of what is left, so the rest is not forgotten.
      const left = dispatch.left;
      backlog.write(left ? setStatus(backlog.read(), task.key, "open", `first piece merged. Still to do: ${left}`) : setStatus(backlog.read(), task.key, "done"));
      await git.commitFiles([backlog.path], left ? `chore(backlog): ${task.key} first piece merged` : `chore(backlog): ${task.key} done`);
      removed = true;
      await git.removeWorktree(wt, branch, true).catch(() => {}); // merged: the branch is no longer needed
      let pushed = false;
      let pushError: string | undefined;
      if (cfg.pushAfterMerge) {
        const p = await git.push(cfg.baseBranch);
        pushed = p.ok;
        if (!p.ok) pushError = tail(p.error);
      }
      return { kind: "merged", task: task.key, sha: merged.sha, rounds: round, pushed, pushError, costUsd: usd(cost) };
    }

    const why = lastChecksFailed ? "the checks still fail" : "it was not approved";
    return await needsHuman(task, `${why} after ${cfg.maxReviewRounds} rounds. Last feedback: ${feedback ?? "none"}`, branch);
  } catch (e) {
    return stop("crash", (e as Error).message, task.key);
  } finally {
    // The worktree folder is removed unless its work could not be committed; a branch that was not merged stays for a human to look at.
    if (wt && !removed && !uncommitted) await git.removeWorktree(wt, branch, false).catch(() => {});
  }

  /** Mark the task [!] with the reason, so the dispatcher stops choosing it, and stop. */
  async function needsHuman(t: Task, why: string, keptBranch?: string, code: StopCode = "human"): Promise<RunOutcome> {
    backlog.write(setStatus(backlog.read(), t.key, "human", why + (keptBranch ? ` (branch ${keptBranch})` : "")));
    await git.commitFiles([backlog.path], `chore(backlog): ${t.key} needs a human`);
    return stop(code, why, t.key);
  }
}

const tail = (s: string, n = 1500) => (s.length > n ? "…" + s.slice(-n) : s).trim();
const usd = (n: number) => Math.round(n * 1e6) / 1e6;
