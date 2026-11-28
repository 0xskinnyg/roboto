import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { git } from "./git.js";
import { UserError } from "./commands.js";

/** Roboto's own place for what belongs to the installation, not to a project. */
export function robotoHome(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env.ROBOTO_HOME || join(env.HOME || homedir(), ".roboto"));
}

export interface SelfConfig {
  /** Where Roboto's code lives on GitHub. */
  origin: string;
  /** The clone Roboto works in. Never the checkout a person edits. */
  dev: string;
  /** The built copy that actually runs. Replaced after a good merge, with the old one kept for rollback. */
  runner: string;
}

const file = (home: string) => join(home, "self.json");

export function readSelf(home: string): SelfConfig | null {
  try {
    const s = JSON.parse(readFileSync(file(home), "utf8")) as Partial<SelfConfig>;
    if (typeof s.origin === "string" && typeof s.dev === "string" && typeof s.runner === "string") return { origin: s.origin, dev: s.dev, runner: s.runner };
  } catch {
    /* not set up yet */
  }
  return null;
}

export function writeSelf(home: string, c: SelfConfig): void {
  mkdirSync(home, { recursive: true });
  const tmp = `${file(home)}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(c, null, 2) + "\n");
  renameSync(tmp, file(home));
}

/** The defaults for a first start: next to the other Roboto files, with the origin of the checkout this runs from. */
export function defaultSelf(home: string, env: NodeJS.ProcessEnv, originOfCheckout: string): SelfConfig {
  return {
    origin: env.ROBOTO_ORIGIN || originOfCheckout,
    dev: resolve(env.ROBOTO_DEV_DIR || join(home, "dev")),
    runner: resolve(env.ROBOTO_RUNNER_DIR || join(home, "runner")),
  };
}

export const isSelfDir = (home: string, dir: string): boolean => readSelf(home)?.dev === resolve(dir);

export type Sh = (cmd: string, args: string[], cwd: string) => { code: number; out: string };

/** Makes sure the dev clone exists and is current and clean. Returns what happened, in words. */
export function ensureDev(c: SelfConfig, sh: Sh = realSh): string {
  if (!existsSync(join(c.dev, ".git"))) {
    if (!c.origin) throw new UserError("Roboto needs the GitHub address of its own repository to clone it. Set ROBOTO_ORIGIN, or run this from a checkout that has an origin remote.");
    mkdirSync(resolve(c.dev, ".."), { recursive: true });
    const r = sh("git", ["clone", c.origin, c.dev], resolve(c.dev, ".."));
    if (r.code !== 0) throw new UserError(`could not clone ${c.origin} into ${c.dev}: ${r.out}`);
    return `cloned ${c.origin} into ${c.dev}`;
  }
  const dirty = git(["status", "--porcelain"], c.dev);
  if (dirty.code === 0 && dirty.stdout !== "") throw new UserError(`${c.dev} has uncommitted changes. Roboto only works in a clean clone; clean it or delete it and start again.`);
  const pulled = git(["pull", "--ff-only", "--quiet"], c.dev, 120_000);
  return pulled.code === 0 ? `${c.dev} is up to date` : `could not update ${c.dev} (${pulled.stderr || "pull failed"}); using it as it is`;
}

export const realSh: Sh = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", timeout: 15 * 60_000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().slice(-2000) };
};
