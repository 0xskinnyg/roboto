import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { parseConfig, type RobotoConfig } from "@roboto/shared";
import { CONFIG_FILE } from "./commands.js";
import { bundledAgentsDir, loadAgent } from "./step.js";

export interface ExecResult {
  code: number;
  stdout: string;
  stderr?: string;
  /** Why there is no exit status. Unset when the program ran and exited by itself. */
  failure?: "missing" | "timeout" | "signal";
}
/** Runs a program. Injected so tests never touch the real machine. */
export type Exec = (cmd: string, args: string[], cwd: string, opts?: { timeoutMs?: number }) => ExecResult;

export const realExec: Exec = (cmd, args, cwd, opts) => {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", timeout: opts?.timeoutMs ?? 20_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  const error = (r.error as NodeJS.ErrnoException | undefined)?.code;
  // A timeout also sets a signal, so the error code is read first.
  const failure = error === "ENOENT" ? "missing" : error === "ETIMEDOUT" ? "timeout" : r.signal ? "signal" : undefined;
  return {
    code: r.status ?? 127,
    stdout: (r.stdout ?? "").trim(),
    stderr: (r.stderr ?? "").trim() || (r.error?.message ?? ""),
    ...(failure ? { failure } : {}),
  };
};

export interface Check {
  id: string;
  label: string;
  ok: boolean;
  /** A failed required check makes `roboto doctor` exit 1. */
  required: boolean;
  detail: string;
  fix?: string;
}

export interface DoctorContext {
  dir: string;
  env: NodeJS.ProcessEnv;
  exec: Exec;
  nodeVersion: string;
  home?: string;
}

const FORBIDDEN_AUTHOR = /claude|anthropic/i;

/** What an autonomous Roboto needs from the machine it runs on. SPEC.md section 1. */
export function doctor(ctx: DoctorContext): Check[] {
  const { env, exec } = ctx;
  const dir = resolve(ctx.dir);
  const checks: Check[] = [];
  const add = (c: Check) => void checks.push(c);

  const major = Number(ctx.nodeVersion.replace(/^v/, "").split(".")[0]);
  add({
    id: "node", label: "Node 22+", required: true, ok: major >= 22, detail: ctx.nodeVersion,
    fix: "Install Node 22 or newer (macOS: brew install node@22, or use nvm / fnm).",
  });

  const git = exec("git", ["--version"], dir);
  add({ id: "git", label: "git installed", required: true, ok: git.code === 0, detail: git.stdout || "not found", fix: "Install git." });
  if (git.code !== 0) return checks;

  const name = exec("git", ["config", "user.name"], dir).stdout;
  const email = exec("git", ["config", "user.email"], dir).stdout;
  const identity = name && email ? `${name} <${email}>` : "";
  const bad = identity !== "" && FORBIDDEN_AUTHOR.test(identity);
  add({
    id: "identity", label: "git identity", required: true, ok: identity !== "" && !bad,
    detail: identity || "not set",
    fix: bad
      ? "This identity names an AI tool. Roboto commits as the identity configured in git, so set yours: git config --global user.name \"...\" && git config --global user.email \"...\""
      : "Roboto commits as the identity configured in git. Set it: git config --global user.name \"...\" && git config --global user.email \"...\"",
  });

  const inRepo = exec("git", ["rev-parse", "--git-dir"], dir).code === 0;
  add({ id: "repo", label: "a git repository", required: true, ok: inRepo, detail: inRepo ? dir : `${dir} is not one`, fix: "Run git init, or point doctor at a repository: roboto doctor <dir>" });

  let push = true;
  let mcp: RobotoConfig["mcp"]["server"] = [];
  const providers = new Set<string>(["claude"]);
  const cfgFile = join(dir, CONFIG_FILE);
  try {
    const cfg = parseConfig(existsSync(cfgFile) ? readFileSync(cfgFile, "utf8") : "");
    push = cfg.push_after_merge;
    mcp = cfg.mcp.server;
    providers.clear();
    for (const role of ["dispatcher", "executor", "observer", "planner"]) {
      try {
        providers.add(loadAgent(role, [join(dir, ".roboto", "agents"), bundledAgentsDir()], cfg.roles).provider);
      } catch {
        providers.add("claude");
      }
    }
  } catch {
    /* an invalid config is reported by `roboto status` */
  }

  if (inRepo) {
    const remote = exec("git", ["remote", "get-url", "origin"], dir);
    const hasRemote = remote.code === 0 && remote.stdout !== "";
    add({
      id: "remote", label: "remote 'origin'", required: push, ok: hasRemote, detail: hasRemote ? remote.stdout : "none",
      fix: "Create the repository and push in one step: gh repo create <owner>/<name> --private --source=. --push",
    });
    if (hasRemote) {
      const head = exec("git", ["rev-parse", "--verify", "HEAD"], dir).code === 0;
      if (!head) {
        add({ id: "push", label: "can push", required: false, ok: false, detail: "no commits yet, so a push cannot be tested", fix: "Make a first commit, then run doctor again." });
      } else {
        const dry = exec("git", ["push", "--dry-run", "origin", "HEAD"], dir);
        add({
          id: "push", label: "can push to origin", required: push, ok: dry.code === 0, detail: dry.code === 0 ? "dry run succeeded" : "dry run failed",
          fix: "Roboto needs push access without a prompt: an SSH key or deploy key with write access, or a token (gh auth login, or GH_TOKEN).",
        });
      }
    }
  }

  // `gh` knows whether the credentials work; a token in the environment alone proves nothing.
  const ghRun = exec("gh", ["auth", "status"], dir);
  const ghInstalled = ghRun.code !== 127;
  const token = Boolean(env.GH_TOKEN || env.GITHUB_TOKEN);
  const githubOk = ghInstalled ? ghRun.code === 0 : token;
  add({
    id: "github", label: "GitHub API access", required: false, ok: githubOk,
    detail: ghInstalled
      ? ghRun.code === 0 ? "gh is signed in" : token ? "gh rejects the token in the environment" : "gh is not signed in"
      : token ? "token set (gh not installed, not verified)" : "gh not installed and no token",
    fix: "Needed to create repositories and pull requests: gh auth login, or set GH_TOKEN.",
  });

  const home = ctx.home ?? homedir();
  const key = Boolean(env.ANTHROPIC_API_KEY);
  const claude = exec("claude", ["--version"], dir);
  const hasLogin = claude.code === 0 || existsSync(join(home, ".claude"));
  add({
    id: "anthropic", label: "Anthropic access", required: providers.has("claude"), ok: key || hasLogin,
    detail: key ? "ANTHROPIC_API_KEY is set" : hasLogin ? "Claude Code found (sign-in not verified)" : "no key and no Claude Code",
    fix: "Set ANTHROPIC_API_KEY (recommended for a VPS), or install Claude Code and sign in with `claude`.",
  });

  if (providers.has("codex")) {
    const openaiKey = Boolean(env.CODEX_API_KEY || env.OPENAI_API_KEY);
    const login = existsSync(join(home, ".codex", "auth.json"));
    add({
      id: "openai", label: "OpenAI access (Codex)", required: true, ok: openaiKey || login,
      detail: openaiKey ? "API key is set" : login ? "codex login found (sign-in not verified)" : "no key and no codex login",
      fix: "A role uses provider \"codex\". Set OPENAI_API_KEY (or CODEX_API_KEY), or run `codex login`.",
    });
  }

  // External MCP servers never stop a run, so these are warnings (not required).
  for (const s of mcp) {
    const missing = Object.values(s.headers_env).filter((v) => !env[v]);
    let detail = "ready";
    if (missing.length) detail = `environment variable ${missing.join(", ")} is not set`;
    else if (s.type === "stdio") {
      const found = exec("which", [s.command!], dir);
      if (found.code !== 0) detail = `command ${s.command} not found`;
    }
    add({
      id: `mcp:${s.name}`, label: `MCP server ${s.name}`, required: false, ok: detail === "ready", detail,
      fix: "Agents run without this server until it is fixed. Set the variable, or install the command.",
    });
  }

  return checks;
}

export function failed(checks: readonly Check[]): boolean {
  return checks.some((c) => c.required && !c.ok);
}
