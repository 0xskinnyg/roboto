import { mkdirSync, existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import type { GitPort } from "@roboto/core";

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

export function git(args: string[], cwd: string, timeoutMs = 60_000): GitResult {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  return { code: r.status ?? 128, stdout: (r.stdout ?? "").trimEnd(), stderr: (r.stderr ?? "").trimEnd() };
}

/** For commands that can take long (the network): does not block the process while it runs. */
export function gitAsync(args: string[], cwd: string, timeoutMs: number, bin = "git"): Promise<GitResult> {
  return new Promise((done) => {
    const child = spawn(bin, args, { cwd, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.on("error", (e) => (clearTimeout(timer), done({ code: 128, stdout: "", stderr: [stderr.trimEnd(), e.message].filter(Boolean).join("\n") })));
    child.on("close", (code) => {
      clearTimeout(timer);
      const err = stderr.trimEnd();
      const note = `git ${args[0] ?? ""} timed out after ${timeoutMs / 1000}s`.replace("  ", " ");
      done({ code: code ?? 128, stdout: stdout.trimEnd(), stderr: timedOut ? [err, note].filter(Boolean).join("\n") : err });
    });
  });
}

/** Splits NUL-separated git output (`-z`), which keeps names with non-ASCII or special characters unquoted. */
function nulList(out: string): string[] {
  return out.split("\0").filter((l) => l !== "");
}

function must(r: GitResult, what: string): GitResult {
  if (r.code !== 0) throw new Error(`${what}: ${r.stderr || r.stdout || `git exited ${r.code}`}`);
  return r;
}

/** GitPort over the git command line. `root` is the base checkout; worktrees live under `worktrees`. */
export class GitCli implements GitPort {
  constructor(
    private readonly root: string,
    private readonly worktrees: string,
  ) {}

  async ready(base: string) {
    const branch = git(["rev-parse", "--abbrev-ref", "HEAD"], this.root);
    if (branch.code !== 0) return { ok: false as const, reason: `not a git repository with commits (${branch.stderr})` };
    if (branch.stdout !== base) return { ok: false as const, reason: `the checkout is on "${branch.stdout}", not "${base}". Roboto merges into ${base}.` };
    const st = git(["status", "--porcelain"], this.root);
    // A failed or timed-out status prints nothing, which must not pass for a clean tree.
    if (st.code !== 0) return { ok: false as const, reason: `git status failed: ${st.stderr || st.stdout || `git exited ${st.code}`}` };
    // `roboto config set` and `roboto models set` edit roboto.toml while Roboto runs; that is not work in progress.
    const dirty = st.stdout.split("\n").filter((l) => l !== "" && !/^\s*M\s+roboto\.toml$/.test(l));
    if (dirty.length) {
      const files = dirty.slice(0, 5).map((l) => l.replace(/^\s*\S+\s+/, "")).join(", ");
      return { ok: false as const, reason: `uncommitted changes: ${files}. Commit or stash them, or use a separate clone for Roboto.` };
    }
    return { ok: true as const };
  }

  async head() {
    return must(git(["rev-parse", "HEAD"], this.root), "git rev-parse").stdout;
  }

  /** Tracked files and recent commit subjects, for the planner. Empty when the repository has no commits. */
  context() {
    const files = git(["ls-files", "-z"], this.root, 30_000);
    const log = git(["log", "--format=%s", "-n", "15"], this.root);
    return {
      tree: files.code === 0 ? nulList(files.stdout) : [],
      commits: log.code === 0 && log.stdout ? log.stdout.split("\n") : [],
    };
  }

  async createWorktree(branch: string, base: string) {
    const path = join(this.worktrees, basename(branch));
    mkdirSync(dirname(path), { recursive: true });
    must(git(["worktree", "add", "-q", "-b", branch, path, base], this.root), "git worktree add");
    return path;
  }

  async removeWorktree(path: string, branch: string, deleteBranch: boolean) {
    if (existsSync(path)) git(["worktree", "remove", "--force", path], this.root);
    git(["worktree", "prune"], this.root);
    if (deleteBranch) git(["branch", "-D", branch], this.root);
  }

  async commitAll(path: string, message: string) {
    if (must(git(["status", "--porcelain"], path), "git status").stdout === "") return false;
    must(git(["add", "-A"], path), "git add");
    must(git(["commit", "-q", "-m", message], path), "git commit");
    return true;
  }

  // --no-renames: a rename must list the old path too, or moving a protected file gets past the scope guard.
  async changedFiles(path: string, base: string) {
    const r = must(git(["diff", "--name-only", "--no-renames", "-z", `${base}...HEAD`], path), "git diff");
    return nulList(r.stdout);
  }

  async restore(path: string, base: string, files: string[], message: string) {
    const from = must(git(["merge-base", base, "HEAD"], path), "git merge-base").stdout;
    for (const f of files) {
      if (git(["cat-file", "-e", `${from}:${f}`], path).code === 0) must(git(["checkout", from, "--", f], path), "git checkout");
      else git(["rm", "-f", "-q", "--ignore-unmatch", "--", f], path); // the branch added it: take it out again
    }
    if (git(["diff", "--cached", "--quiet"], path).code !== 0) must(git(["commit", "-q", "-m", message], path), "git commit");
  }

  async diff(path: string, base: string) {
    return must(git(["diff", `${base}...HEAD`], path), "git diff").stdout;
  }

  async merge(branch: string, message: string) {
    const r = git(["merge", "--no-ff", "-q", "-m", message, branch], this.root);
    if (r.code !== 0) {
      git(["merge", "--abort"], this.root);
      return { ok: false as const, error: r.stderr || r.stdout };
    }
    return { ok: true as const, sha: must(git(["rev-parse", "--short", "HEAD"], this.root), "git rev-parse").stdout };
  }

  async commitFiles(files: string[], message: string) {
    must(git(["add", "--", ...files], this.root), "git add");
    if (git(["diff", "--cached", "--quiet", "--", ...files], this.root).code === 0) return; // nothing to commit
    // Only these paths: anything else a person staged stays staged and out of this commit.
    must(git(["commit", "-q", "-m", message, "--", ...files], this.root), "git commit");
  }

  /** Commits `files` when they have uncommitted changes and the checkout is on `base`. For changes made outside a run, such as a decision answer, a hand edit or a Jira import. */
  async commitIfDirty(files: string[], message: string, base: string): Promise<boolean> {
    if (git(["rev-parse", "--abbrev-ref", "HEAD"], this.root).stdout !== base) return false;
    if (git(["status", "--porcelain", "--", ...files], this.root).stdout === "") return false;
    await this.commitFiles(files, message);
    return true;
  }

  async push(base: string) {
    const r = await gitAsync(["push", "origin", base], this.root, 120_000);
    return r.code === 0 ? { ok: true as const } : { ok: false as const, error: r.stderr || r.stdout };
  }
}

/** Files that changed between `from` and the current HEAD of `dir`. Empty when git cannot tell. */
export function changedFiles(dir: string, from: string): string[] {
  const r = git(["diff", "--name-only", "--no-renames", "-z", `${from}..HEAD`], dir);
  return r.code === 0 ? nulList(r.stdout) : [];
}

export function headSha(dir: string): string {
  const r = git(["rev-parse", "HEAD"], dir);
  return r.code === 0 ? r.stdout : "";
}

/** How many commits `dir` has that its `origin/<branch>` does not. Zero when there is no origin or git cannot tell. */
export function aheadOfOrigin(dir: string, branch = "main"): number {
  const r = git(["rev-list", "--count", `origin/${branch}..HEAD`], dir);
  return r.code === 0 ? Number(r.stdout) || 0 : 0;
}
