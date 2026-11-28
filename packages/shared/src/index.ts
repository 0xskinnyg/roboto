import { parse as parseToml } from "smol-toml";
import { z } from "zod";
import { PROVIDERS, SANDBOXES } from "./agent.js";

export const TASK_STATUSES = ["open", "in_progress", "review", "blocked", "human", "done"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const STEP_ROLES = ["dispatcher", "executor", "observer", "planner"] as const;
export type StepRole = (typeof STEP_ROLES)[number];

export const STOP_CODES = [
  "budget_step",
  "budget_day",
  "max_turns",
  "guard",
  "stall",
  "review_block",
  "sdk_error",
  "crash",
  "paused",
  "dirty_tree",
  "human",
  "merge_conflict",
  "bad_plan",
  "timeout",
] as const;
export type StopCode = (typeof STOP_CODES)[number];

/** roboto.toml, at the root of a target repository. See SPEC.md section 11. */
export const ConfigSchema = z
  .object({
    base_branch: z.string().min(1).default("main"),
    /** The task list, relative to the repository root. */
    backlog: z.string().min(1).default("backlog.md"),
    push_after_merge: z.boolean().default(true),
    step_delay_seconds: z.number().int().min(0).default(3600),
    tick_seconds: z.number().int().min(10).default(600),
    max_review_rounds: z.number().int().min(1).max(10).default(3),
    stall_runs: z.number().int().min(1).default(4),
    /** A step that runs longer than this is aborted, and the run stops with `timeout`. */
    step_timeout_minutes: z.number().positive().default(30),
    budget: z
      .object({
        daily_usd: z.number().positive().default(5),
        global_daily_usd: z.number().positive().default(8),
      })
      .default({}),
    checks: z
      .object({
        /** Run once in a fresh worktree before the executor starts, such as installing dependencies. */
        setup: z.array(z.string().min(1)).default([]),
        /** Run after each executor round; all must pass before a change can merge. */
        commands: z.array(z.string().min(1)).default([]),
      })
      .default({}),
    /** Change who runs a role, and with which model, without editing its agent file. */
    roles: z
      .record(
        z.enum(STEP_ROLES),
        z
          .object({
            provider: z.enum(PROVIDERS).optional(),
            model: z.string().min(1).optional(),
            effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
            maxTurns: z.number().int().min(1).optional(),
            maxBudgetUsd: z.number().positive().optional(),
            sandbox: z.enum(SANDBOXES).optional(),
          })
          .strict(),
      )
      .default({}),
    /**
     * Prices for models whose provider reports tokens but not dollars (Codex). Per million tokens.
     * Without an entry for a model, each step of it is charged `unpriced_step_usd` as an estimate.
     */
    pricing: z
      .record(
        z.string(),
        z
          .object({
            input_per_mtok: z.number().nonnegative(),
            output_per_mtok: z.number().nonnegative(),
            cached_input_per_mtok: z.number().nonnegative().optional(),
          })
          .strict(),
      )
      .default({}),
    unpriced_step_usd: z.number().nonnegative().default(1),
    /** Where Roboto talks to a person, and who may talk back. Secrets are named here, never written here. */
    notify: z
      .object({
        events: z.array(z.enum(["merged", "stopped", "human", "budget"])).default(["merged", "stopped", "human", "budget"]),
        discord: z
          .object({
            /** Name of the environment variable that holds the webhook URL (outbound only). */
            webhook_env: z.string().min(1).optional(),
            /** Name of the environment variable that holds a bot token (inbound commands, and replies). */
            bot_token_env: z.string().min(1).optional(),
            channel_id: z.string().min(1).optional(),
            /** Only these Discord user ids may command Roboto. Empty means inbound is off. */
            allowed_user_ids: z.array(z.string().min(1)).default([]),
            poll_seconds: z.number().int().min(5).default(15),
          })
          .strict()
          .optional(),
        /** A command that receives every message on stdin, with ROBOTO_EVENT, ROBOTO_TITLE and ROBOTO_PROJECT set. */
        exec: z.object({ command: z.string().min(1) }).strict().optional(),
      })
      .strict()
      .default({}),
    guard: z
      .object({
        /** Files the executor must not change, as globs. A change that touches one never merges. */
        protected: z.array(z.string().min(1)).default([]),
      })
      .default({}),
  })
  .strict();

export type RobotoConfig = z.infer<typeof ConfigSchema>;

export class ConfigError extends Error {
  override name = "ConfigError";
}

/** Parse the text of a roboto.toml. Throws ConfigError with a readable message. */
export function parseConfig(text: string): RobotoConfig {
  let raw: unknown;
  try {
    raw = parseToml(text);
  } catch (e) {
    throw new ConfigError(`roboto.toml is not valid TOML: ${(e as Error).message}`);
  }
  const res = ConfigSchema.safeParse(raw);
  if (!res.success) {
    const lines = res.error.issues.map((i) => `  ${i.path.join(".") || "(root)"}: ${i.message}`);
    throw new ConfigError(`roboto.toml is invalid:\n${lines.join("\n")}`);
  }
  return res.data;
}

export const DEFAULT_CONFIG_TOML = `# Roboto config for this repository. See SPEC.md section 11.
base_branch = "main"
backlog = "backlog.md"
push_after_merge = true    # Roboto pushes every merged task to the remote
step_delay_seconds = 3600  # one step an hour, around the clock; lower it to go faster
tick_seconds = 600
max_review_rounds = 3
stall_runs = 4
step_timeout_minutes = 30  # a step that runs longer is aborted

[budget]
daily_usd = 5.0            # this project, per UTC day
global_daily_usd = 8.0     # all projects

[checks]
setup = []                 # once per fresh worktree, e.g. ["pnpm install --frozen-lockfile"]
commands = []              # after every executor round, e.g. ["pnpm typecheck", "pnpm test"]

[guard]
protected = []             # globs the executor must not change, e.g. ["docs/**"]
`;

export * from "./agent.js";
