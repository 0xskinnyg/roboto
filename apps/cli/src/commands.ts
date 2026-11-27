import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { checkBudget, dayKey, secondsUntilReset } from "@roboto/core";
import { ConfigError, DEFAULT_CONFIG_TOML, parseConfig, type RobotoConfig } from "@roboto/shared";
import { FileStore } from "./store.js";
import { SPIDER_TINY } from "./spiders.js";

export const CONFIG_FILE = "roboto.toml";
export const STATE_DIR = ".roboto";

export interface Out {
  line(s?: string): void;
}

export class UserError extends Error {
  override name = "UserError";
}

export function loadConfig(dir: string): RobotoConfig {
  const file = join(dir, CONFIG_FILE);
  if (!existsSync(file)) throw new UserError(`no ${CONFIG_FILE} in ${dir}. Run: roboto init ${dir}`);
  try {
    return parseConfig(readFileSync(file, "utf8"));
  } catch (e) {
    if (e instanceof ConfigError) throw new UserError(e.message);
    throw e;
  }
}

/** Keeps `.roboto/` out of `git status` without touching the project's own .gitignore. False when .git is not a plain folder. */
export function excludeFromGit(dir: string): boolean {
  const git = join(dir, ".git");
  if (!existsSync(git) || !statSync(git).isDirectory()) return false;
  const file = join(git, "info", "exclude");
  const line = `${STATE_DIR}/`;
  const have = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (have.split(/\r?\n/).includes(line)) return true;
  mkdirSync(join(git, "info"), { recursive: true });
  appendFileSync(file, `${have === "" || have.endsWith("\n") ? "" : "\n"}${line}\n`);
  return true;
}

/** roboto init: write roboto.toml and the state folder into a git repository. */
export function init(target: string, out: Out): void {
  const dir = resolve(target);
  if (!existsSync(dir)) throw new UserError(`${dir} does not exist`);
  if (!existsSync(join(dir, ".git"))) throw new UserError(`${dir} is not a git repository (no .git). Run git init first.`);
  const file = join(dir, CONFIG_FILE);
  if (existsSync(file)) {
    out.line(`${SPIDER_TINY[0]}  ${CONFIG_FILE} already exists in ${dir}; left as it is.`);
  } else {
    writeFileSync(file, DEFAULT_CONFIG_TOML);
    out.line(`${SPIDER_TINY[0]}  wrote ${CONFIG_FILE} in ${dir}`);
  }
  mkdirSync(join(dir, STATE_DIR), { recursive: true });
  const hidden = excludeFromGit(dir);
  out.line(`   state folder: ${join(dir, STATE_DIR)}${hidden ? " (hidden from git through .git/info/exclude, so your tree stays clean)" : " (add it to .gitignore: it holds events and costs)"}`);
  out.line("   next: edit the [checks] commands, then `roboto status`.");
}

/** roboto status: what Roboto knows about a repository. No runs exist yet (M1), so spend is zero. */
export function status(target: string, now: Date, out: Out): void {
  const dir = resolve(target);
  const cfg = loadConfig(dir);
  const store = new FileStore(dir);
  const spent = store.spentOn(dayKey(now));
  const verdict = checkBudget({ spentTodayUsd: spent, capUsd: cfg.budget.daily_usd });
  out.line(`project      ${dir}`);
  out.line(`base branch  ${cfg.base_branch}${cfg.push_after_merge ? " (pushes after merge)" : " (no push)"}`);
  out.line(`pacing       a step every ${cfg.step_delay_seconds}s, review rounds up to ${cfg.max_review_rounds}`);
  out.line(`checks       ${cfg.checks.commands.length ? cfg.checks.commands.join("  &&  ") : "none set"}`);
  out.line(
    `budget       $${spent.toFixed(2)} of $${cfg.budget.daily_usd.toFixed(2)} on ${dayKey(now)} UTC` +
      (verdict.ok ? ` ($${verdict.remainingUsd.toFixed(2)} left, resets in ${Math.round(secondsUntilReset(now) / 3600)}h)` : " (spent)"),
  );
  const roles = ["dispatcher", "executor", "observer"].map((r) => {
    const o = cfg.roles[r as "dispatcher"];
    return `${r} ${o?.provider ?? "claude"}${o?.model ? `/${o.model}` : ""}`;
  });
  out.line(`roles        ${roles.join(", ")}${Object.keys(cfg.roles).length ? "" : " (agent files' defaults)"}`);
  const steps = store.ledger();
  const last = steps.at(-1);
  out.line(last ? `last step    ${last.role}, ${last.outcome}, $${last.costUsd.toFixed(4)}, ${last.at} (${steps.length} steps in all)` : "steps        none yet. Try: roboto step --agent dispatcher --prompt \"...\" (add --fake to try it free)");
  out.line("pipeline     dispatch, execute, review and merge arrive in milestone M2 (SPEC.md section 14).");
}
