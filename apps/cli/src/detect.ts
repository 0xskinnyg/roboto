import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_FILE } from "./commands.js";
import type { Exec } from "./doctor.js";

export interface DetectedSettings {
  baseBranch: string;
  setup: string[];
  checks: string[];
}

const LOCKFILES: ReadonlyArray<readonly [file: string, manager: string, install: string]> = [
  ["pnpm-lock.yaml", "pnpm", "pnpm install --frozen-lockfile"],
  ["yarn.lock", "yarn", "yarn install --frozen-lockfile"],
  ["package-lock.json", "npm", "npm ci"],
  ["bun.lockb", "bun", "bun install --frozen-lockfile"],
  ["bun.lock", "bun", "bun install --frozen-lockfile"],
];
const SCRIPTS = ["typecheck", "test", "build"] as const;

function read(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

function detectBranch(dir: string, exec: Exec): string {
  const head = exec("git", ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], dir);
  if (head.code === 0 && head.stdout.startsWith("origin/")) return head.stdout.slice("origin/".length);
  const cur = exec("git", ["rev-parse", "--abbrev-ref", "HEAD"], dir);
  if (cur.code === 0 && cur.stdout && cur.stdout !== "HEAD") return cur.stdout;
  return "main";
}

function nodeChecks(dir: string, pkgText: string): Pick<DetectedSettings, "setup" | "checks"> {
  let scripts: Record<string, unknown> = {};
  try {
    const pkg = JSON.parse(pkgText) as { scripts?: Record<string, unknown> };
    if (pkg.scripts && typeof pkg.scripts === "object") scripts = pkg.scripts;
  } catch {
    // An unreadable package.json yields no checks.
  }
  const lock = LOCKFILES.find(([file]) => existsSync(join(dir, file)));
  if (!lock) return { setup: [], checks: [] };
  const manager = lock[1];
  const run = manager === "npm" ? "npm run" : manager;
  const checks = SCRIPTS.filter((s) => typeof scripts[s] === "string").map((s) => `${run} ${s}`);
  return { setup: checks.length ? [lock[2]] : [], checks };
}

function makeChecks(text: string): string[] {
  const targets = new Set([...text.matchAll(/^([A-Za-z0-9_-]+)\s*:(?!=)/gm)].map((m) => m[1]!));
  return SCRIPTS.filter((t) => targets.has(t)).map((t) => `make ${t}`);
}

function pythonChecks(text: string): string[] {
  const out: string[] = [];
  if (/\[tool\.mypy\]/.test(text)) out.push("mypy .");
  if (/\[tool\.ruff/.test(text)) out.push("ruff check .");
  if (/pytest/.test(text)) out.push("pytest");
  return out;
}

/** Reads what a repository says about itself. Never throws; an empty `checks` means nothing could be detected. */
export function detectSettings(dir: string, exec: Exec): DetectedSettings {
  const baseBranch = detectBranch(dir, exec);
  const pkg = read(join(dir, "package.json"));
  if (pkg !== undefined) return { baseBranch, ...nodeChecks(dir, pkg) };
  const py = read(join(dir, "pyproject.toml"));
  if (py !== undefined) {
    const checks = pythonChecks(py);
    return { baseBranch, setup: [], checks: checks.length ? checks : makeChecksFor(dir) };
  }
  return { baseBranch, setup: [], checks: makeChecksFor(dir) };
}

function makeChecksFor(dir: string): string[] {
  const mk = read(join(dir, "Makefile"));
  return mk === undefined ? [] : makeChecks(mk);
}

const q = (s: string) => JSON.stringify(s);
const list = (xs: string[]) => `[${xs.map(q).join(", ")}]`;

/** The roboto.toml for detected settings. Push is always off: nothing guessed may publish. */
export function renderToml(s: DetectedSettings): string {
  return [
    "# Written by Roboto from what it found in this repository. Review it, then edit freely.",
    `base_branch = ${q(s.baseBranch)}`,
    `backlog = "backlog.md"`,
    "push_after_merge = false   # never on by detection; turn it on yourself",
    "",
    "[checks]",
    `setup = ${list(s.setup)}`,
    `commands = ${list(s.checks)}${s.checks.length ? "" : "   # none detected: add the commands that prove a change works"}`,
    "",
  ].join("\n");
}

/** Writes roboto.toml from detected settings when it is missing. Never overwrites. Returns the settings when it wrote. */
export function ensureConfig(dir: string, exec: Exec): DetectedSettings | undefined {
  const file = join(dir, CONFIG_FILE);
  if (existsSync(file)) return undefined;
  const settings = detectSettings(dir, exec);
  writeFileSync(file, renderToml(settings), { flag: "wx" });
  return settings;
}
