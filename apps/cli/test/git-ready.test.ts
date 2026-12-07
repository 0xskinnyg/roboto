import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitCli, changedFiles } from "../src/git.js";

let tmp: string;
let repo: string;
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = ["HOME", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM"];

const sh = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const put = (name: string, text: string) => writeFileSync(join(repo, name), text);

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  tmp = mkdtempSync(join(tmpdir(), "roboto-git-ready-"));
  const home = join(tmp, "home");
  repo = join(tmp, "repo");
  execFileSync("mkdir", ["-p", home, repo]);
  // Local identity only; the host's git config must not leak in.
  writeFileSync(join(home, ".gitconfig"), "[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n");
  process.env.HOME = home;
  process.env.GIT_CONFIG_GLOBAL = join(home, ".gitconfig");
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  delete process.env.GIT_CONFIG_SYSTEM;
  sh("init", "-q", "-b", "main");
  put("roboto.toml", "a = 1\n");
  put("a.txt", "a\n");
  sh("add", "-A");
  sh("commit", "-q", "-m", "init");
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  rmSync(tmp, { recursive: true, force: true });
});

const ready = (base = "main") => new GitCli(repo, join(tmp, "wt")).ready(base);

describe("GitCli.ready against a real repository", () => {
  it("accepts a clean tree on the base branch", async () => {
    expect(await ready()).toEqual({ ok: true });
  });

  it("refuses a different branch and names both", async () => {
    sh("checkout", "-q", "-b", "feature");
    const r = await ready();
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toContain('"feature"');
      expect(r.reason).toContain('"main"');
    }
  });

  it("refuses an untracked file and lists it", async () => {
    put("new.txt", "x");
    const r = await ready();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("new.txt");
  });

  it("refuses a modified tracked file", async () => {
    put("a.txt", "changed\n");
    const r = await ready();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("a.txt");
  });

  it("tolerates a modified roboto.toml alone, unstaged", async () => {
    put("roboto.toml", "a = 2\n");
    expect(sh("status", "--porcelain")).toMatch(/^ M roboto\.toml/);
    expect(await ready()).toEqual({ ok: true });
  });

  it("tolerates a modified roboto.toml alone, staged", async () => {
    put("roboto.toml", "a = 2\n");
    sh("add", "roboto.toml");
    expect(sh("status", "--porcelain")).toMatch(/^M {2}roboto\.toml/);
    expect(await ready()).toEqual({ ok: true });
  });

  it("refuses roboto.toml plus another file, without listing roboto.toml", async () => {
    put("roboto.toml", "a = 2\n");
    put("a.txt", "changed\n");
    const r = await ready();
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toContain("a.txt");
      expect(r.reason).not.toContain("roboto.toml");
    }
  });

  it("lists only the first 5 of many dirty files", async () => {
    for (let i = 1; i <= 8; i++) put(`f${i}.txt`, "x");
    const r = await ready();
    expect(r.ok).toBe(false);
    if (!r.ok) {
      for (let i = 1; i <= 5; i++) expect(r.reason).toContain(`f${i}.txt`);
      for (let i = 6; i <= 8; i++) expect(r.reason).not.toContain(`f${i}.txt`);
    }
  });
});

describe("a failing git status", () => {
  // rev-parse still works with a bad index, so both calls get as far as the status.
  const corruptIndex = () => put(".git/index", "garbage");

  it("makes ready refuse, with git's error", async () => {
    corruptIndex();
    const r = await ready();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/git status failed: .*index/s);
  });

  it("makes commitAll reject instead of reporting nothing to commit", async () => {
    put("a.txt", "changed\n");
    corruptIndex();
    await expect(new GitCli(repo, join(tmp, "wt")).commitAll(repo, "work")).rejects.toThrow(/git status: .*index/s);
  });
});

describe("file names with non-ASCII or special characters", () => {
  it("changedFiles and context().tree return real, unquoted paths", async () => {
    put("café.ts", "1\n");
    sh("add", "-A");
    sh("commit", "-q", "-m", "add café");
    const base = sh("rev-parse", "HEAD").trim();
    put("café.ts", "2\n");
    put("with space.ts", "x\n");
    sh("add", "-A");
    sh("commit", "-q", "-m", "change");
    const g = new GitCli(repo, join(tmp, "wt"));
    expect((await g.changedFiles(repo, base)).sort()).toEqual(["café.ts", "with space.ts"]);
    expect(changedFiles(repo, base).sort()).toEqual(["café.ts", "with space.ts"]);
    expect(g.context().tree).toContain("café.ts");
  });
});

describe("renamed files", () => {
  it("lists both paths from both functions, and restore of both undoes the rename", async () => {
    sh("config", "diff.renames", "true");
    const text = "protected = true\n".repeat(20);
    put("protected.yml", text);
    sh("add", "-A");
    sh("commit", "-q", "-m", "add protected file");
    const base = sh("rev-parse", "HEAD").trim();
    sh("checkout", "-q", "-b", "work");
    sh("mv", "protected.yml", "moved.yml");
    sh("commit", "-q", "-m", "rename");
    const g = new GitCli(repo, join(tmp, "wt"));
    const both = ["moved.yml", "protected.yml"];
    expect((await g.changedFiles(repo, base)).sort()).toEqual(both);
    expect(changedFiles(repo, base).sort()).toEqual(both);

    await g.restore(repo, base, both, "undo rename");

    expect(readFileSync(join(repo, "protected.yml"), "utf8")).toBe(text);
    expect(existsSync(join(repo, "moved.yml"))).toBe(false);
    expect(await g.changedFiles(repo, base)).toEqual([]);
    expect(sh("status", "--porcelain")).toBe("");
  });
});
