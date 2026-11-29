import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { checkBudget, dayKey, parseBacklog, secondsUntilReset } from "@roboto/core";
import { jiraLine } from "./jira.js";
import { loadConfig, type Out } from "./commands.js";
import { capLabel, type RobotoConfig } from "@roboto/shared";
import { instanceView, realPidAlive, type PidAlive } from "./instance.js";
import { FileStore } from "./store.js";

export interface Paint {
  green(s: string): string;
  red(s: string): string;
  dim(s: string): string;
  bold(s: string): string;
}
const plain: Paint = { green: (s) => s, red: (s) => s, dim: (s) => s, bold: (s) => s };

const rolesLine = (cfg: RobotoConfig) =>
  ["dispatcher", "executor", "observer", "planner"]
    .map((r) => {
      const o = cfg.roles[r as "planner"];
      return `${r} ${o?.provider ?? "claude"}${o?.model ? `/${o.model}` : ""}`;
    })
    .join(", ") + (Object.keys(cfg.roles).length ? "" : " (agent files' defaults)");

/** roboto status: is Roboto running, and what it knows about the repository. */
export function status(target: string, now: Date, out: Out, view: { paint?: Paint; alive?: PidAlive } = {}): void {
  const c = view.paint ?? plain;
  const dir = resolve(target);
  const cfg = loadConfig(dir);
  const store = new FileStore(dir);

  const inst = instanceView(dir, now, view.alive ?? realPidAlive);
  if (inst.paused) out.line(`state        ${c.red("● PAUSED")}  ${inst.running ? `(pid ${inst.pid} is waiting; \`roboto resume\` continues)` : "no run starts until `roboto resume`"}`);
  else if (inst.running) out.line(`state        ${c.green("● RUNNING")}  pid ${inst.pid}, since ${inst.since}`);
  else out.line(`state        ${c.red("○ not running")}  start it with \`roboto run\``);

  const spent = store.spentOn(dayKey(now));
  const verdict = checkBudget({ spentTodayUsd: spent, capUsd: cfg.budget.daily_usd });
  out.line(`project      ${dir}`);
  out.line(`base branch  ${cfg.base_branch}${cfg.push_after_merge ? " (pushes after merge)" : " (no push)"}`);
  out.line(`pacing       ${cfg.step_delay_seconds === 0 ? "non-stop (no rest between tasks)" : `a step every ${cfg.step_delay_seconds}s`}, review rounds up to ${cfg.max_review_rounds}`);
  out.line(`checks       ${cfg.checks.commands.length ? cfg.checks.commands.join("  &&  ") : "none set"}`);
  out.line(`roles        ${rolesLine(cfg)}`);
  out.line(`jira         ${jiraLine(dir)}`);

  const file = join(dir, cfg.backlog);
  if (existsSync(file)) {
    const tasks = parseBacklog(readFileSync(file, "utf8"));
    const n = (s: string) => tasks.filter((t) => t.status === s).length;
    out.line(`backlog      ${n("open")} open, ${n("done")} done, ${n("human")} need you`);
  } else out.line("backlog      none yet: Roboto plans one from the repository when it runs");

  out.line(
    `budget       $${spent.toFixed(2)} of ${capLabel(cfg.budget.daily_usd)} on ${dayKey(now)} UTC` +
      (!verdict.ok ? " (spent)" : Number.isFinite(verdict.remainingUsd) ? ` ($${verdict.remainingUsd.toFixed(2)} left, resets in ${Math.round(secondsUntilReset(now) / 3600)}h)` : ""),
  );
  const steps = store.ledger();
  const last = steps.at(-1);
  out.line(last ? `last step    ${last.role}, ${last.outcome}, $${last.costUsd.toFixed(4)}, ${last.at} (${steps.length} steps in all)` : "steps        none yet. Try: roboto step --agent dispatcher --prompt \"...\" (add --fake to try it free)");
}
