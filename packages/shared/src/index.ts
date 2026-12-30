import { parse as parseToml } from "smol-toml";
import { z } from "zod";
import { PROVIDERS, SANDBOXES } from "./agent.js";

export const TASK_STATUSES = ["open", "in_progress", "review", "blocked", "human", "done"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const STEP_ROLES = ["dispatcher", "executor", "observer", "planner", "dreamer"] as const;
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

/** One `[[mcp.server]]`: an external MCP server some roles may use. Secrets are named by `headers_env`, never written. */
export const McpServerSchema = z
  .object({
    name: z.string().regex(/^[A-Za-z0-9_-]+$/, "letters, digits, dashes and underscores"),
    type: z.enum(["http", "stdio"]),
    url: z.string().url().optional(),
    command: z.string().min(1).optional(),
    args: z.array(z.string()).default([]),
    /** header name -> name of the environment variable that holds its value. */
    headers_env: z.record(z.string(), z.string().min(1)).default({}),
    roles: z.array(z.enum(STEP_ROLES)).default([]),
    /** Tool names the roles may call without asking. Empty: none are pre-approved (read-only use needs a per-tool decision). */
    tools: z.array(z.string().min(1)).default([]),
  })
  .strict()
  .superRefine((s, ctx) => {
    const bad = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    if (s.type === "http") {
      if (!s.url) bad("url", "an http server needs a url");
      if (s.command !== undefined) bad("command", "an http server takes a url, not a command");
      if (s.args.length) bad("args", "an http server takes no args");
    } else {
      if (!s.command) bad("command", "a stdio server needs a command");
      if (s.url !== undefined) bad("url", "a stdio server takes a command, not a url");
      if (Object.keys(s.headers_env).length) bad("headers_env", "a stdio server takes no headers");
    }
  });
export type McpServerConfig = z.infer<typeof McpServerSchema>;

/** roboto.toml, at the root of a target repository. See SPEC.md section 11. */
export const ConfigSchema = z
  .object({
    base_branch: z.string().min(1).default("main"),
    /** The task list, relative to the repository root. */
    backlog: z.string().min(1).default("backlog.md"),
    push_after_merge: z.boolean().default(true),
    /** Rest between tasks. 0 means non-stop: the daily budget is the brake. */
    step_delay_seconds: z.number().int().min(0).default(0),
    tick_seconds: z.number().int().min(0).default(600), // 0: look again right away (never faster than every 5 s)
    max_review_rounds: z.number().int().min(1).max(10).default(3),
    stall_runs: z.number().int().min(1).default(4),
    /** With nothing open, audit the project for bugs and gaps and add tasks for them, instead of going quiet. */
    improve: z.boolean().default(false),
    /** The shortest wait between two audits that found nothing. */
    improve_pause_minutes: z.number().min(0).default(30),
    /** The most tasks one audit may add. */
    improve_tasks: z.number().int().min(1).max(8).default(3),
    /** Maximum autonomous audit tasks per backlog goal. Zero disables audits. */
    improve_total_tasks: z.number().int().min(0).max(100).default(3),
    /** A step that runs longer than this is aborted, and the run stops with `timeout`. */
    step_timeout_minutes: z.number().positive().default(30),
    /** How long an agent waits for the owner to answer `ask_owner` before it carries on. */
    ask_timeout_minutes: z.number().positive().default(60),
    budget: z
      .object({
        daily_usd: z.number().positive().default(5),
        global_daily_usd: z.number().positive().default(8),
        /** false: no spending limit at all (the caps above are ignored). The numbers are only what the ledger adds up. */
        enforce: z.boolean().default(true),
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
    /** The dream worker: turns what happened into a short memory file the next tasks read. */
    dream: z
      .object({
        enabled: z.boolean().default(true),
        /** Dream after this many merged tasks. 0 turns the count off. */
        every_merges: z.number().int().min(0).default(5),
        /** Or after this many idle minutes when something happened since the last dream. 0 turns it off. */
        idle_minutes: z.number().int().min(0).default(60),
        memory_max_bytes: z.number().int().min(500).default(6000),
      })
      .strict()
      .default({}),
    /** Roboto working on its own repository: build, test, switch and restart after a merge. */
    self: z
      .object({
        auto_promote: z.boolean().default(true),
      })
      .strict()
      .default({}),
    /** `roboto mcp serve`: lets an MCP client (stdio) talk to Roboto like the Discord commands. Off unless enabled. */
    mcp_serve: z.object({ enabled: z.boolean().default(false) }).strict().default({}),
    mcp: z
      .object({ server: z.array(McpServerSchema).default([]) })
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

const asTable = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Machine-specific settings that never go to git: only `notify` (channels, owners) may be set there. */
export const LOCAL_KEYS = ["notify", "budget", "step_delay_seconds", "tick_seconds"] as const;

/**
 * Parse the text of a roboto.toml, and optionally the text of `.roboto/local.toml` on top of it.
 * The local file may only set `notify`; it adds to the repository's settings and never loosens a guard or a budget.
 * Throws ConfigError with a readable message.
 */
export function parseConfig(text: string, localText?: string): RobotoConfig {
  let raw: Record<string, unknown>;
  try {
    raw = asTable(parseToml(text));
  } catch (e) {
    throw new ConfigError(`roboto.toml is not valid TOML: ${(e as Error).message}`);
  }
  if (localText !== undefined && localText.trim() !== "") {
    let local: Record<string, unknown>;
    try {
      local = asTable(parseToml(localText));
    } catch (e) {
      throw new ConfigError(`.roboto/local.toml is not valid TOML: ${(e as Error).message}`);
    }
    const extra = Object.keys(local).filter((k) => !(LOCAL_KEYS as readonly string[]).includes(k));
    if (extra.length) throw new ConfigError(`.roboto/local.toml may only set ${LOCAL_KEYS.join(", ")}, not: ${extra.join(", ")}`);
    const base = asTable(raw.notify);
    const over = asTable(local.notify);
    raw = { ...raw, ...(local.step_delay_seconds !== undefined ? { step_delay_seconds: local.step_delay_seconds } : {}), ...(local.tick_seconds !== undefined ? { tick_seconds: local.tick_seconds } : {}), budget: { ...asTable(raw.budget), ...asTable(local.budget) }, notify: { ...base, ...over, ...("discord" in over || "discord" in base ? { discord: { ...asTable(base.discord), ...asTable(over.discord) } } : {}) } };
  }
  const res = ConfigSchema.safeParse(raw);
  if (!res.success) {
    const lines = res.error.issues.map((i) => `  ${i.path.join(".") || "(root)"}: ${i.message}`);
    throw new ConfigError(`roboto.toml is invalid:\n${lines.join("\n")}`);
  }
  const cfg = res.data;
  return cfg.budget.enforce ? cfg : { ...cfg, budget: { ...cfg.budget, daily_usd: Infinity, global_daily_usd: Infinity } };
}

/** A spending cap as people read it: "$10.00", or "no limit" when the budget is off. */
export const capLabel = (n: number): string => (Number.isFinite(n) ? `$${n.toFixed(2)}` : "no limit");

export const DEFAULT_CONFIG_TOML = `# Roboto config for this repository. See SPEC.md section 11.
base_branch = "main"
backlog = "backlog.md"
push_after_merge = true    # Roboto pushes every merged task to the remote
step_delay_seconds = 0     # no rest between tasks: non-stop. Raise it to go slower; the daily budget is the brake
tick_seconds = 600
max_review_rounds = 3
stall_runs = 4
improve = false           # opt in to bounded audits when the backlog is complete
improve_pause_minutes = 30 # wait this long between audits that found nothing
improve_tasks = 3          # the most tasks one audit adds
improve_total_tasks = 3    # total audit tasks per goal; 0 disables audits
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
export * from "./decision.js";
