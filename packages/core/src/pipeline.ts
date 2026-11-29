import type { AgentSpec, StopCode } from "@roboto/shared";
import { usageLimitText } from "./limit.js";
import { findTask, parseBacklog, ready, setStatus, type Task } from "./backlog.js";
import { MAX_PLAN_TASKS, parsePlan, planPrompt, renderPlan, type PlanContext } from "./plan.js";
import { checkBudgets, dayKey } from "./budget.js";
import { matchesAny } from "./glob.js";
import { dispatchPrompt, executePrompt, parseDispatch, parseVerdict, reviewPrompt, slug } from "./prompts.js";
import { STOPS } from "./stop.js";
import { stopCodeFor, executeStep, type AgentRunner, type StepEvent, type StepResult } from "./step.js";
import { isStalled, type RunSummary } from "./stall.js";
import { stepCap } from "./budget.js";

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
  /** The longest one step may run, in milliseconds. Default 30 minutes. */
  stepTimeoutMs?: number;
}

const DEFAULT_STEP_TIMEOUT_MS = 30 * 60_000;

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
  plans?: { last(): { head: string; done: boolean } | null; save(p: { head: string; done: boolean }): void };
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
  if (!rdy.ok) return stop("dirty_tree", rdy.reason);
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
    const timeout = AbortSignal.timeout(cfg.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS);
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
    const limit = usageLimitText(result.text);
    if (limit) return stop("sdk_error", limit, task); // the sign-in's usage window is used up: not an answer, and not a failure of the task
    const code = timedOut && result.outcome !== "success" ? "timeout" : stopCodeFor(result.outcome);
    return code ? stop(code, `${role}: ${result.outcome}${result.errors.length ? `: ${result.errors.join("; ")}` : ""}`, task) : null;
  };

  let backlogText = backlog.read();
  let tasks = parseBacklog(backlogText);
  let candidates = ready(tasks);

  // 1b. Nothing open: plan, instead of waiting for a person. Once per run, and not again at an unchanged commit.
  if (candidates.length === 0 && !tasks.some((t) => t.status === "open") && deps.specs.planner && deps.repoContext) {
    const head = (await git.head?.()) ?? "";
    const last = deps.plans?.last();
    if (!(last?.done && head && last.head === head)) {
      log("no open task: planning");
      const planner = deps.specs.planner;
      const max = cfg.maxPlanTasks ?? MAX_PLAN_TASKS;
      const p = await stepAs("planner", planner, planPrompt({ ...deps.repoContext(), request: deps.request?.(), checks: cfg.checks, backlog: backlogText, maxTasks: max }), cfg.cwd ?? ".");
      if (p.blocked) return stop("budget_day", "");
      const pFail = failed(p.result, "planner");
      if (pFail) return pFail;
      const plan = parsePlan(p.result.text ?? "", tasks, max);
      if (!plan.ok) return stop("bad_plan", plan.error);
      if (plan.done) {
        deps.plans?.save({ head, done: true });
        return { kind: "idle", reason: `the planner found nothing left to do: ${plan.why}` };
      }
      backlog.write(renderPlan(backlogText, plan));
      await git.commitFiles([backlog.path], `chore(backlog): plan ${plan.tasks.map((t) => t.key).join(", ")}`);
      deps.plans?.save({ head, done: false });
      log(`planned ${plan.tasks.length} task${plan.tasks.length > 1 ? "s" : ""} toward: ${plan.goal}`);
      backlogText = backlog.read();
      tasks = parseBacklog(backlogText);
      candidates = ready(tasks);
    }
  }
  if (candidates.length === 0) {
    const waiting = tasks.filter((t) => t.status === "human").length;
    return { kind: "idle", reason: waiting ? `no task is ready; ${waiting} wait for a human (marked [!])` : "no task is ready" };
  }


  // 2. Dispatch: which task?
  log("dispatching");
  const d = await step("dispatcher", dispatchPrompt(backlogText, candidates, cfg.checks), cfg.cwd ?? ".");
  if (d.blocked) return stop("budget_day", "");
  const dFail = failed(d.result, "dispatcher");
  if (dFail) return dFail;
  const dispatch = parseDispatch(d.result.text ?? "");
  if (!dispatch) return stop("sdk_error", "The dispatcher did not answer with a TASK line.");
  if (dispatch.kind === "none") return { kind: "idle", reason: `the dispatcher found nothing to do: ${dispatch.why}`.trim() };
  if (dispatch.kind === "human") return stop("human", dispatch.question);
  const task = findTask(candidates, dispatch.key);
  if (!task) return stop("sdk_error", `The dispatcher chose ${dispatch.key}, which is not one of the ready tasks (${candidates.map((t) => t.key).join(", ")}).`);
  const plan = d.result.text ?? "";
  log(`task ${task.key}: ${task.title}`);

  // 3. Build it in its own worktree.
  const branch = `roboto/${task.key.toLowerCase()}-${slug(task.title)}-${deps.now().toISOString().slice(5, 16).replace(/\D/g, "")}`;
  let wt = "";
  let removed = false;
  try {
    wt = await git.createWorktree(branch, cfg.baseBranch);
    if (cfg.setup.length) {
      log("setting up the worktree");
      const s = await deps.checks.run(wt, cfg.setup);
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

      await git.commitAll(wt, `feat: ${task.title}`);
      const changed = await git.changedFiles(wt, cfg.baseBranch);

      // The scope guard: some files are never the executor's to change.
      const touched = changed.filter((f) => matchesAny(f, [...ALWAYS_PROTECTED, backlog.path, ...cfg.protectedGlobs]));
      if (touched.length) return stop("guard", `The change touches protected files: ${touched.join(", ")}. It was not merged; the branch ${branch} is kept for a look.`, task.key);
      if (changed.length === 0) {
        feedback = "Nothing changed: the branch has no commits. Make the change and commit it.";
        continue;
      }

      log(`round ${round}: running checks`);
      const checks = cfg.checks.length ? await deps.checks.run(wt, cfg.checks) : null;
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
    // The worktree folder is always removed; a branch that was not merged stays for a human to look at.
    if (wt && !removed) await git.removeWorktree(wt, branch, false).catch(() => {});
  }

  /** Mark the task [!] with the reason, so the dispatcher stops choosing it, and stop. */
  async function needsHuman(t: Task, why: string, keptBranch: string): Promise<RunOutcome> {
    backlog.write(setStatus(backlog.read(), t.key, "human", `${why} (branch ${keptBranch})`));
    await git.commitFiles([backlog.path], `chore(backlog): ${t.key} needs a human`);
    return stop("human", why, t.key);
  }
}

const tail = (s: string, n = 1500) => (s.length > n ? "…" + s.slice(-n) : s).trim();
const usd = (n: number) => Math.round(n * 1e6) / 1e6;
