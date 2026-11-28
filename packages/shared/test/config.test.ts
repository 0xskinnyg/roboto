import { describe, expect, it } from "vitest";
import { ConfigError, DEFAULT_CONFIG_TOML, parseConfig } from "../src/index.js";

describe("roboto.toml", () => {
  it("the default file is valid", () => {
    const cfg = parseConfig(DEFAULT_CONFIG_TOML);
    expect(cfg.base_branch).toBe("main");
    expect(cfg.step_delay_seconds).toBe(3600);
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
