import { resolve } from "node:path";
import { UserError } from "./commands.js";
import type { Exec } from "./doctor.js";

const SLUG = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*)\/[A-Za-z0-9._-]+$/;
/** Creating and pushing can take far longer than the default for a quick check. */
const CREATE_TIMEOUT_MS = 5 * 60_000;
const REASON_MAX = 2000;
const MAY_EXIST = "The repository may already exist on GitHub: check there and run git remote -v before trying again.";

/** The `gh` arguments that create a repository from the current directory, add `origin` and push. */
export function ghRepoCreateArgs(slug: string, opts: { public?: boolean }): string[] {
  if (!SLUG.test(slug) || slug.endsWith("/.") || slug.endsWith("/..")) {
    throw new UserError(`"${slug}" is not a repository name. Use owner/name, for example: roboto repo create acme/widgets`);
  }
  return ["repo", "create", slug, opts.public ? "--public" : "--private", "--source=.", "--remote=origin", "--push"];
}

/** Creates the GitHub repository for `dir`, adds it as `origin` and pushes the current branch. */
export function repoCreate(dir: string, slug: string, opts: { public?: boolean }, exec: Exec): string {
  const args = ghRepoCreateArgs(slug, opts);
  const cwd = resolve(dir);
  if (exec("git", ["rev-parse", "--git-dir"], cwd).code !== 0) {
    throw new UserError(`${cwd} is not a git repository. Run git init first.`);
  }
  const origin = exec("git", ["remote", "get-url", "origin"], cwd);
  if (origin.code === 0 && origin.stdout !== "") {
    throw new UserError(`this repository already has an origin (${origin.stdout}). Not creating another one.`);
  }
  if (exec("git", ["rev-parse", "--verify", "HEAD"], cwd).code !== 0) {
    throw new UserError("there are no commits yet, so there is nothing to push. Make a first commit, then run this again.");
  }
  const r = exec("gh", args, cwd, { timeoutMs: CREATE_TIMEOUT_MS });
  const said = (r.stderr || r.stdout).slice(-REASON_MAX);
  const reason = said ? `: ${said}` : "";
  if (r.failure === "timeout") throw new UserError(`gh repo create timed out${reason}\n${MAY_EXIST}`);
  if (r.failure === "signal") throw new UserError(`gh repo create was interrupted${reason}\n${MAY_EXIST}`);
  if (r.failure === "missing") throw new UserError("the gh CLI is not installed. Install it from https://cli.github.com and run: gh auth login");
  if (r.code !== 0) throw new UserError(`gh repo create failed (exit ${r.code})${reason}`);
  return r.stdout;
}
