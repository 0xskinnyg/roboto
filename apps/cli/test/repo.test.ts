import { describe, expect, it } from "vitest";
import { realExec, type Exec, type ExecResult } from "../src/doctor.js";
import { UserError } from "../src/commands.js";
import { ghRepoCreateArgs, repoCreate } from "../src/repo.js";

describe("ghRepoCreateArgs", () => {
  it("is private by default", () => {
    expect(ghRepoCreateArgs("acme/widgets", {})).toEqual(["repo", "create", "acme/widgets", "--private", "--source=.", "--remote=origin", "--push"]);
  });
  it("is public on request", () => {
    expect(ghRepoCreateArgs("acme/widgets", { public: true })).toContain("--public");
    expect(ghRepoCreateArgs("acme/widgets", { public: true })).not.toContain("--private");
  });
  it.each(["widgets", "a/b/c", "acme/wid gets", "", "/widgets", "acme/", "acme/.."])("rejects %j", (slug) => {
    expect(() => ghRepoCreateArgs(slug, {})).toThrow(UserError);
  });
});

type Reply = Partial<ExecResult>;
function fake(table: Record<string, Reply>) {
  const calls: string[] = [];
  const timeouts: Record<string, number | undefined> = {};
  const exec: Exec = (cmd, args, _cwd, opts) => {
    const key = [cmd, ...args].join(" ");
    calls.push(key);
    timeouts[key] = opts?.timeoutMs;
    const hit = table[key];
    return hit ? { ...hit, code: hit.code ?? 0, stdout: hit.stdout ?? "" } : { code: 127, stdout: "" };
  };
  return { exec, calls, timeouts };
}
const GH = "gh repo create acme/widgets --private --source=. --remote=origin --push";
const READY = { "git rev-parse --git-dir": {}, "git remote get-url origin": { code: 2 }, "git rev-parse --verify HEAD": {}, [GH]: { stdout: "https://github.com/acme/widgets" } };

describe("repoCreate", () => {
  it("runs gh with the exact arguments", () => {
    const m = fake(READY);
    expect(repoCreate(".", "acme/widgets", {}, m.exec)).toBe("https://github.com/acme/widgets");
    expect(m.calls.at(-1)).toBe(GH);
  });
  it("turns a non-zero exit into an error", () => {
    const m = fake({ ...READY, [GH]: { code: 1, stdout: "name already exists" } });
    expect(() => repoCreate(".", "acme/widgets", {}, m.exec)).toThrow(/exit 1.*name already exists/);
  });
  it("gives the reason gh wrote to stderr", () => {
    const m = fake({ ...READY, [GH]: { code: 1, stdout: "ignored", stderr: "Name already exists on this account" } });
    expect(() => repoCreate(".", "acme/widgets", {}, m.exec)).toThrow(/exit 1\): Name already exists on this account$/);
  });
  it("keeps only the end of a very long reason", () => {
    const m = fake({ ...READY, [GH]: { code: 1, stderr: `start${"x".repeat(5000)}end` } });
    expect(() => repoCreate(".", "acme/widgets", {}, m.exec)).toThrow(/exit 1\): x{1997}end$/);
  });
  it("says so when gh is not installed", () => {
    const m = fake({ ...READY, [GH]: { code: 127, failure: "missing" } });
    expect(() => repoCreate(".", "acme/widgets", {}, m.exec)).toThrow(/not installed/);
  });
  it("does not call a real exit 127 a missing gh", () => {
    const m = fake({ ...READY, [GH]: { code: 127, stderr: "helper not found" } });
    expect(() => repoCreate(".", "acme/widgets", {}, m.exec)).toThrow(/failed \(exit 127\): helper not found/);
  });
  it.each([["timeout", /timed out/], ["signal", /was interrupted/]] as const)("says the repository may exist after a %s", (failure, what) => {
    const m = fake({ ...READY, [GH]: { code: 127, failure, stderr: "pushing" } });
    const run = () => repoCreate(".", "acme/widgets", {}, m.exec);
    expect(run).toThrow(what);
    expect(run).toThrow(/pushing\n.*may already exist.*git remote -v/);
    expect(run).not.toThrow(/not installed/);
  });
  it("gives only the gh call a longer timeout", () => {
    const m = fake(READY);
    repoCreate(".", "acme/widgets", {}, m.exec);
    expect(m.timeouts[GH]).toBe(300_000);
    expect(m.calls.filter((c) => c !== GH).map((c) => m.timeouts[c])).toEqual([undefined, undefined, undefined]);
  });
  it("refuses when origin exists, and never calls gh", () => {
    const m = fake({ ...READY, "git remote get-url origin": { stdout: "git@github.com:a/b.git" } });
    expect(() => repoCreate(".", "acme/widgets", {}, m.exec)).toThrow(/already has an origin/);
    expect(m.calls.some((c) => c.startsWith("gh"))).toBe(false);
  });
  it("refuses outside a git repository", () => {
    const m = fake({});
    expect(() => repoCreate(".", "acme/widgets", {}, m.exec)).toThrow(/not a git repository/);
  });
  it("refuses a repository with no commits", () => {
    const m = fake({ ...READY, "git rev-parse --verify HEAD": { code: 128 } });
    expect(() => repoCreate(".", "acme/widgets", {}, m.exec)).toThrow(/no commits/);
    expect(m.calls.some((c) => c.startsWith("gh"))).toBe(false);
  });
  it("validates the slug before touching anything", () => {
    const m = fake(READY);
    expect(() => repoCreate(".", "nope", {}, m.exec)).toThrow(UserError);
    expect(m.calls).toEqual([]);
  });
});

describe("realExec", () => {
  // `sh`, not node, for the runs that must finish: node can take many seconds to start under the full suite.
  const sh = (script: string) => realExec("sh", ["-c", script], ".");

  it("tells a missing program from a timed-out one", () => {
    expect(realExec("roboto-no-such-program", [], ".").failure).toBe("missing");
    expect(realExec(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], ".", { timeoutMs: 200 }).failure).toBe("timeout");
  });
  it("marks a program killed by a signal", () => {
    expect(sh("kill -TERM $$").failure).toBe("signal");
  });
  it("returns stderr and the exit code, with no failure mark", () => {
    expect(sh("echo why >&2; exit 1")).toEqual({ code: 1, stdout: "", stderr: "why" });
  });
});
