import { spawn } from "node:child_process";
import type { Message, Notifier } from "@roboto/core";
import { FanOut } from "@roboto/core";
import type { RobotoConfig } from "@roboto/shared";

export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; text(): Promise<string>; json(): Promise<unknown> }>;
/** Runs `command` in a shell with `input` on stdin. Rejects when it fails or takes too long. */
export type ExecFn = (command: string, input: string, env: Record<string, string>) => Promise<void>;

export const DISCORD_API = "https://discord.com/api/v10";
export const discordHeaders = (token?: string): Record<string, string> => ({
  "content-type": "application/json",
  "user-agent": "DiscordBot (https://github.com/0xskinnyg/roboto, 0.0.1)",
  ...(token ? { authorization: `Bot ${token}` } : {}),
});

/** A message that pings nobody, and fits Discord's 2000 characters. */
export const discordBody = (content: string) => {
  let cut = content.slice(0, 1900);
  const last = cut.charCodeAt(cut.length - 1);
  // Do not leave half an emoji: a lone high surrogate becomes an escape Discord may refuse.
  if (cut.length < content.length && last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return JSON.stringify({ content: cut, allowed_mentions: { parse: [] } });
};

const text = (m: Message) => `**${m.title}**\n${m.body}`;

/** Outbound only: needs nothing but a webhook URL. */
export class DiscordWebhook implements Notifier {
  constructor(private readonly url: string, private readonly fetch: Fetch) {}
  async send(m: Message) {
    const r = await this.fetch(this.url, { method: "POST", headers: discordHeaders(), body: discordBody(text(m)) });
    if (!r.ok) throw new Error(`Discord webhook answered ${r.status}`);
  }
}

/** Posts as the bot, to one channel. */
export class DiscordBot implements Notifier {
  constructor(private readonly token: string, private readonly channelId: string, private readonly fetch: Fetch) {}
  async send(m: Message) {
    await this.say(text(m));
  }
  /** Posts `content`; returns the new message's id when Discord gives one. `replyTo` makes it a reply. */
  async say(content: string, replyTo?: string): Promise<string | undefined> {
    const body = replyTo ? JSON.stringify({ ...JSON.parse(discordBody(content)), message_reference: { message_id: replyTo, fail_if_not_exists: false } }) : discordBody(content);
    const r = await this.fetch(`${DISCORD_API}/channels/${this.channelId}/messages`, { method: "POST", headers: discordHeaders(this.token), body });
    if (!r.ok) throw new Error(`Discord answered ${r.status}`);
    const sent = (await r.json().catch(() => undefined)) as { id?: unknown } | undefined;
    return typeof sent?.id === "string" ? sent.id : undefined;
  }
}

/** Hands the message to any program: a script, Hermes, a pager. The message is on stdin; nothing is put on a command line. */
export class ExecChannel implements Notifier {
  constructor(private readonly command: string, private readonly run: ExecFn) {}
  async send(m: Message) {
    await this.run(this.command, `${m.title}\n\n${m.body}\n`, { ROBOTO_EVENT: m.event, ROBOTO_TITLE: m.title, ROBOTO_PROJECT: m.project });
  }
}

export const realExec: ExecFn = (command, input, env) =>
  new Promise((done, fail) => {
    const child = spawn("sh", ["-c", command], { env: { ...process.env, ...env }, stdio: ["pipe", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d) => (err += String(d)));
    const timer = setTimeout(() => (child.kill("SIGKILL"), fail(new Error("notify command timed out after 30s"))), 30_000);
    child.on("error", (e) => (clearTimeout(timer), fail(e)));
    child.on("close", (code) => (clearTimeout(timer), code === 0 ? done() : fail(new Error(`notify command exited ${code}: ${err.trim().slice(0, 200)}`))));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });

export interface ChannelDeps {
  env: NodeJS.ProcessEnv;
  fetch: Fetch;
  exec: ExecFn;
  onError: (e: unknown) => void;
}

/** The channels the config asks for. Null when there are none. A named variable that is not set is skipped, not fatal. */
export function buildNotifier(cfg: RobotoConfig["notify"], d: ChannelDeps): Notifier | null {
  const channels: Notifier[] = [];
  const dc = cfg.discord;
  if (dc) {
    const hook = dc.webhook_env ? d.env[dc.webhook_env] : undefined;
    const token = dc.bot_token_env ? d.env[dc.bot_token_env] : undefined;
    if (hook) channels.push(new DiscordWebhook(hook, d.fetch));
    else if (token && dc.channel_id) channels.push(new DiscordBot(token, dc.channel_id, d.fetch));
  }
  if (cfg.exec) channels.push(new ExecChannel(cfg.exec.command, d.exec));
  return channels.length ? new FanOut(channels, d.onError) : null;
}
