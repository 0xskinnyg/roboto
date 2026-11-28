import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ConfigError, DEFAULT_CONFIG_TOML, parseConfig, type RobotoConfig } from "@roboto/shared";
import { listInstances, type PidAlive } from "./instance.js";
import { SPIDER_TINY } from "./spiders.js";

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

export function loadConfig(dir: string): RobotoConfig {
  const file = join(dir, CONFIG_FILE);
  if (!existsSync(file)) throw new UserError(`no ${CONFIG_FILE} in ${dir}. Run: roboto init ${dir}`);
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
    writeFileSync(file, DEFAULT_CONFIG_TOML);
    out.line(`${SPIDER_TINY[0]}  wrote ${CONFIG_FILE} in ${dir}`);
  }
  mkdirSync(join(dir, STATE_DIR), { recursive: true });
  const hidden = excludeFromGit(dir);
  out.line(`   state folder: ${join(dir, STATE_DIR)}${hidden ? " (hidden from git through .git/info/exclude, so your tree stays clean)" : " (add it to .gitignore: it holds events and costs)"}`);
  out.line("   next: edit the [checks] commands, then `roboto status`.");
}

/** roboto ps: the live instances of Roboto on this machine, one line each. */
export function ps(home: string, alive: PidAlive, out: Out): void {
  const all = listInstances(home, alive);
  if (all.length === 0) {
    out.line("no instances running.");
    return;
  }
  for (const i of all) out.line(`${i.path}  pid ${i.pid}  task ${i.task || "-"}  today $${(i.spentUsd ?? 0).toFixed(2)}`);
}
