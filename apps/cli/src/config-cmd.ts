import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { writeFileAtomic } from "./store.js";
import { join, resolve } from "node:path";
import { ConfigError, parseConfig } from "@roboto/shared";
import { CONFIG_FILE, LOCAL_FILE, STATE_DIR, UserError, loadConfig, type Out } from "./commands.js";
import { instanceView, type PidAlive, realPidAlive } from "./instance.js";

export const WAKE_FILE = "WAKE";

type Kind = "seconds" | "int" | "usd" | "bool";
interface Setting {
  kind: Kind;
  what: string;
}

/** The settings a person changes while Roboto runs. A running Roboto reads them again within a second. */
export const SETTINGS: Readonly<Record<string, Setting>> = {
  step_delay_seconds: { kind: "seconds", what: "the rest between tasks (0 = nonstop)" },
  tick_seconds: { kind: "seconds", what: "how often it looks again when there is nothing to do (0 = right away)" },
  "budget.daily_usd": { kind: "usd", what: "the most it may spend each day (UTC)" },
  "budget.enforce": { kind: "bool", what: "false = no spending limit at all (this machine only)" },
  max_review_rounds: { kind: "int", what: "review rounds before a task goes to a person" },
  stall_runs: { kind: "int", what: "runs without a merge before it stops as stalled" },
  push_after_merge: { kind: "bool", what: "push every merged task to the remote" },
};

/** "0", "90", "30m", "2h", "1d" or "now" (= 0). */
function seconds(v: string): number | null {
  if (v === "now" || v === "nonstop") return 0;
  const m = /^(\d+)\s*([smhd]?)$/i.exec(v.trim());
  if (!m) return null;
  return Number(m[1]) * ({ "": 1, s: 1, m: 60, h: 3600, d: 86400 } as Record<string, number>)[m[2]!.toLowerCase()]!;
}

/** The value as it is written in the file, or a message saying what was expected. */
export function toTomlValue(key: string, value: string): string {
  const s = SETTINGS[key]!;
  const bad = (expected: string) => new UserError(`${key} is ${expected}; got "${value}".`);
  if (s.kind === "seconds") {
    const n = seconds(value);
    if (n === null) throw bad("a time such as 0, 90, 30m, 2h (or now)");
    return String(n);
  }
  if (s.kind === "int") {
    if (!/^\d+$/.test(value)) throw bad("a whole number");
    return value;
  }
  if (s.kind === "usd") {
    if (!/^\d+(\.\d+)?$/.test(value)) throw bad("a number of dollars, such as 5 or 12.5");
    return value;
  }
  if (!/^(true|false)$/.test(value)) throw bad("true or false");
  return value;
}

/** Sets one value in roboto.toml's text and keeps every comment and every other line. */
export function setTomlValue(text: string, key: string, raw: string): string {
  const cut = key.lastIndexOf(".");
  const [table, name] = cut >= 0 ? ([key.slice(0, cut), key.slice(cut + 1)] as [string, string]) : [null, key];
  // The regexes below see line content only; the file's own ending is put back when joining.
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  let start = 0;
  let end = lines.findIndex((l) => /^\s*\[/.test(l));
  if (end < 0) end = lines.length;
  if (table) {
    const header = new RegExp(`^\\s*\\[\\s*${table.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\]\\s*(#.*)?$`);
    const h = lines.findIndex((l) => header.test(l));
    if (h < 0) return text.replace(/(\r?\n)*$/, eol) + [``, `[${table}]`, `${name} = ${raw}`, ``].join(eol);
    start = h + 1;
    const next = lines.findIndex((l, i) => i > h && /^\s*\[/.test(l));
    end = next < 0 ? lines.length : next;
  }
  const re = new RegExp(`^(\\s*${name}\\s*=\\s*)([^#]*?)(\\s*#.*)?$`);
  for (let i = start; i < end; i++) {
    const m = re.exec(lines[i]!);
    if (m) {
      lines[i] = `${m[1]}${raw}${m[3] ?? ""}`;
      return lines.join(eol);
    }
  }
  let at = end;
  while (at > start && lines[at - 1]!.trim() === "") at--;
  lines.splice(at, 0, `${name} = ${raw}`);
  return lines.join(eol);
}

const valueOf = (cfg: ReturnType<typeof loadConfig>, key: string): string => {
  // With enforcement off, parseConfig puts Infinity here.
  if (key === "budget.daily_usd" && !cfg.budget.enforce) return "no limit";
  const v = key === "budget.daily_usd" ? cfg.budget.daily_usd : key === "budget.enforce" ? cfg.budget.enforce : (cfg as unknown as Record<string, unknown>)[key];
  return String(v);
};

export function showConfig(dir: string, out: Out): void {
  const cfg = loadConfig(dir);
  out.line("settings you can change while Roboto runs (roboto config set <name> <value>):");
  for (const [key, s] of Object.entries(SETTINGS)) out.line(`  ${key.padEnd(20)} ${valueOf(cfg, key).padEnd(8)} ${s.what}`);
  out.line("");
  out.line("examples: roboto config set step_delay_seconds 0     (nonstop)");
  out.line("          roboto config set step_delay_seconds 30m   (one task every half hour)");
}

export function setConfig(dir: string, key: string, value: string, now: Date, out: Out, alive: PidAlive = realPidAlive): void {
  if (!SETTINGS[key]) throw new UserError(`${key} cannot be changed here. Settings: ${Object.keys(SETTINGS).join(", ")}. Edit roboto.toml for the rest.`);
  const root = resolve(dir);
  loadConfig(root);
  // Budget and pacing belong to this machine: they go to .roboto/local.toml, so the tracked roboto.toml stays clean.
  const local = key.startsWith("budget.") || key === "step_delay_seconds" || key === "tick_seconds";
  mkdirSync(join(root, STATE_DIR), { recursive: true });
  const file = local ? join(root, STATE_DIR, LOCAL_FILE) : join(root, CONFIG_FILE);
  const raw = toTomlValue(key, value);
  const next = setTomlValue(existsSync(file) ? readFileSync(file, "utf8") : "", key, raw);
  try {
    if (local) parseConfig(readFileSync(join(root, CONFIG_FILE), "utf8"), next);
    else parseConfig(next);
  } catch (e) {
    if (e instanceof ConfigError) throw new UserError(`not saved: ${e.message}`);
    throw e;
  }
  writeFileAtomic(file, next);
  mkdirSync(join(root, STATE_DIR), { recursive: true });
  writeFileAtomic(join(root, STATE_DIR, WAKE_FILE), `${now.toISOString()}\n`);
  const v = instanceView(root, now, alive);
  const cfg = loadConfig(root);
  if (key === "budget.daily_usd" && !cfg.budget.enforce) {
    out.line(`${key}: ${raw} saved, but there is no limit now because budget.enforce is false.`);
    out.line("It applies only after: roboto config set budget.enforce true");
    out.line(v.running ? `Roboto (pid ${v.pid}) is running with no limit; if it was resting, it starts the next task right away.` : "Roboto is not running.");
    return;
  }
  out.line(`${key} = ${valueOf(cfg, key)}`);
  out.line(v.running ? `Roboto (pid ${v.pid}) picks it up now; if it was resting, it starts the next task right away.` : "Roboto is not running; it is used the next time it starts.");
}
