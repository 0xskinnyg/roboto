import { describe, expect, it } from "vitest";
import type { Exec } from "../src/doctor.js";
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

type Reply = { code?: number; stdout?: string };
function fake(table: Record<string, Reply>) {
  const calls: string[] = [];
  const exec: Exec = (cmd, args) => {
    const key = [cmd, ...args].join(" ");
    calls.push(key);
    const hit = table[key];
    return hit ? { code: hit.code ?? 0, stdout: hit.stdout ?? "" } : { code: 127, stdout: "" };
  };
  return { exec, calls };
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
  it("says so when gh is not installed", () => {
    const m = fake({ ...READY, [GH]: { code: 127 } });
    expect(() => repoCreate(".", "acme/widgets", {}, m.exec)).toThrow(/not installed/);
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
