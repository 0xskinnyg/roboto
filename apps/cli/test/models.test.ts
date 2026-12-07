import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "@roboto/shared";
import { run, type Env } from "../src/main.js";
import { UserError, type Out } from "../src/commands.js";
import { inferProvider, parseModelArg, resetModel, setModel, withRole, withoutRole } from "../src/models.js";

function cli(toml = "# my project\npush_after_merge = false\n\n[budget]\ndaily_usd = 3\n") {
  const dir = mkdtempSync(join(tmpdir(), "roboto-models-"));
  writeFileSync(join(dir, "roboto.toml"), toml);
  const out: string[] = [];
  const err: string[] = [];
  const io: Env = { stdout: { write: (s) => out.push(s) }, stderr: { write: (s) => err.push(s) }, env: {}, now: () => new Date("2026-11-27T12:00:00Z") };
  return { dir, go: async (...a: string[]) => ({ code: await run(["--no-spiders", ...a], io), text: () => out.join("") + err.join("") }), toml: () => readFileSync(join(dir, "roboto.toml"), "utf8"), reset: () => (out.length = err.length = 0) };
}

describe("model names", () => {
  it("knows the provider from the name, or asks for it", () => {
    expect(inferProvider("opus")).toBe("claude");
    expect(inferProvider("gpt-5")).toBe("codex");
    expect(inferProvider("o4-mini")).toBe("codex");
    expect(inferProvider("llama")).toBeNull();
    expect(parseModelArg("codex/whatever", {})).toEqual({ provider: "codex", model: "whatever" });
    expect(parseModelArg("llama", { provider: "codex" })).toEqual({ provider: "codex", model: "llama" });
    expect(() => parseModelArg("llama", {})).toThrow(/which provider runs "llama"/);
    expect(() => parseModelArg("opus", { provider: "gemini" })).toThrow(/unknown provider/);
  });
});

describe("editing roboto.toml", () => {
  it("adds a role table and replaces it later, keeping everything else", () => {
    const base = "# keep me\n[budget]\ndaily_usd = 3\n";
    const one = withRole(base, "executor", { provider: "codex", model: "gpt-x", effort: "high" });
    expect(one).toContain("# keep me");
    expect(one).toContain('[roles.executor]\nprovider = "codex"\nmodel = "gpt-x"\neffort = "high"');
    const two = withRole(one, "executor", { provider: "claude", model: "opus" });
    expect(two.match(/\[roles\.executor\]/g)).toHaveLength(1);
    expect(two).not.toContain("gpt-x");
    expect(two).toContain("daily_usd = 3");
  });
  it("removes only the named role", () => {
    const text = '[roles.executor]\nmodel = "a"\n\n[roles.observer]\nmodel = "b"\n\n[budget]\ndaily_usd = 1\n';
    const r = withoutRole(text, "executor");
    expect(r).not.toContain('"a"');
    expect(parseConfig(r).roles.observer?.model).toBe("b");
    expect(parseConfig(r).budget.daily_usd).toBe(1);
  });
  it("keeps the comment above the following table", () => {
    const text = 'push_after_merge = false\n\n[roles.executor]\nmodel = "old"\neffort = "low"\n\n# money limits\n[budget]\ndaily_usd = 1\n';
    const removed = withoutRole(text, "executor");
    expect(removed).toBe("push_after_merge = false\n\n# money limits\n[budget]\ndaily_usd = 1\n");
    expect(parseConfig(removed).budget.daily_usd).toBe(1);
    const replaced = withRole(text, "executor", { provider: "claude", model: "opus" });
    expect(replaced).toContain("# money limits\n[budget]");
    expect(replaced).not.toContain('"old"');
    expect(replaced).not.toContain("effort");
    expect(parseConfig(replaced).roles.executor?.model).toBe("opus");
  });
  it("keeps the comment at the end of the file", () => {
    const text = '[budget]\ndaily_usd = 1\n\n[roles.executor]\nmodel = "old"\n\n# the end\n';
    const removed = withoutRole(text, "executor");
    expect(removed).toBe("[budget]\ndaily_usd = 1\n\n# the end\n");
    expect(parseConfig(removed).roles.executor).toBeUndefined();
    const replaced = withRole(text, "executor", { provider: "claude", model: "opus" });
    expect(replaced).toContain("# the end");
    expect(replaced).not.toContain('"old"');
    expect(parseConfig(replaced).roles.executor?.model).toBe("opus");
  });
  it("keeps an indented table that follows, and adds no leading blank line", () => {
    const text = '[roles.executor]\nmodel = "old"\n\n  # money limits\n  [budget]\ndaily_usd = 1\n';
    const removed = withoutRole(text, "executor");
    expect(removed).toBe("  # money limits\n  [budget]\ndaily_usd = 1\n");
    expect(parseConfig(removed).budget.daily_usd).toBe(1);
  });
  it.each([
    ["spaced", "[ roles.executor ]"],
    ["indented", "  [roles.executor]"],
    ["spaced, indented and commented", "\t[ roles.executor ]  # who writes"],
  ])("sets and resets a %s header", (_, head) => {
    const text = `push_after_merge = false\n\n${head}\nmodel = "old"\n\n# money limits\n[budget]\ndaily_usd = 1\n`;
    const set = withRole(text, "executor", { provider: "claude", model: "opus" });
    expect(set.match(/roles\.executor/g)).toHaveLength(1);
    expect(set).not.toContain('"old"');
    expect(set).toContain("# money limits\n[budget]");
    expect(parseConfig(set).roles.executor?.model).toBe("opus");
    expect(withoutRole(text, "executor")).toBe("push_after_merge = false\n\n# money limits\n[budget]\ndaily_usd = 1\n");
  });
  it("keeps a CRLF file CRLF only", () => {
    const crlf = (s: string) => s.replace(/\n/g, "\r\n");
    const rest = "# money limits\n[budget]\ndaily_usd = 1\n";
    const text = crlf(`push_after_merge = false\n\n[roles.executor]\nmodel = "old"\n\n${rest}`);
    const removed = withoutRole(text, "executor");
    expect(removed).toBe(crlf(`push_after_merge = false\n\n${rest}`));
    const table = 'provider = "claude"\nmodel = "opus"\neffort = "low"\n';
    const set = withRole(text, "executor", { provider: "claude", model: "opus", effort: "low" });
    expect(set).toBe(crlf(`push_after_merge = false\n\n${rest}\n[roles.executor]\n${table}`));
    expect(withoutRole(set, "executor")).toBe(removed);
    expect(parseConfig(set).roles.executor?.model).toBe("opus");
  });
});

describe("roboto models", () => {
  it("shows every role, where its model comes from, and what is missing", async () => {
    const c = cli();
    const r = await c.go("models", "-d", c.dir);
    expect(r.code).toBe(0);
    expect(r.text()).toMatch(/dispatcher\s+claude\s+sonnet\s+medium\s+agents\/dispatcher\.md/);
    expect(r.text()).toContain("roboto models set");
  });

  it("sets one role, and the next command shows it", async () => {
    const c = cli();
    const r = await c.go("models", "set", "executor", "codex/gpt-x", "--effort", "high", "-d", c.dir);
    expect(r.code).toBe(0);
    expect(r.text()).toContain("executor now runs on codex/gpt-x (effort high)");
    expect(r.text()).toMatch(/executor\s+codex\s+gpt-x\s+high\s+roboto\.toml/);
    expect(r.text()).toContain('no price for gpt-x');
    expect(parseConfig(c.toml()).roles.executor).toEqual({ provider: "codex", model: "gpt-x", effort: "high" });
    expect(c.toml()).toContain("# my project");
  });

  it("sets all roles at once, using only the name when it is clear", async () => {
    const c = cli();
    await c.go("models", "set", "all", "opus", "-d", c.dir);
    const roles = parseConfig(c.toml()).roles;
    expect(Object.keys(roles).sort()).toEqual(["dispatcher", "executor", "observer", "planner"]);
    expect(roles.observer).toMatchObject({ provider: "claude", model: "opus" });
  });

  it("resets a role to its agent file", async () => {
    const c = cli();
    await c.go("models", "set", "all", "opus", "-d", c.dir);
    const r = await c.go("models", "reset", "executor", "-d", c.dir);
    expect(r.text()).toContain("back to the agent file");
    expect(parseConfig(c.toml()).roles.executor).toBeUndefined();
    expect(parseConfig(c.toml()).roles.observer?.model).toBe("opus");
  });

  it("names every role, planner included, when the role is unknown", () => {
    const c = cli();
    const before = c.toml();
    const out = { line: () => {} } as unknown as Out;
    for (const fn of [() => setModel(c.dir, "bogus", "opus", {}, {}, out), () => resetModel(c.dir, "bogus", {}, out)]) {
      let err: unknown;
      try {
        fn();
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(UserError);
      for (const w of ["dispatcher", "executor", "observer", "planner", "all"]) expect((err as Error).message).toContain(w);
    }
    expect(c.toml()).toBe(before);
  });

  it("accepts the planner role", async () => {
    const c = cli();
    const r = await c.go("models", "set", "planner", "codex/x", "-d", c.dir);
    expect(r.code).toBe(0);
    expect(c.toml()).toContain("[roles.planner]");
    expect(parseConfig(c.toml()).roles.planner).toEqual({ provider: "codex", model: "x" });
  });

  it("says a refused save was not saved, and leaves the file alone", () => {
    const c = cli();
    const before = c.toml();
    const out = { line: () => {} } as unknown as Out;
    const set = () => setModel(c.dir, "executor", 'claude/a"b', {}, {}, out);
    expect(set).toThrow(UserError);
    expect(set).toThrow(/^not saved: /);
    expect(c.toml()).toBe(before);
  });

  it("explains mistakes in plain words and leaves the file alone", async () => {
    const c = cli();
    const before = c.toml();
    for (const [args, msg] of [
      [["set", "boss", "opus"], 'unknown role "boss"'],
      [["set", "executor", "llama"], 'which provider runs "llama"'],
      [["set", "executor", "opus", "--effort", "extreme"], 'unknown effort "extreme"'],
    ] as const) {
      c.reset();
      const r = await c.go("models", ...args, "-d", c.dir);
      expect(r.code).not.toBe(0);
      expect(r.text()).toContain(msg);
    }
    expect(c.toml()).toBe(before);
  });
});
