import { parse as parseToml } from "smol-toml";
import { z } from "zod";

export const TASK_STATUSES = ["open", "in_progress", "review", "blocked", "human", "done"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const STEP_ROLES = ["dispatcher", "executor", "observer"] as const;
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
] as const;
export type StopCode = (typeof STOP_CODES)[number];

/** roboto.toml, at the root of a target repository. See SPEC.md section 11. */
export const ConfigSchema = z
  .object({
    base_branch: z.string().min(1).default("main"),
    push_after_merge: z.boolean().default(true),
    step_delay_seconds: z.number().int().min(0).default(3600),
    tick_seconds: z.number().int().min(10).default(600),
    max_review_rounds: z.number().int().min(1).max(10).default(3),
    stall_runs: z.number().int().min(1).default(4),
    budget: z
      .object({
        daily_usd: z.number().positive().default(5),
        global_daily_usd: z.number().positive().default(8),
      })
      .default({}),
    checks: z.object({ commands: z.array(z.string().min(1)).default([]) }).default({}),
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
push_after_merge = true    # Roboto pushes every merged task to the remote
step_delay_seconds = 3600  # one step an hour, around the clock; lower it to go faster
tick_seconds = 600
max_review_rounds = 3
stall_runs = 4

[budget]
daily_usd = 5.0            # this project, per UTC day
global_daily_usd = 8.0     # all projects

[checks]                   # run by the executor and the observer
commands = []              # e.g. ["pnpm typecheck", "pnpm test"]
`;

export * from "./agent.js";
