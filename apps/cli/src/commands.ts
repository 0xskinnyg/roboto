import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { ConfigError, DEFAULT_CONFIG_TOML, parseConfig, type RobotoConfig } from "@roboto/shared";
import { readInstances, type PidAlive } from "./instance.js";
import { SPIDER_TINY } from "./spiders.js";
import { writeFileAtomic } from "./store.js";

export const CONFIG_FILE = "roboto.toml";
export const STATE_DIR = ".roboto";

export interface Out {
  line(s?: string): void;
}

export class UserError extends Error {
  override name = "UserError";
}

/** Settings that belong to this machine, not to the repository: Discord channel and owners. Never committed. */
export const LOCAL_FILE = "local.toml";

/** The path of roboto.toml in `dir`, or a UserError when there is none. Does not read it. */
export function requireConfigFile(dir: string): string {
  const file = join(dir, CONFIG_FILE);
  if (!existsSync(file)) throw new UserError(`no ${CONFIG_FILE} in ${dir}. Run: roboto init ${dir}`);
  return file;
}

export function loadConfig(dir: string): RobotoConfig {
  const file = requireConfigFile(dir);
  try {
    const local = join(dir, STATE_DIR, LOCAL_FILE);
    return parseConfig(readFileSync(file, "utf8"), existsSync(local) ? readFileSync(local, "utf8") : undefined);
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
    writeFileAtomic(file, DEFAULT_CONFIG_TOML);
    out.line(`${SPIDER_TINY[0]}  wrote ${CONFIG_FILE} in ${dir}`);
  }
  mkdirSync(join(dir, STATE_DIR), { recursive: true });
  const hidden = excludeFromGit(dir);
  out.line(`   state folder: ${join(dir, STATE_DIR)}${hidden ? " (hidden from git through .git/info/exclude, so your tree stays clean)" : " (add it to .gitignore: it holds events and costs)"}`);
  out.line("   next: edit the [checks] commands, then `roboto status`.");
}

/**
 * roboto ps: the live instances of Roboto on this machine, one line each.
 * Reads the registry without pruning it, so an unreadable file is kept and named in a last line.
 */
export function ps(home: string, alive: PidAlive, out: Out): void {
  const skipped: string[] = [];
  const all = readInstances(home, (file) => skipped.push(file)).filter((i) => Number.isInteger(i.pid) && i.pid > 0 && alive(i.pid));
  if (all.length === 0) out.line("no instances running.");
  for (const i of all) out.line(`${i.path}  pid ${i.pid}  task ${i.task || "-"}  today $${(i.spentUsd ?? 0).toFixed(2)}`);
  if (skipped.length > 0) out.line(`skipped ${skipped.length} unreadable instance files: ${skipped.join(", ")}`);
}

/**
 * roboto up: starts each folder as its own detached instance, skipping folders that already run.
 * Reads the registry without pruning it. One line per folder; a folder that fails to start does not stop the others.
 * Returns false when any folder failed.
 */
export function up(dirs: string[], deps: { home: string; alive: PidAlive; detach: (dir: string) => void }, out: Out): boolean {
  const running = new Set(readInstances(deps.home).filter((i) => Number.isInteger(i.pid) && i.pid > 0 && deps.alive(i.pid)).map((i) => resolve(i.path)));
  let ok = true;
  const seen = new Set<string>();
  for (const dir of dirs) {
    const path = resolve(dir);
    if (seen.has(path)) continue;
    seen.add(path);
    if (running.has(path)) {
      out.line(`already running ${path}`);
      continue;
    }
    try {
      deps.detach(path);
      out.line(`started ${path}`);
    } catch (e) {
      ok = false;
      out.line(`could not start ${path}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return ok;
}

/**
 * roboto down: stops one workspace's instance, or every instance with `all`. SIGTERM goes only to a pid that `alive` confirms.
 * Reads the registry without pruning it. A failed kill is reported, never thrown. Returns false when any kill failed.
 */
export function down(
  dir: string,
  all: boolean,
  deps: { home: string; alive: PidAlive; kill: (pid: number, sig: NodeJS.Signals) => void },
  out: Out,
): boolean {
  const target = resolve(dir);
  const entries = readInstances(deps.home).filter((i) => Number.isInteger(i.pid) && i.pid > 0 && deps.alive(i.pid) && (all || resolve(i.path) === target));
  if (entries.length === 0) {
    out.line(all ? "no instances running." : `no instance running in ${target}`);
    return true;
  }
  let ok = true;
  for (const i of entries) {
    try {
      deps.kill(i.pid, "SIGTERM");
      out.line(`stopped ${resolve(i.path)}  pid ${i.pid}`);
    } catch (e) {
      ok = false;
      out.line(`could not stop ${resolve(i.path)}  pid ${i.pid}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return ok;
}
