import { existsSync, readFileSync } from "node:fs";
import { writeFileAtomic } from "./store.js";
import { join, resolve } from "node:path";
import { ConfigError, PROVIDERS, parseConfig, type Provider, type RobotoConfig } from "@roboto/shared";
import { CONFIG_FILE, loadConfig, UserError, type Out } from "./commands.js";
import { bundledAgentsDir, loadAgent } from "./step.js";

export const ROLES = ["dispatcher", "executor", "observer", "planner"] as const;
type Role = (typeof ROLES)[number];
const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

/** Which provider a model name belongs to, when it is obvious from the name. */
export function inferProvider(model: string): Provider | null {
  if (/^(sonnet|opus|haiku|claude)/i.test(model)) return "claude";
  if (/^(gpt|o\d|codex|chatgpt)/i.test(model)) return "codex";
  return null;
}

export interface SetOptions {
  provider?: string;
  effort?: string;
}

/** `codex/gpt-x` or `claude/opus` or just `opus`. */
export function parseModelArg(arg: string, o: SetOptions): { provider: Provider; model: string } {
  let provider = o.provider;
  let model = arg;
  const slash = /^(claude|codex)[/:](.+)$/i.exec(arg);
  if (slash) (provider = provider ?? slash[1]!.toLowerCase()), (model = slash[2]!);
  if (provider && !(PROVIDERS as readonly string[]).includes(provider)) throw new UserError(`unknown provider "${provider}". Use one of: ${PROVIDERS.join(", ")}.`);
  const p = (provider as Provider | undefined) ?? inferProvider(model);
  if (!p) throw new UserError(`which provider runs "${model}"? Say it: roboto models set <role> codex/${model}  (or claude/${model}), or add --provider.`);
  return { provider: p, model };
}

// The same spellings `setTomlValue` accepts: indented, spaces inside the brackets, a trailing comment.
const header = (role: string) => new RegExp(`^[ \\t]*\\[[ \\t]*roles\\.${role}[ \\t]*\\][ \\t]*(?:#[^\\n]*)?\\r?(?:\\n|$)`, "m");
const eolOf = (text: string) => (text.includes("\r\n") ? "\r\n" : "\n");

/** The text of roboto.toml without the [roles.<role>] table, leaving comments and every other table alone. */
export function withoutRole(text: string, role: string): string {
  const m = header(role).exec(text);
  if (!m) return text;
  const rest = text.slice(m.index + m[0].length);
  const end = /^[ \t]*\[/m.exec(rest)?.index ?? rest.length;
  // The blank and comment lines that close the table introduce what comes next, so they stay.
  const lines = rest.slice(0, end).split(/(?<=\n)/);
  let own = lines.length;
  while (own > 0 && /^\s*(#.*)?\s*$/.test(lines[own - 1]!)) own--;
  const eol = eolOf(text);
  const head = text.slice(0, m.index).replace(/(\r?\n)+$/, eol);
  const tail = (lines.slice(own).join("") + rest.slice(end)).replace(/^(?:[ \t\r]*\n)+/, "");
  if (!head.trim()) return tail;
  return head + (tail ? eol : "") + tail;
}

export function withRole(text: string, role: string, set: { provider: Provider; model: string; effort?: string }): string {
  const eol = eolOf(text);
  const lines = [`[roles.${role}]`, `provider = "${set.provider}"`, `model = "${set.model}"`, ...(set.effort ? [`effort = "${set.effort}"`] : [])];
  const base = withoutRole(text, role).replace(/(\r?\n)*$/, eol);
  return base + (base.trim() ? eol : "") + lines.join(eol) + eol;
}

const read = (dir: string) => readFileSync(join(dir, CONFIG_FILE), "utf8");
function save(dir: string, text: string) {
  try {
    parseConfig(text); // never write a config Roboto cannot read back
  } catch (e) {
    if (e instanceof ConfigError) throw new UserError(`not saved: ${e.message}`);
    throw e;
  }
  writeFileAtomic(join(dir, CONFIG_FILE), text);
}

export function showModels(dirArg: string, env: NodeJS.ProcessEnv, out: Out): void {
  const dir = resolve(dirArg);
  const cfg = loadConfig(dir);
  const dirs = [join(dir, ".roboto", "agents"), bundledAgentsDir()];
  out.line("role         provider  model            effort   from");
  for (const r of ROLES) {
    const base = loadAgent(r, dirs);
    const spec = loadAgent(r, dirs, cfg.roles);
    const o = cfg.roles[r];
    out.line(`${r.padEnd(12)} ${spec.provider.padEnd(9)} ${spec.model.padEnd(16)} ${String(spec.effort ?? "-").padEnd(8)} ${o ? "roboto.toml" : `agents/${r}.md`}${base.model === spec.model && o ? " (same as the agent file)" : ""}`);
  }
  const codex = ROLES.some((r) => loadAgent(r, dirs, cfg.roles).provider === "codex");
  out.line();
  out.line(`claude: ${env.ANTHROPIC_API_KEY ? "ANTHROPIC_API_KEY set" : "no ANTHROPIC_API_KEY (Claude Code sign-in is used if present)"}   codex: ${env.OPENAI_API_KEY || env.CODEX_API_KEY ? "API key set" : "no OPENAI_API_KEY (codex login is used if present)"}`);
  if (codex) {
    const unpriced = ROLES.map((r) => loadAgent(r, dirs, cfg.roles)).filter((s) => s.provider === "codex" && !cfg.pricing[s.model]);
    for (const s of unpriced) out.line(`note: no price for ${s.model}; each of its steps counts as $${cfg.unpriced_step_usd.toFixed(2)} against the budget. Add [pricing."${s.model}"] to roboto.toml.`);
  }
  out.line("change:  roboto models set <role|all> <model> [--effort high]     undo: roboto models reset <role|all>");
}

/** The roles a `<role|all>` argument names; an unknown one lists every valid role. */
function rolesFor(roleArg: string): Role[] {
  const roles = roleArg === "all" ? [...ROLES] : ROLES.filter((r) => r === roleArg);
  if (!roles.length) throw new UserError(`unknown role "${roleArg}". Use ${ROLES.join(", ")}, or all.`);
  return roles;
}

export function setModel(dirArg: string, roleArg: string, modelArg: string, o: SetOptions, env: NodeJS.ProcessEnv, out: Out): void {
  const dir = resolve(dirArg);
  loadConfig(dir); // a clear error when there is no roboto.toml
  const roles = rolesFor(roleArg);
  if (o.effort && !(EFFORTS as readonly string[]).includes(o.effort)) throw new UserError(`unknown effort "${o.effort}". Use one of: ${EFFORTS.join(", ")}.`);
  const set = parseModelArg(modelArg, o);
  let text = read(dir);
  for (const r of roles) text = withRole(text, r, { ...set, effort: o.effort });
  save(dir, text);
  out.line(`${roles.join(", ")} now ${roles.length > 1 ? "run" : "runs"} on ${set.provider}/${set.model}${o.effort ? ` (effort ${o.effort})` : ""}.`);
  out.line();
  showModels(dir, env, out);
}

export function resetModel(dirArg: string, roleArg: string, env: NodeJS.ProcessEnv, out: Out): void {
  const dir = resolve(dirArg);
  loadConfig(dir);
  const roles = rolesFor(roleArg);
  let text = existsSync(join(dir, CONFIG_FILE)) ? read(dir) : "";
  for (const r of roles) text = withoutRole(text, r);
  save(dir, text);
  out.line(`${roles.join(", ")} back to the agent file${roles.length > 1 ? "s'" : "'s"} default.`);
  out.line();
  showModels(dir, env, out);
}
