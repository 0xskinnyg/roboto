import { describe, expect, it } from "vitest";
import { ConfigError, DEFAULT_CONFIG_TOML, parseConfig } from "../src/index.js";

describe("roboto.toml", () => {
  it("the default file is valid", () => {
    const cfg = parseConfig(DEFAULT_CONFIG_TOML);
    expect(cfg.base_branch).toBe("main");
    expect(cfg.step_delay_seconds).toBe(0);
    expect(cfg.budget.daily_usd).toBe(5);
    expect(cfg.checks.commands).toEqual([]);
  });

  it("fills in defaults for an empty file", () => {
    const cfg = parseConfig("");
    expect(cfg.max_review_rounds).toBe(3);
    expect(cfg.push_after_merge).toBe(true);
    expect(cfg.step_timeout_minutes).toBe(30);
    expect(cfg.budget.global_daily_usd).toBe(8);
  });

  it("ask_timeout_minutes defaults to 60 and rejects bad values", () => {
    expect(parseConfig(DEFAULT_CONFIG_TOML).ask_timeout_minutes).toBe(60);
    expect(parseConfig("ask_timeout_minutes = 5\n").ask_timeout_minutes).toBe(5);
    expect(() => parseConfig("ask_timeout_minutes = 0\n")).toThrow(ConfigError);
    expect(() => parseConfig("ask_timeout_minutes = \"x\"\n")).toThrow(ConfigError);
  });

  it("reads the checks and budget", () => {
    const cfg = parseConfig('[budget]\ndaily_usd = 2.5\n[checks]\ncommands = ["pnpm test"]');
    expect(cfg.budget.daily_usd).toBe(2.5);
    expect(cfg.checks.commands).toEqual(["pnpm test"]);
  });

  it("names the bad key, and refuses unknown ones", () => {
    expect(() => parseConfig("max_review_rounds = 0")).toThrow(/max_review_rounds/);
    expect(() => parseConfig("typo_key = 1")).toThrow(ConfigError);
    expect(() => parseConfig("this is not toml")).toThrow(/not valid TOML/);
  });
});

describe("mcp_serve", () => {
  it("is off by default and can be enabled", () => {
    expect(parseConfig("").mcp_serve.enabled).toBe(false);
    expect(parseConfig("[mcp_serve]\nenabled = true\n").mcp_serve.enabled).toBe(true);
    expect(() => parseConfig("[mcp_serve]\nport = 1\n")).toThrow(ConfigError);
  });
});

describe("local settings", () => {
  const base = 'push_after_merge = false\n[guard]\nprotected = ["SPEC.md"]\n[notify.discord]\nbot_token_env = "T"\nallowed_user_ids = ["1"]\n';
  it("add notify settings on top of the repository's, key by key", () => {
    const c = parseConfig(base, '[notify.discord]\nchannel_id = "c1"\nallowed_user_ids = ["1", "2"]\n');
    expect(c.notify.discord).toMatchObject({ bot_token_env: "T", channel_id: "c1", allowed_user_ids: ["1", "2"] });
    expect(c.guard.protected).toEqual(["SPEC.md"]);
  });
  it("can only set notify and budget: a local file never loosens a guard or a delay", () => {
    expect(() => parseConfig(base, "[guard]\nprotected = []\n")).toThrow(/may only set .*not: guard/);
    expect(() => parseConfig(base, "base_branch = \"x\"\n")).toThrow(/not: base_branch/);
    const paced = parseConfig(base, "step_delay_seconds = 5\ntick_seconds = 0\n"); // pacing belongs to the machine
    expect(paced.step_delay_seconds).toBe(5);
    expect(paced.tick_seconds).toBe(0);
  });
  it("budget.enforce = false turns every spending cap off, from the local file", () => {
    const c = parseConfig(base, "[budget]\nenforce = false\n");
    expect(c.budget.daily_usd).toBe(Infinity);
    expect(c.budget.global_daily_usd).toBe(Infinity);
    expect(parseConfig(base).budget.daily_usd).toBeLessThan(Infinity);
    expect(parseConfig(base, "[budget]\ndaily_usd = 12\n").budget.daily_usd).toBe(12);
  });
  it("names the file when it is not valid, and ignores an empty one", () => {
    expect(() => parseConfig(base, "[notify")).toThrow(/local\.toml is not valid TOML/);
    expect(parseConfig(base, "  \n").notify.discord?.allowed_user_ids).toEqual(["1"]);
    expect(parseConfig(base).notify.discord?.allowed_user_ids).toEqual(["1"]);
  });
});

describe("[[mcp.server]]", () => {
  const ok = `[[mcp.server]]\nname = "docs"\ntype = "http"\nurl = "https://x.example"\nheaders_env = { Authorization = "T" }\nroles = ["executor"]\n`;
  it("parses http and stdio servers, with defaults", () => {
    const c = parseConfig(`${ok}\n[[mcp.server]]\nname = "l"\ntype = "stdio"\ncommand = "npx"\n`);
    expect(c.mcp.server[0]).toMatchObject({ name: "docs", tools: [], roles: ["executor"] });
    expect(c.mcp.server[1]).toMatchObject({ name: "l", args: [], roles: [] });
    expect(parseConfig("").mcp.server).toEqual([]);
  });
  it("rejects the wrong fields for the type", () => {
    expect(() => parseConfig(`[[mcp.server]]\nname = "a"\ntype = "http"\ncommand = "x"\n`)).toThrow(/needs a url/);
    expect(() => parseConfig(`[[mcp.server]]\nname = "a"\ntype = "stdio"\nurl = "https://x.example"\n`)).toThrow(/needs a command/);
    expect(() => parseConfig(`[[mcp.server]]\nname = "a"\ntype = "stdio"\ncommand = "x"\nheaders_env = { A = "B" }\n`)).toThrow(/no headers/);
  });
});
