import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/commands.js";
import type { Fetch } from "../src/channels.js";
import { discordRemove, discordSetup, discordStatus, inviteUrl, pairingCode, type Prompter, type SetupDeps } from "../src/discord-setup.js";
import { terminalPrompter } from "../src/prompt.js";
import { loadSecrets, saveSecret, withSecrets } from "../src/secrets.js";

const TOKEN = "MTIzNDU2.abcdef.SECRET-token-value";

interface Opts { guilds?: { id: string; name: string }[]; flags?: number[]; badToken?: boolean; pair?: "ok" | "never" | "wrong" | "bot"; }

/** A tiny Discord. Records every call. */
function discord(o: Opts = {}) {
  const calls: { method: string; path: string; body?: string }[] = [];
  const posted: string[] = [];
  let flagsAt = 0;
  let code = "";
  const fetch: Fetch = async (url, init) => {
    const path = url.replace("https://discord.com/api/v10", "");
    calls.push({ method: init.method, path, body: init.body });
    const ok = (v: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify(v), json: async () => v });
    const no = (status: number) => ({ ok: false, status, text: async () => "secret body", json: async () => ({}) });
    if (o.badToken) return no(401);
    if (path === "/users/@me") return ok({ id: "999", username: "roboto-bot" });
    if (path === "/applications/@me") return ok({ flags: (o.flags ?? [1 << 18])[Math.min(flagsAt++, (o.flags ?? [1]).length - 1)] });
    if (path === "/users/@me/guilds") return ok(o.guilds ?? [{ id: "g1", name: "My Server" }]);
    if (path === "/guilds/g1/channels") return ok([{ id: "c0", name: "voice", type: 2 }, { id: "c1", name: "roboto", type: 0 }, { id: "c2", name: "general", type: 0 }]);
    if (init.method === "POST" && path.endsWith("/messages")) {
      const content = (JSON.parse(init.body!) as { content: string }).content;
      posted.push(content);
      code = /!pair (\d{6})/.exec(content)?.[1] ?? code;
      return ok({ id: "m1", content, author: { id: "999", bot: true, username: "roboto-bot" } });
    }
    if (path.includes("/messages?after=")) {
      const who = { id: "42", username: "ricardo" };
      if (o.pair === "never") return ok([]);
      if (o.pair === "wrong") return ok([{ id: "m2", content: "!pair 000000", author: who }]);
      if (o.pair === "bot") return ok([{ id: "m2", content: `!pair ${code}`, author: { ...who, bot: true } }]);
      return ok([{ id: "m2", content: "hello", author: { id: "7", username: "other" } }, { id: "m3", content: `!pair ${code}`, author: who }]);
    }
    return no(404);
  };
  return { fetch, calls, posted };
}

const scripted = (choices: number[] = [0, 0], secret = TOKEN): Prompter => {
  const c = [...choices];
  return { secret: async () => secret, choose: async () => c.shift() ?? 0 };
};

function setup(o: Opts = {}, extra: Partial<SetupDeps> = {}, toml = "push_after_merge = false\n# keep me\n") {
  const dir = mkdtempSync(join(tmpdir(), "roboto-dc-"));
  const home = mkdtempSync(join(tmpdir(), "roboto-home-"));
  writeFileSync(join(dir, "roboto.toml"), toml);
  const d = discord(o);
  const lines: string[] = [];
  const deps: SetupDeps = { dir, home, fetch: d.fetch, sleep: async () => {}, random: () => 0.123456, env: {}, prompt: scripted(), out: { line: (s = "") => void lines.push(s) }, ...extra };
  return { deps, dir, home, d, text: () => lines.join("\n"), toml: () => readFileSync(join(dir, "roboto.toml"), "utf8"), cfg: () => loadConfig(dir), local: () => { try { return readFileSync(join(dir, ".roboto", "local.toml"), "utf8"); } catch { return ""; } } };
}

describe("discord setup", () => {
  it("connects in one go: checks the token, picks the channel, pairs the owner, keeps the token private", async () => {
    const s = setup();
    await discordSetup(s.deps);
    const dc = s.cfg().notify.discord!;
    expect(dc).toMatchObject({ bot_token_env: "ROBOTO_DISCORD_TOKEN", channel_id: "c1", allowed_user_ids: ["42"] });
    // The repository's own file is untouched; the settings live in .roboto/local.toml, which git never sees.
    expect(s.toml()).toBe("push_after_merge = false\n# keep me\n");
    expect(s.local()).toContain('channel_id = "c1"');
    expect(s.local()).not.toContain(TOKEN);
    expect(loadSecrets(s.home)).toEqual({ ROBOTO_DISCORD_TOKEN: TOKEN });
    expect(statSync(join(s.home, "secrets.env")).mode & 0o777).toBe(0o600);
    expect(statSync(s.home).mode & 0o777).toBe(0o700);
    expect(s.text()).not.toContain(TOKEN);
    expect(s.d.posted[0]).toContain("!pair 211110");
    expect(s.d.posted.at(-1)).toContain("connected");
    expect(s.d.posted.at(-1)).toContain("!ask");
  });

  it("asks only for permission to read, write and read history, and pings nobody", async () => {
    expect(inviteUrl("999")).toBe("https://discord.com/oauth2/authorize?client_id=999&scope=bot&permissions=68608");
    const s = setup();
    await discordSetup(s.deps);
    for (const c of s.d.calls.filter((c) => c.method === "POST")) expect(JSON.parse(c.body!).allowed_mentions).toEqual({ parse: [] });
  });

  it("a wrong token changes nothing and does not echo anything", async () => {
    const s = setup({ badToken: true });
    await expect(discordSetup(s.deps)).rejects.toThrow("does not accept that token");
    expect(s.local()).toBe("");
    expect(loadSecrets(s.home)).toEqual({});
  });

  it("waits for the intent to be turned on, and gives up with a clear message", async () => {
    const ok = setup({ flags: [0, 0, 1 << 18] });
    await discordSetup(ok.deps);
    expect(ok.text()).toContain("Message Content Intent is off");
    const bad = setup({ flags: [0] });
    await expect(discordSetup(bad.deps)).rejects.toThrow("still off");
    expect(bad.toml()).toBe("push_after_merge = false\n# keep me\n");
  });

  it("accepts the 'limited' intent that small bots get", async () => {
    await discordSetup(setup({ flags: [1 << 19] }).deps);
  });

  it("only the exact code from a person pairs: wrong codes and bots do not, and it times out", async () => {
    for (const pair of ["wrong", "bot", "never"] as const) {
      const s = setup({ pair });
      await expect(discordSetup(s.deps)).rejects.toThrow("Nobody paired");
      expect(s.local()).toBe("");
      expect(loadSecrets(s.home)).toEqual({});
    }
  });

  it("waits for the bot to be added to a server, and says where to add it", async () => {
    const s = setup({ guilds: [] }, { sleep: async () => {} });
    await expect(discordSetup(s.deps)).rejects.toThrow("did not join");
    expect(s.text()).toContain("client_id=999");
  });

  it("with several servers it asks which; with --channel it asks nothing", async () => {
    const s = setup({ guilds: [{ id: "g1", name: "A" }, { id: "g2", name: "B" }] });
    await discordSetup(s.deps);
    expect(s.text()).toContain("server: A");
    const t = setup({}, { channel: "c9", prompt: { secret: async () => TOKEN, choose: async () => { throw new Error("should not ask"); } } });
    await discordSetup(t.deps);
    expect(t.cfg().notify.discord!.channel_id).toBe("c9");
    expect(t.d.calls.some((c) => c.path.includes("/guilds/"))).toBe(false);
  });

  it("adds an owner without removing the others, and reuses the token name already in the config", async () => {
    const s = setup({}, {}, '[notify.discord]\nbot_token_env = "MY_TOKEN"\nallowed_user_ids = ["1"]\n');
    await discordSetup(s.deps);
    expect(s.cfg().notify.discord).toMatchObject({ bot_token_env: "MY_TOKEN", allowed_user_ids: ["1", "42"] });
    expect(loadSecrets(s.home)).toEqual({ MY_TOKEN: TOKEN });
  });

  it("does not run outside a Roboto project", async () => {
    const s = setup();
    writeFileSync(join(s.dir, "roboto.toml"), "this is = not [valid");
    await expect(discordSetup(s.deps)).rejects.toThrow();
    expect(loadSecrets(s.home)).toEqual({});
  });
});

describe("saved token", () => {
  it("is reused without asking, unless a new one is asked for", async () => {
    const s = setup({}, { prompt: { secret: async () => { throw new Error("should not ask"); }, choose: async () => 0 } });
    saveSecret(s.home, "ROBOTO_DISCORD_TOKEN", TOKEN);
    await discordSetup(s.deps);
    expect(s.text()).toContain("Using the token saved");
    const t = setup({}, { newToken: true, prompt: scripted([0, 0], "OTHER.token.value") });
    saveSecret(t.home, "ROBOTO_DISCORD_TOKEN", TOKEN);
    await discordSetup(t.deps);
    expect(loadSecrets(t.home).ROBOTO_DISCORD_TOKEN).toBe("OTHER.token.value");
  });
});

describe("pairing code", () => {
  it("is six digits and never starts with 0", () => {
    expect(pairingCode(() => 0)).toBe("100000");
    expect(pairingCode(() => 0.999999)).toBe("999999");
  });
});

describe("secrets", () => {
  it("withSecrets lets the real environment win", () => {
    const h = mkdtempSync(join(tmpdir(), "roboto-s-"));
    saveSecret(h, "A_KEY", "file");
    saveSecret(h, "B_KEY", "file");
    expect(withSecrets({ A_KEY: "env" }, h)).toMatchObject({ A_KEY: "env", B_KEY: "file" });
  });
  it("removes a secret, and refuses odd names or line breaks", () => {
    const h = mkdtempSync(join(tmpdir(), "roboto-s-"));
    saveSecret(h, "A_KEY", "x");
    saveSecret(h, "A_KEY", null);
    expect(loadSecrets(h)).toEqual({});
    expect(() => saveSecret(h, "bad name", "x")).toThrow();
    expect(() => saveSecret(h, "A_KEY", "a\nB=c")).toThrow();
  });
});

describe("discord status and remove", () => {
  it("status says what is set without printing the token; remove turns commands off and forgets it", async () => {
    const s = setup();
    await discordSetup(s.deps);
    const lines: string[] = [];
    const out = { line: (x = "") => void lines.push(x) };
    discordStatus(s.dir, s.home, {}, out);
    expect(lines.join("\n")).toMatch(/channel\s+c1/);
    expect(lines.join("\n")).toContain("found");
    expect(lines.join("\n")).toContain("1 paired");
    expect(lines.join("\n")).not.toContain(TOKEN);
    discordRemove(s.dir, s.home, out);
    expect(loadSecrets(s.home)).toEqual({});
    expect(s.cfg().notify.discord!.allowed_user_ids).toEqual([]);
    lines.length = 0;
    discordStatus(s.dir, s.home, {}, out);
    expect(lines.join("\n")).toContain("NOT FOUND");
  });
});

describe("terminal prompter", () => {
  it("does not echo a secret, and asks again on a bad number", async () => {
    const input = new PassThrough();
    const shown: string[] = [];
    const p = terminalPrompter(input, (s) => void shown.push(s));
    const secret = p.secret("token: ");
    input.write("hunter2\n");
    expect(await secret).toBe("hunter2");
    expect(shown.join("")).not.toContain("hunter2");
    const choice = p.choose("Pick", ["a", "b"]);
    input.write("9\n");
    await new Promise((r) => setTimeout(r, 10));
    input.write("2\n");
    expect(await choice).toBe(1);
    expect(shown.join("")).toContain("Type one of the numbers");
  });
});

describe("roboto discord setup, through the CLI", () => {
  it("is wired up: asks, pairs, saves under ROBOTO_HOME, and a run would see the token", async () => {
    const { run } = await import("../src/main.js");
    const s = setup();
    const out: string[] = [];
    const code = await run(["--no-spiders", "discord", "setup", s.dir], {
      stdout: { write: (x) => void out.push(x) }, stderr: { write: (x) => void out.push(x) },
      env: { ROBOTO_HOME: s.home }, now: () => new Date("2026-11-28T12:00:00Z"),
      fetch: s.d.fetch, prompt: scripted(), random: () => 0.5, sleep: async () => {},
    });
    expect(code).toBe(0);
    expect(out.join("")).toContain("paired with ricardo");
    expect(out.join("")).not.toContain(TOKEN);
    expect(withSecrets({}, s.home).ROBOTO_DISCORD_TOKEN).toBe(TOKEN);
    expect(s.cfg().notify.discord!.allowed_user_ids).toEqual(["42"]);
  });
});
