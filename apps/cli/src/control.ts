import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { writeFileAtomic } from "./store.js";
import { dirname, join, resolve } from "node:path";
import { formatDiscordDecision, parseBacklog, ready } from "@roboto/core";
import { DISCORD_API, DiscordBot, discordHeaders, type Fetch } from "./channels.js";
import { STATE_DIR, loadConfig } from "./commands.js";
import { status } from "./status.js";
import { appendInbox } from "./inbox.js";
import { pause, resume } from "./pause.js";
import { answerDecision, followUp, listAll, listOpen, readDecision, saveDecision } from "./decisions.js";

export const HELP = [
  "`!status`  budget, last step, roles",
  "`!tasks`  what is open and what needs you",
  "`!ask <text>`  add a task; Roboto takes it before its next run",
  "`!reopen <KEY>`  open a task again and forget its old notes",
  "`!pause` / `!resume`  stop or continue starting new runs",
].join("\n");

export interface ControlDeps {
  dir: string;
  now: () => Date;
}

function readTasks(dir: string) {
  const cfg = loadConfig(dir);
  const file = join(resolve(dir), cfg.backlog);
  return parseBacklog(existsSync(file) ? readFileSync(file, "utf8") : "");
}

/** What a command does, as text. Pure over the project folder: no network. */
export function handleCommand(line: string, d: ControlDeps): string | null {
  const m = /^!(\w+)\s*([\s\S]*)$/.exec(line.trim());
  if (!m) return null; // ordinary chat is ignored
  const arg = m[2]!.trim();
  switch (m[1]!.toLowerCase()) {
    case "help":
      return HELP;
    case "status": {
      const lines: string[] = [];
      status(d.dir, d.now(), { line: (s = "") => void lines.push(s) });
      return "```\n" + lines.join("\n") + "\n```";
    }
    case "tasks": {
      const tasks = readTasks(d.dir);
      const next = ready(tasks).slice(0, 8).map((t) => `• ${t.key} ${t.title}`.trimEnd());
      const human = tasks.filter((t) => t.status === "human").map((t) => `• ${t.key} ${t.title}`.trimEnd());
      return [`${tasks.filter((t) => t.status === "open").length} open, ${tasks.filter((t) => t.status === "done").length} done, ${human.length} need you`, next.length ? "Next:\n" + next.join("\n") : "Nothing is ready.", human.length ? "Needs you:\n" + human.join("\n") : ""].filter(Boolean).join("\n");
    }
    case "pause":
      pause(d.dir, { line: () => {} });
      return "Paused. No new run starts until `!resume`.";
    case "resume":
      resume(d.dir, { line: () => {} });
      return "Resumed.";
    case "ask":
      if (!arg) return "Say what to do: `!ask <text>`";
      appendInbox(d.dir, arg);
      return "Queued. It becomes a task at the top of the backlog before the next run.";
    case "reopen": {
      if (!/^[\w.-]+$/.test(arg)) return "Name one task: `!reopen S2`";
      const keys = readTasks(d.dir).map((t) => t.key);
      if (!keys.includes(arg)) {
        const close = keys.filter((k) => k.toLowerCase() === arg.toLowerCase()).map((k) => `\`${k}\``);
        return `There is no task ${arg}. Nothing was queued.${close.length ? ` Did you mean ${close.join(" or ")}?` : ""}`;
      }
      appendInbox(d.dir, `@reopen ${arg}`);
      return `Queued: ${arg} opens again before the next run.`;
    }
    default:
      return `I do not know \`!${m[1]}\`. Try \`!help\`.`;
  }
}

/** Cuts a long reply at a line boundary and says how many lines were left out. `fenced` keeps the code block closed. */
export function fitReply(reply: string, fenced: boolean, limit = 1900): string {
  if (reply.length <= limit) return reply;
  const all = reply.split("\n");
  const lines = fenced ? all.slice(1, -1) : all;
  const [open, close] = fenced ? ["```\n", "\n```"] : ["", ""];
  const note = (n: number) => `… ${n} more line${n === 1 ? "" : "s"}`;
  // Room for kept lines, each with its newline. The note is reserved at its longest.
  let room = limit - open.length - close.length - note(lines.length).length;
  let kept = 0;
  while (kept < lines.length && lines[kept]!.length + 1 <= room) room -= lines[kept++]!.length + 1;
  return open + [...lines.slice(0, kept), note(lines.length - kept)].join("\n") + close;
}

/** The confirmation of an answer. Only the answer is cut when too long, so the follow-up always arrives. */
function answeredReply(id: string, answer: string, after: string, limit = 1900): string {
  const head = `Answered ${id}: `;
  const room = limit - head.length - after.length - 1;
  // The cut never leaves half an emoji.
  const shown = answer.length <= room ? answer : `${answer.slice(0, room - 1).replace(/[\uD800-\uDBFF]$/, "")}…`;
  return `${head}${shown}\n${after}`;
}

export interface DiscordMessage {
  id: string;
  content: string;
  author: { id: string; bot?: boolean };
  /** Set when the message is a reply. */
  message_reference?: { message_id?: string };
}

export interface PollDeps extends ControlDeps {
  fetch: Fetch;
  token: string;
  channelId: string;
  /** Only these people may command Roboto. */
  allowed: ReadonlySet<string>;
  onError: (e: unknown) => void;
  /** One line per Discord message handled, for `run.log`. Never the text of a message. */
  log?: (line: string) => void;
}

const cursorFile = (dir: string) => join(resolve(dir), STATE_DIR, "discord-cursor");
const newer = (a: string, b: string) => BigInt(a) > BigInt(b);

/** One poll: read what was said since last time, run commands from allowed people, reply. Returns how many commands ran. */
export async function pollOnce(d: PollDeps): Promise<number> {
  const get = async (query: string): Promise<DiscordMessage[]> => {
    const r = await d.fetch(`${DISCORD_API}/channels/${d.channelId}/messages?${query}`, { method: "GET", headers: discordHeaders(d.token) });
    if (!r.ok) throw new Error(`Discord answered ${r.status} reading the channel`);
    const body = await r.json();
    if (!Array.isArray(body)) throw new Error("Discord answered with something other than a list of messages");
    return body as DiscordMessage[];
  };
  const bot = new DiscordBot(d.token, d.channelId, d.fetch);
  // Each open decision is posted once; its message id is kept so a reply to it can be matched.
  for (const { id: decisionId } of listOpen(d.dir)) {
    // Read again: it may have been answered while an earlier one was being posted.
    const dec = readDecision(d.dir, decisionId);
    if (!dec || dec.status !== "open" || dec.discordMessageId) continue;
    try {
      const id = await bot.say(formatDiscordDecision(dec));
      // And again: add the id to what is stored now, so an answer given during the post survives. A file that is gone stays gone.
      const stored = id ? readDecision(d.dir, decisionId) : undefined;
      if (id && stored) saveDecision(d.dir, { ...stored, discordMessageId: id });
      d.log?.("discord: posted a decision");
    } catch (e) {
      d.onError(e);
    }
  }
  const file = cursorFile(d.dir);
  mkdirSync(dirname(file), { recursive: true });

  if (!existsSync(file)) {
    // First poll: what was said before Roboto listened is history, not orders.
    const latest = await get("limit=1");
    writeFileAtomic(file, latest[0]?.id ?? "0");
    return 0;
  }
  const cursor = readFileSync(file, "utf8").trim() || "0";
  const fresh = (await get(`after=${cursor}&limit=50`)).sort((a, b) => (newer(a.id, b.id) ? 1 : -1));
  let ran = 0;
  for (const msg of fresh) {
    // At most once: the cursor moves before the command runs, so a crash never repeats `!pause` or `!ask`.
    writeFileAtomic(file, msg.id);
    if (msg.author.bot) continue;
    const allowed = d.allowed.has(msg.author.id);
    const isCommand = /^!\w+/.test(msg.content.trim());
    d.log?.(`discord: message from ${msg.author.id}, ${msg.content.length} characters, ${allowed ? "allowed" : "NOT in allowed_user_ids, ignored"}, ${isCommand ? "a command" : msg.content.length === 0 ? "EMPTY (is Message Content Intent on?)" : "not a command"}`);
    if (!allowed) continue;
    let reply: string | null;
    const target = msg.message_reference?.message_id;
    const asked = target ? listAll(d.dir).find((x) => x.discordMessageId === target) : undefined;
    try {
      if (asked && !isCommand) {
        // A reply to a posted decision answers it, unless it is a `!command`, which runs as usual. A second answer changes nothing.
        if (asked.status !== "open") reply = `Decision ${asked.id} is already ${asked.status}.`;
        else {
          const done = answerDecision(d.dir, asked.id, msg.content, `discord:${msg.author.id}`, d.now());
          const answer = done.answer?.text ?? done.options.find((o) => o.key === done.answer?.choice)?.label;
          reply = answeredReply(done.id, String(answer), followUp(d.dir, done));
        }
        ran++;
        try {
          await bot.say(reply, msg.id);
          d.log?.("discord: answered a decision");
        } catch (e) {
          d.onError(e);
        }
        continue;
      }
      reply = handleCommand(msg.content, d);
      // Only here: MCP calls `handleCommand` too and has no length limit.
      const name = /^!(\w+)/.exec(msg.content.trim())?.[1]?.toLowerCase();
      if (reply !== null && (name === "status" || name === "tasks")) reply = fitReply(reply, name === "status");
    } catch (e) {
      reply = `That failed: ${e instanceof Error ? e.message : String(e)}`;
    }
    if (reply === null) continue;
    ran++;
    try {
      await bot.say(reply);
      d.log?.("discord: replied");
    } catch (e) {
      d.onError(e);
    }
  }
  return ran;
}

/** Polls until stopped. A failed poll is reported and tried again; it never ends the loop. */
export async function controlLoop(d: PollDeps, pollSeconds: number, signal: AbortSignal, sleep: (ms: number, s: AbortSignal) => Promise<void>): Promise<void> {
  while (!signal.aborted) {
    try {
      await pollOnce(d);
    } catch (e) {
      d.onError(e);
    }
    await sleep(pollSeconds * 1000, signal);
  }
}
