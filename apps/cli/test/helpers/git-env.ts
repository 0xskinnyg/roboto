import { execFileSync } from "node:child_process";
import { afterAll, beforeAll } from "vitest";

/** Everything that makes git behave the same on every machine: no global or system config, a fixed identity. */
export const GIT_TEST_ENV = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
} as const;

export const gitEnv = (): NodeJS.ProcessEnv => ({ ...process.env, ...GIT_TEST_ENV });

/** Run git with the fixed environment; returns trimmed stdout. */
export const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd, encoding: "utf8", env: gitEnv(), stdio: ["ignore", "pipe", "ignore"] }).trim();

/** `git init -b main` (add "--bare" through `extra`). */
export const initRepo = (dir: string, ...extra: string[]): string => git(dir, "init", "-q", "-b", "main", ...extra);

/**
 * Also fix the environment of the code under test (it spawns git with process.env).
 * Call at the top of a describe-less test file; restores the old values afterwards.
 */
export function useGitEnv(): void {
  const saved: Record<string, string | undefined> = {};
  beforeAll(() => {
    for (const [k, v] of Object.entries(GIT_TEST_ENV)) { saved[k] = process.env[k]; process.env[k] = v; }
  });
  afterAll(() => {
    for (const k of Object.keys(GIT_TEST_ENV)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  });
}
