import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "@roboto/shared";
import { detectSettings, ensureConfig, renderToml } from "../src/detect.js";
import type { Exec } from "../src/doctor.js";

const exec = (table: Record<string, string> = {}): Exec => (cmd, args) => {
  const hit = table[[cmd, ...args].join(" ")];
  return hit === undefined ? { code: 128, stdout: "" } : { code: 0, stdout: hit };
};
const repo = (files: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), "roboto-detect-"));
  for (const [f, c] of Object.entries(files)) writeFileSync(join(dir, f), c);
  return dir;
};
const PKG = JSON.stringify({ scripts: { typecheck: "tsc", test: "vitest", build: "tsc -b", lint: "x" } });

describe("detectSettings", () => {
  it.each([
    ["pnpm-lock.yaml", "pnpm", "pnpm install --frozen-lockfile"],
    ["yarn.lock", "yarn", "yarn install --frozen-lockfile"],
    ["package-lock.json", "npm run", "npm ci"],
    ["bun.lockb", "bun", "bun install --frozen-lockfile"],
  ])("uses the manager of %s", (lock, run, install) => {
    const s = detectSettings(repo({ "package.json": PKG, [lock]: "" }), exec());
    expect(s.checks).toEqual([`${run} typecheck`, `${run} test`, `${run} build`]);
    expect(s.setup).toEqual([install]);
  });

  it("detects nothing without scripts or a lockfile", () => {
    expect(detectSettings(repo({ "package.json": "{}", "pnpm-lock.yaml": "" }), exec()).checks).toEqual([]);
    expect(detectSettings(repo({ "package.json": PKG }), exec()).checks).toEqual([]);
    expect(detectSettings(repo({ "package.json": "not json", "pnpm-lock.yaml": "" }), exec()).checks).toEqual([]);
  });

  it("reads a Python project", () => {
    const s = detectSettings(repo({ "pyproject.toml": "[tool.ruff]\n[tool.pytest.ini_options]\n" }), exec());
    expect(s.checks).toEqual(["ruff check .", "pytest"]);
  });

  it("reads Makefile targets", () => {
    const s = detectSettings(repo({ Makefile: "test:\n\tgo test\nbuild:\n\tgo build\nVAR := x\n" }), exec());
    expect(s.checks).toEqual(["make test", "make build"]);
  });

  it("reads the default branch from git, then the current branch, then main", () => {
    const dir = repo({});
    expect(detectSettings(dir, exec({ "git symbolic-ref --short refs/remotes/origin/HEAD": "origin/develop" })).baseBranch).toBe("develop");
    expect(detectSettings(dir, exec({ "git rev-parse --abbrev-ref HEAD": "trunk" })).baseBranch).toBe("trunk");
    expect(detectSettings(dir, exec()).baseBranch).toBe("main");
  });
});

describe("ensureConfig", () => {
  it("writes a config the schema accepts, with push off", () => {
    const dir = repo({ "package.json": PKG, "pnpm-lock.yaml": "" });
    expect(ensureConfig(dir, exec())).toBeDefined();
    const cfg = parseConfig(readFileSync(join(dir, "roboto.toml"), "utf8"));
    expect(cfg.push_after_merge).toBe(false);
    expect(cfg.checks.commands).toEqual(["pnpm typecheck", "pnpm test", "pnpm build"]);
    expect(cfg.checks.setup).toEqual(["pnpm install --frozen-lockfile"]);
  });

  it("never overwrites an existing roboto.toml", () => {
    const dir = repo({ "roboto.toml": "base_branch = \"keep\"\n", "package.json": PKG, "pnpm-lock.yaml": "" });
    expect(ensureConfig(dir, exec())).toBeUndefined();
    expect(readFileSync(join(dir, "roboto.toml"), "utf8")).toBe("base_branch = \"keep\"\n");
  });

  it("never enables push, and an empty detection still parses", () => {
    const toml = renderToml({ baseBranch: 'we"ird', setup: [], checks: [] });
    expect(toml).not.toMatch(/push_after_merge\s*=\s*true/);
    const cfg = parseConfig(toml);
    expect(cfg.push_after_merge).toBe(false);
    expect(cfg.base_branch).toBe('we"ird');
  });
});
