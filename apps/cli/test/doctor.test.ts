import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { doctor, failed, type Exec } from "../src/doctor.js";
import { run, type Env } from "../src/main.js";

/** A fake machine: a table of "cmd args" -> result. Anything not listed is "command not found". */
function machine(table: Record<string, { code?: number; stdout?: string }>): Exec {
  return (cmd, args) => {
    const hit = table[[cmd, ...args].join(" ")];
    return hit ? { code: hit.code ?? 0, stdout: hit.stdout ?? "" } : { code: 127, stdout: "" };
  };
}

const READY = {
  "git --version": { stdout: "git version 2.43.0" },
  "git config user.name": { stdout: "r1ck12" },
  "git config user.email": { stdout: "0xr1ck12@gmail.com" },
  "git rev-parse --git-dir": { stdout: ".git" },
  "git remote get-url origin": { stdout: "git@github.com:r1ck12/roboto.git" },
  "git rev-parse --verify HEAD": { stdout: "abc" },
  "git push --dry-run origin HEAD": { stdout: "" },
  "gh auth status": { stdout: "Logged in" },
};

const ctx = (table: Record<string, { code?: number; stdout?: string }>, env: NodeJS.ProcessEnv = { ANTHROPIC_API_KEY: "sk-x" }) => ({
  dir: "/nonexistent-roboto-test",
  env,
  exec: machine(table),
  nodeVersion: "v22.1.0",
  home: "/nonexistent-home",
});

const byId = (cs: ReturnType<typeof doctor>, id: string) => cs.find((c) => c.id === id)!;

describe("roboto doctor", () => {
  it("passes on a machine that can run on its own", () => {
    const cs = doctor(ctx(READY));
    expect(failed(cs)).toBe(false);
    expect(byId(cs, "identity").detail).toBe("r1ck12 <0xr1ck12@gmail.com>");
  });

  it("fails without a git identity, and says how to set it", () => {
    const cs = doctor(ctx({ ...READY, "git config user.name": { code: 1 }, "git config user.email": { code: 1 } }));
    expect(byId(cs, "identity").ok).toBe(false);
    expect(byId(cs, "identity").fix).toContain("git config --global user.name");
    expect(failed(cs)).toBe(true);
  });

  it("refuses an identity that names an AI tool", () => {
    const cs = doctor(ctx({ ...READY, "git config user.name": { stdout: "Claude" }, "git config user.email": { stdout: "noreply@anthropic.com" } }));
    expect(byId(cs, "identity").ok).toBe(false);
    expect(byId(cs, "identity").fix).toContain("names an AI tool");
  });

  it("explains a missing remote with the one-step fix", () => {
    const cs = doctor(ctx({ ...READY, "git remote get-url origin": { code: 2 } }));
    expect(byId(cs, "remote").ok).toBe(false);
    expect(byId(cs, "remote").fix).toContain("gh repo create");
    expect(byId(cs, "push")).toBeUndefined();
    expect(failed(cs)).toBe(true);
  });

  it("fails when the push dry run is refused", () => {
    const cs = doctor(ctx({ ...READY, "git push --dry-run origin HEAD": { code: 128 } }));
    expect(byId(cs, "push").ok).toBe(false);
    expect(failed(cs)).toBe(true);
  });

  it("does not require a push test before the first commit", () => {
    const cs = doctor(ctx({ ...READY, "git rev-parse --verify HEAD": { code: 128 } }));
    expect(byId(cs, "push").required).toBe(false);
    expect(failed(cs)).toBe(false);
  });

  it("treats GitHub API access as optional", () => {
    const cs = doctor(ctx({ ...READY, "gh auth status": { code: 1 } }));
    expect(byId(cs, "github").ok).toBe(false);
    expect(byId(cs, "github").required).toBe(false);
    expect(failed(cs)).toBe(false);
    // a token alone is not proof when gh says it is bad
    const rejected = byId(doctor(ctx({ ...READY, "gh auth status": { code: 1 } }, { ANTHROPIC_API_KEY: "k", GH_TOKEN: "t" })), "github");
    expect(rejected.ok).toBe(false);
    expect(rejected.detail).toContain("rejects the token");
    // without gh installed, a token is all there is
    const noGh = { ...READY } as Record<string, { code?: number; stdout?: string }>;
    delete noGh["gh auth status"];
    expect(byId(doctor(ctx(noGh, { ANTHROPIC_API_KEY: "k", GH_TOKEN: "t" })), "github").ok).toBe(true);
  });

  it("needs Anthropic access: a key, or Claude Code", () => {
    expect(byId(doctor(ctx(READY, {})), "anthropic").ok).toBe(false);
    expect(byId(doctor(ctx({ ...READY, "claude --version": { stdout: "2.1" } }, {})), "anthropic").ok).toBe(true);
  });

  it("rejects old Node", () => {
    expect(byId(doctor({ ...ctx(READY), nodeVersion: "v20.11.0" }), "node").ok).toBe(false);
  });
});

describe("roboto doctor (command)", () => {
  function io(table: Record<string, { code?: number; stdout?: string }>) {
    const out: string[] = [];
    const err: string[] = [];
    const e: Env = {
      stdout: { write: (s) => out.push(s) },
      stderr: { write: (s) => err.push(s) },
      env: { ANTHROPIC_API_KEY: "sk-x" },
      now: () => new Date("2026-11-27T12:00:00Z"),
      exec: machine(table),
      nodeVersion: "v22.1.0",
      home: "/nonexistent-home",
    };
    return { e, out: () => out.join("") };
  }

  it("exits 0 when ready", async () => {
    const h = io(READY);
    expect(await run(["doctor", "/nonexistent-roboto-test"], h.e)).toBe(0);
    expect(h.out()).toContain("Ready: Roboto can commit and push on its own");
  });

  it("exits 1 and prints the fix when something required is missing", async () => {
    const h = io({ ...READY, "git remote get-url origin": { code: 2 } });
    expect(await run(["doctor", "/nonexistent-roboto-test"], h.e)).toBe(1);
    expect(h.out()).toContain("gh repo create");
    expect(h.out()).toContain("1 required check failed");
    // a later run in the same process starts clean
    expect(await run(["doctor", "/nonexistent-roboto-test"], io(READY).e)).toBe(0);
  });
});

describe("doctor with a Codex role", () => {
  const dir = mkdtempSync(join(tmpdir(), "roboto-doc-"));
  writeFileSync(join(dir, "roboto.toml"), '[roles.executor]\nprovider = "codex"\nmodel = "gpt-example"\n');
  const c = (env: NodeJS.ProcessEnv, home = "/nonexistent-home") => ({ ...ctx(READY, env), dir, home });
  it("requires OpenAI access only when a role uses Codex", () => {
    expect(byId(doctor(c({ ANTHROPIC_API_KEY: "k" })), "openai").ok).toBe(false);
    expect(failed(doctor(c({ ANTHROPIC_API_KEY: "k" })))).toBe(true);
    expect(byId(doctor(c({ ANTHROPIC_API_KEY: "k", OPENAI_API_KEY: "o" })), "openai").ok).toBe(true);
    expect(doctor(ctx(READY)).some((x) => x.id === "openai")).toBe(false);
  });
  it("accepts a codex login", () => {
    const home = mkdtempSync(join(tmpdir(), "roboto-home-"));
    mkdirSync(join(home, ".codex"));
    writeFileSync(join(home, ".codex", "auth.json"), "{}");
    expect(byId(doctor(c({ ANTHROPIC_API_KEY: "k" }, home)), "openai").ok).toBe(true);
  });

  it("warns, never fails, about an MCP server with a missing variable", () => {
    const dir = mkdtempSync(join(tmpdir(), "roboto-mcp-"));
    writeFileSync(join(dir, "roboto.toml"), `[[mcp.server]]\nname = "docs"\ntype = "http"\nurl = "https://x.example"\nheaders_env = { Authorization = "DOCS_TOKEN" }\nroles = ["executor"]\n`);
    const c = { ...ctx(READY), dir };
    const bad = doctor(c);
    expect(byId(bad, "mcp:docs")).toMatchObject({ ok: false, required: false, detail: "environment variable DOCS_TOKEN is not set" });
    expect(failed(bad)).toBe(false);
    expect(byId(doctor({ ...c, env: { ANTHROPIC_API_KEY: "k", DOCS_TOKEN: "v" } }), "mcp:docs").ok).toBe(true);
  });
});
