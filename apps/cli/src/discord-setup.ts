import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { writeFileAtomic } from "./store.js";
import { join, resolve } from "node:path";
import { parseConfig } from "@roboto/shared";
import { DISCORD_API, discordHeaders, type Fetch } from "./channels.js";
import { LOCAL_FILE, STATE_DIR, UserError, loadConfig, type Out } from "./commands.js";
import { setTomlValue } from "./config-cmd.js";
import { HELP } from "./control.js";
import { saveSecret, loadSecrets } from "./secrets.js";

/** What the wizard needs from a person. The terminal one hides secrets; tests answer from a script. */
export interface Prompter {
  secret(question: string): Promise<string>;
  /** Returns the index of the chosen option. */
  choose(question: string, options: readonly string[]): Promise<number>;
}

export interface SetupDeps {
  dir: string;
  home: string;
  fetch: Fetch;
  sleep: (ms: number) => Promise<void>;
  random: () => number;
  env: NodeJS.ProcessEnv;
  prompt: Prompter;
  out: Out;
  /** Skip the questions that have an answer already. */
  token?: string;
  channel?: string;
  /** Ask for a token even if one is saved. */
  newToken?: boolean;
}

/** View Channel, Send Messages, Read Message History: nothing more. */
export const INVITE_PERMISSIONS = 1024 + 2048 + 65536;
export const inviteUrl = (clientId: string) => `https://discord.com/oauth2/authorize?client_id=${clientId}&scope=bot&permissions=${INVITE_PERMISSIONS}`;
const MESSAGE_CONTENT = 2 ** 18 + 2 ** 19; // enabled, or enabled for a small bot
const TOKEN_ENV = "ROBOTO_DISCORD_TOKEN";

class Api {
  constructor(private readonly token: string, private readonly fetch: Fetch) {}
  /** Never puts the token, or the response body, in an error. */
  async call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
    const r = await this.fetch(`${DISCORD_API}${path}`, { method, headers: discordHeaders(this.token), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!r.ok) throw new UserError(r.status === 401 ? "Discord does not accept that token." : r.status === 403 ? `Discord says the bot may not do that (${method} ${path.split("?")[0]}). Check its permissions in the channel.` : `Discord answered ${r.status} (${method} ${path.split("?")[0]}).`);
    return (await r.json()) as T;
  }
}

interface Me { id: string; username: string }
interface Guild { id: string; name: string }
interface Chan { id: string; name: string; type: number }
interface Msg { id: string; content: string; author: { id: string; bot?: boolean; username: string } }

/** A 6 digit code, never starting with 0, from the injected random. */
export const pairingCode = (random: () => number): string => String(100000 + Math.floor(random() * 900000));

/**
 * Sets the discord table in `.roboto/local.toml`, which stays on this machine: channel and owner ids do not belong in git,
 * and a repository with a changed roboto.toml is not a clean clone. Refuses to leave settings that do not load.
 */
export function writeDiscordConfig(dir: string, values: { bot_token_env: string; channel_id?: string; allowed_user_ids: string[] }): void {
  const root = resolve(dir);
  const toml = join(root, "roboto.toml");
  if (!existsSync(toml)) throw new UserError(`No roboto.toml in ${root}. Run \`roboto init\` there first.`);
  const file = join(root, STATE_DIR, LOCAL_FILE);
  const before = existsSync(file) ? readFileSync(file, "utf8") : "";
  let t = before;
  t = setTomlValue(t, "notify.discord.bot_token_env", JSON.stringify(values.bot_token_env));
  if (values.channel_id) t = setTomlValue(t, "notify.discord.channel_id", JSON.stringify(values.channel_id));
  t = setTomlValue(t, "notify.discord.allowed_user_ids", `[${values.allowed_user_ids.map((x) => JSON.stringify(x)).join(", ")}]`);
  try {
    parseConfig(readFileSync(toml, "utf8"), t);
  } catch (e) {
    throw new UserError(`I could not write the Discord settings without breaking the configuration (${e instanceof Error ? e.message : String(e)}). Nothing was changed.`);
  }
  mkdirSync(join(root, STATE_DIR), { recursive: true });
  writeFileAtomic(file, t.replace(/^\n+/, ""));
}

export async function discordSetup(d: SetupDeps): Promise<void> {
  const say = (s = "") => d.out.line(s);
  const dir = resolve(d.dir);
  loadConfig(dir); // fails early, in words, when this is not a Roboto project

  say("Connect Roboto to Discord. Your token is kept in a private file, never in the repository.\n");
  say("1. https://discord.com/developers/applications → New Application → Bot → Reset Token.");
  say("   On the same Bot page turn on MESSAGE CONTENT INTENT. Roboto cannot read commands without it.\n");
  const savedName = loadConfig(dir).notify.discord?.bot_token_env ?? TOKEN_ENV;
  const saved = d.newToken ? undefined : loadSecrets(d.home)[savedName];
  if (saved && !d.token) say("Using the token saved on this machine (`--new-token` to enter another).");
  const token = (d.token ?? saved ?? (await d.prompt.secret("Paste the bot token (it will not be shown): "))).trim();
  if (!token) throw new UserError("No token given.");
  const api = new Api(token, d.fetch);
  const me = await api.call<Me>("/users/@me");
  say(`✓ the token works: bot "${me.username}".`);

  for (let tries = 0; ; tries++) {
    const app = await api.call<{ flags?: number }>("/applications/@me");
    if ((app.flags ?? 0) & MESSAGE_CONTENT) {
      say("✓ Message Content Intent is on.");
      break;
    }
    if (tries >= 3) throw new UserError("Message Content Intent is still off. Turn it on (Bot page), then run this again.");
    say("✗ Message Content Intent is off. Turn it on in the Developer Portal → Bot, then choose \"Check again\".");
    await d.prompt.choose("Message Content Intent", ["Check again"]);
  }

  let channel = d.channel;
  if (!channel) {
    let guilds = await api.call<Guild[]>("/users/@me/guilds");
    if (guilds.length === 0) {
      say(`\n2. Add the bot to your server (it asks only for View Channel, Send Messages and Read Message History):\n   ${inviteUrl(me.id)}\n   Waiting for it to join…`);
      for (let i = 0; i < 60 && guilds.length === 0; i++) {
        await d.sleep(3000);
        guilds = await api.call<Guild[]>("/users/@me/guilds");
      }
      if (guilds.length === 0) throw new UserError("The bot did not join a server in 3 minutes. Run this again after adding it.");
    }
    const guild = guilds.length === 1 ? guilds[0]! : guilds[await d.prompt.choose("Which server?", guilds.map((g) => g.name))]!;
    say(`✓ server: ${guild.name}`);
    const chans = (await api.call<Chan[]>(`/guilds/${guild.id}/channels`)).filter((c) => c.type === 0);
    if (chans.length === 0) throw new UserError("That server has no text channels the bot can see.");
    channel = chans[await d.prompt.choose("Which channel should Roboto use? (Make it private: anyone in it can read what Roboto says.)", chans.map((c) => `#${c.name}`))]!.id;
  }

  // Pairing: whoever can write in the channel and repeats the code is the owner. No ids to look up, nothing to copy.
  const code = pairingCode(d.random);
  const asked = await api.call<Msg>(`/channels/${channel}/messages`, "POST", { content: `Roboto pairing. To make you the owner, write exactly: !pair ${code}  (valid 5 minutes)`, allowed_mentions: { parse: [] } });
  say(`\n3. In Discord, write this in the channel:  !pair ${code}`);
  let owner: Msg["author"] | null = null;
  for (let i = 0; i < 100 && !owner; i++) {
    await d.sleep(3000);
    const msgs = await api.call<Msg[]>(`/channels/${channel}/messages?after=${asked.id}&limit=50`);
    owner = msgs.find((m) => !m.author.bot && m.content.trim() === `!pair ${code}`)?.author ?? null;
  }
  if (!owner) throw new UserError("Nobody paired in 5 minutes. Run this again.");
  say(`✓ paired with ${owner.username}.`);

  const cfg = loadConfig(dir);
  const existing = cfg.notify.discord?.allowed_user_ids ?? [];
  const tokenEnv = cfg.notify.discord?.bot_token_env ?? TOKEN_ENV;
  saveSecret(d.home, tokenEnv, token);
  writeDiscordConfig(dir, { bot_token_env: tokenEnv, channel_id: channel, allowed_user_ids: [...new Set([...existing, owner.id])] });
  await api.call(`/channels/${channel}/messages`, "POST", { content: `✅ Roboto is connected to this channel. You are the owner.\n${HELP}`, allowed_mentions: { parse: [] } });
  say(`✓ saved. Token: ${join(d.home, "secrets.env")} (only you can read it). Settings: ${join(dir, STATE_DIR, LOCAL_FILE)}, which git never sees.`);
  say("Roboto picks this up the next time it starts (`roboto stop` then `roboto start`).");
}

export function discordStatus(dir: string, home: string, env: NodeJS.ProcessEnv, out: Out): void {
  const dc = loadConfig(resolve(dir)).notify.discord;
  if (!dc) return out.line("Discord is not set up. Run `roboto discord setup`.");
  const tokenName = dc.bot_token_env;
  const have = tokenName ? Boolean(env[tokenName] || loadSecrets(home)[tokenName]) : false;
  out.line(`channel      ${dc.channel_id ?? "(none)"}`);
  out.line(`token        ${tokenName ? `${tokenName}: ${have ? "found" : "NOT FOUND"}` : "(none; outbound webhook only)"}`);
  out.line(`owners       ${dc.allowed_user_ids.length ? `${dc.allowed_user_ids.length} paired` : "none, so commands are off"}`);
}

/** Turns commands off and forgets the token. The channel setting stays, so setup can be run again. */
export function discordRemove(dir: string, home: string, out: Out): void {
  const cfg = loadConfig(resolve(dir));
  const dc = cfg.notify.discord;
  if (!dc) return out.line("Discord is not set up.");
  if (dc.bot_token_env) saveSecret(home, dc.bot_token_env, null);
  writeDiscordConfig(dir, { bot_token_env: dc.bot_token_env ?? TOKEN_ENV, ...(dc.channel_id ? { channel_id: dc.channel_id } : {}), allowed_user_ids: [] });
  out.line("Discord commands are off and the token is removed. Reset the token in the Developer Portal if it may have been seen by anyone else.");
}
