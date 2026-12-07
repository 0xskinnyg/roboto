import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mergeInbox } from "@roboto/core";
import { parseConfig } from "@roboto/shared";
import { DiscordBot, DiscordWebhook, ExecChannel, buildNotifier, discordBody, type ExecFn, type Fetch } from "../src/channels.js";
import { fitReply, handleCommand, pollOnce, type PollDeps } from "../src/control.js";
import { appendInbox, commitInbox, takeInbox } from "../src/inbox.js";
import { DemoAgent } from "../src/demo-agent.js";
import { runCommand } from "../src/run.js";

const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
const msg = { event: "merged" as const, title: "p: merged S1", body: "done", project: "p" };

function repo(backlog = "# Backlog\n- [ ] T1 First\n") {
  const dir = mkdtempSync(join(tmpdir(), "roboto-msg-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "T");
  git(dir, "config", "user.email", "t@example.com");
  writeFileSync(join(dir, "backlog.md"), backlog);
  writeFileSync(join(dir, "roboto.toml"), "push_after_merge = false\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "chore: start");
  return dir;
}

/** A fake network that records requests and answers from a script. */
function net(answer: (url: string, init: { method: string; body?: string }) => unknown = () => ({})) {
  const calls: { url: string; method: string; headers: Record<string, string>; body?: string }[] = [];
  let status = 200;
  const fetch: Fetch = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body });
    const data = answer(url, init);
    return { ok: status < 300, status, text: async () => JSON.stringify(data), json: async () => data };
  };
  return { fetch, calls, fail: (s: number) => (status = s) };
}

describe("channels", () => {
  it("a webhook posts the message and pings nobody", async () => {
    const n = net();
    await new DiscordWebhook("https://hook.example/x", n.fetch).send(msg);
    expect(n.calls[0]!.url).toBe("https://hook.example/x");
    expect(JSON.parse(n.calls[0]!.body!)).toEqual({ content: "**p: merged S1**\ndone", allowed_mentions: { parse: [] } });
  });
  it("a failing webhook is an error the caller can report", async () => {
    const n = net();
    n.fail(404);
    await expect(new DiscordWebhook("https://hook.example/x", n.fetch).send(msg)).rejects.toThrow("404");
  });
  it("the bot posts to its channel with its token, and cuts long messages", async () => {
    const n = net();
    await new DiscordBot("tok", "C1", n.fetch).say("x".repeat(5000));
    expect(n.calls[0]!.url).toContain("/channels/C1/messages");
    expect(n.calls[0]!.headers.authorization).toBe("Bot tok");
    expect(JSON.parse(n.calls[0]!.body!).content.length).toBeLessThanOrEqual(1900);
  });
  it("the exec channel gives the message on stdin and the facts as environment, never on the command line", async () => {
    const seen: { command: string; input: string; env: Record<string, string> }[] = [];
    const exec: ExecFn = async (command, input, env) => void seen.push({ command, input, env });
    await new ExecChannel("hermes-send", exec).send(msg);
    expect(seen).toEqual([{ command: "hermes-send", input: "p: merged S1\n\ndone\n", env: { ROBOTO_EVENT: "merged", ROBOTO_TITLE: "p: merged S1", ROBOTO_PROJECT: "p" } }]);
  });
  it("builds only the channels that are configured and whose secret is set", async () => {
    const n = net();
    const d = (env: NodeJS.ProcessEnv) => ({ env, fetch: n.fetch, exec: (async () => {}) as ExecFn, onError: () => {} });
    expect(buildNotifier(parseConfig("").notify, d({}))).toBeNull();
    expect(buildNotifier(parseConfig('[notify.discord]\nwebhook_env = "HOOK"').notify, d({}))).toBeNull();
    const hook = buildNotifier(parseConfig('[notify.discord]\nwebhook_env = "HOOK"').notify, d({ HOOK: "https://h.example/1" }))!;
    await hook.send(msg);
    expect(n.calls).toHaveLength(1);
    const both = buildNotifier(parseConfig('[notify.exec]\ncommand = "x"\n[notify.discord]\nbot_token_env = "T"\nchannel_id = "C"').notify, d({ T: "tok" }))!;
    await both.send(msg);
    expect(n.calls).toHaveLength(2);
  });
  it("secrets are not config: unknown keys are refused", () => {
    expect(() => parseConfig('[notify.discord]\nwebhook = "https://x"')).toThrow();
  });
});

describe("discordBody cut", () => {
  const content = (body: string) => (JSON.parse(discordBody(body)) as { content: string }).content;
  const loneSurrogate = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
  it("drops the first half of an emoji at the cut", () => {
    const body = "a".repeat(1899) + "😀" + "tail";
    const out = content(body);
    expect(out).toBe("a".repeat(1899));
    expect(loneSurrogate.test(out)).toBe(false);
    expect(discordBody(body)).not.toMatch(/\\ud[89ab]/i);
  });
  it("leaves short text unchanged", () => {
    expect(content("hello 😀")).toBe("hello 😀");
  });
  it("leaves exactly 1900 characters unchanged", () => {
    const body = "b".repeat(1900);
    expect(content(body)).toBe(body);
    const emojiEnd = "b".repeat(1898) + "😀";
    expect(content(emojiEnd)).toBe(emojiEnd);
  });
});

describe("inbox", () => {
  it("collects lines and hands them over once", () => {
    const dir = repo();
    expect(takeInbox(dir)).toBe("");
    appendInbox(dir, "first\nstill first");
    appendInbox(dir, "second");
    expect(takeInbox(dir)).toBe("first still first\nsecond\n");
    commitInbox(dir);
    expect(takeInbox(dir)).toBe("");
  });
  it("brings the lines back, with new ones, when the take is not committed", () => {
    const dir = repo();
    appendInbox(dir, "a");
    expect(takeInbox(dir)).toBe("a\n");
    appendInbox(dir, "b");
    expect(takeInbox(dir)).toBe("a\nb\n");
    commitInbox(dir);
    expect(takeInbox(dir)).toBe("");
    commitInbox(dir); // nothing to commit is fine
  });
  it("keeps lines left by an interrupted take", () => {
    const dir = repo();
    appendInbox(dir, "a");
    writeFileSync(join(dir, ".roboto", "inbox.taking"), "left over\n");
    expect(takeInbox(dir)).toBe("left over\na\n");
  });
  it("does not glue a new line onto a left-over file with no final newline", () => {
    const dir = repo();
    appendInbox(dir, "a");
    writeFileSync(join(dir, ".roboto", "inbox.taking"), "left over");
    expect(takeInbox(dir)).toBe("left over\na\n");
  });
  it("keeps a line appended while a left-over taking file is merged", () => {
    const dir = repo();
    appendInbox(dir, "a");
    writeFileSync(join(dir, ".roboto", "inbox.taking"), "left over\n");
    expect(takeInbox(dir, () => appendInbox(dir, "during"))).toBe("left over\na\n");
    expect(takeInbox(dir)).toBe("left over\na\nduring\n");
    commitInbox(dir);
    expect(takeInbox(dir)).toBe("");
  });
  it("folds in a merging file left by a crash, once", () => {
    const dir = repo();
    appendInbox(dir, "new");
    writeFileSync(join(dir, ".roboto", "inbox.taking"), "left over\n");
    writeFileSync(join(dir, ".roboto", "inbox.merging-1-0"), "crashed\n");
    expect(takeInbox(dir)).toBe("left over\ncrashed\nnew\n");
    expect(takeInbox(dir)).toBe("left over\ncrashed\nnew\n");
    commitInbox(dir);
    expect(takeInbox(dir)).toBe("");
    expect(readdirSync(join(dir, ".roboto")).filter((n) => n.startsWith("inbox."))).toEqual([]);
  });
  it("survives a crash after the backlog write: the ask is added once and the taking file is gone", () => {
    const home = mkdtempSync(join(tmpdir(), "roboto-home-"));
    const saved = process.env.ROBOTO_HOME;
    process.env.ROBOTO_HOME = home;
    try {
      const dir = repo();
      const file = join(dir, "backlog.md");
      const taking = join(dir, ".roboto", "inbox.taking");
      appendInbox(dir, "write the docs");
      // First pass: take, merge, write the backlog, then "crash" before commitInbox.
      writeFileSync(file, mergeInbox(readFileSync(file, "utf8"), takeInbox(dir)).text);
      expect(existsSync(taking)).toBe(true);
      // Second pass, as applyInbox does it: the same line comes back and must not be added again.
      const merged = mergeInbox(readFileSync(file, "utf8"), takeInbox(dir));
      expect(merged.added).toEqual([]);
      writeFileSync(file, merged.text);
      commitInbox(dir);
      const asks = readFileSync(file, "utf8").split("\n").filter((l) => /ASK-\d+ /.test(l) && l.includes("write the docs"));
      expect(asks).toHaveLength(1);
      expect(existsSync(taking)).toBe(false);
    } finally {
      if (saved === undefined) delete process.env.ROBOTO_HOME;
      else process.env.ROBOTO_HOME = saved;
    }
  });
});

describe("commands", () => {
  const dir = repo("# Backlog\n- [ ] T1 First\n- [!] T2 Stuck\n- [x] T3 Done\n");
  const d = { dir, now: () => new Date("2026-11-27T12:00:00Z") };
  it("ignores ordinary chat and unknown commands politely", () => {
    expect(handleCommand("hello there", d)).toBeNull();
    expect(handleCommand("!dance", d)).toContain("!help");
  });
  it("reports tasks and status", () => {
    expect(handleCommand("!tasks", d)).toContain("1 open, 1 done, 1 need you");
    expect(handleCommand("!tasks", d)).toContain("• T2 Stuck");
    expect(handleCommand("!status", d)).toContain("budget");
  });
  it("pauses and resumes", () => {
    handleCommand("!pause", d);
    expect(existsSync(join(dir, ".roboto", "PAUSE"))).toBe(true);
    handleCommand("!resume", d);
    expect(existsSync(join(dir, ".roboto", "PAUSE"))).toBe(false);
  });
  it("asks and reopens through the inbox", () => {
    expect(handleCommand("!ask add a changelog", d)).toContain("Queued");
    expect(handleCommand("!ask", d)).toContain("Say what");
    expect(handleCommand("!reopen T2", d)).toContain("T2");
    expect(handleCommand("!reopen T2; rm -rf /", d)).toContain("Name one task");
    expect(takeInbox(dir)).toBe("add a changelog\n@reopen T2\n");
  });
  it("does not queue a reopen of a task that does not exist", () => {
    const fresh = { ...d, dir: repo("# Backlog\n- [!] T2 Stuck\n") };
    expect(handleCommand("!reopen NOPE", fresh)).toBe("There is no task NOPE. Nothing was queued.");
    expect(takeInbox(fresh.dir)).toBe("");
  });
  it("names the right key when only the case is wrong, and queues nothing", () => {
    const fresh = { ...d, dir: repo("# Backlog\n- [!] T2 Stuck\n") };
    expect(handleCommand("!reopen t2", fresh)).toBe("There is no task t2. Nothing was queued. Did you mean `T2`?");
    expect(takeInbox(fresh.dir)).toBe("");
  });
});

describe("listening on Discord", () => {
  const poll = (dir: string, n: ReturnType<typeof net>, allowed = ["me"]): PollDeps => ({ dir, now: () => new Date("2026-11-27T12:00:00Z"), fetch: n.fetch, token: "tok", channelId: "C1", allowed: new Set(allowed), onError: () => {} });
  const m = (id: string, content: string, author = "me", bot = false) => ({ id, content, author: { id: author, bot } });

  it("the first poll only sets a baseline: what was said before is not an order", async () => {
    const dir = repo();
    const n = net(() => [m("500", "!pause")]);
    expect(await pollOnce(poll(dir, n))).toBe(0);
    expect(existsSync(join(dir, ".roboto", "PAUSE"))).toBe(false);
    expect(readFileSync(join(dir, ".roboto", "discord-cursor"), "utf8")).toBe("500");
    expect(n.calls).toHaveLength(1);
  });

  it("runs commands from allowed people, in order, once, and replies", async () => {
    const dir = repo();
    mkdirSyncCursor(dir, "500");
    const n = net((url) => (url.includes("after=500") ? [m("503", "!resume"), m("502", "!pause"), m("501", "just chatting")] : []));
    expect(await pollOnce(poll(dir, n))).toBe(2);
    expect(existsSync(join(dir, ".roboto", "PAUSE"))).toBe(false); // pause, then resume
    expect(readFileSync(join(dir, ".roboto", "discord-cursor"), "utf8")).toBe("503");
    const posts = n.calls.filter((c) => c.method === "POST");
    expect(posts.map((p) => JSON.parse(p.body!).content)).toEqual(["Paused. No new run starts until `!resume`.", "Resumed."]);
    // Polling again asks only for what is newer than the cursor.
    await pollOnce(poll(dir, n));
    expect(n.calls.at(-1)!.url).toContain("after=503");
  });

  it("says in the log what it did with each message, never what the message said", async () => {
    const dir = repo();
    mkdirSyncCursor(dir, "1");
    const n = net(() => [m("2", "!status secret-words"), m("3", "!pause", "stranger"), m("4", "", "me"), m("5", "hi", "me"), m("6", "!x", "bot", true)]);
    const lines: string[] = [];
    await pollOnce({ ...poll(dir, n, ["me"]), log: (l) => void lines.push(l) });
    expect(lines).toEqual([
      "discord: message from me, 20 characters, allowed, a command",
      "discord: replied",
      "discord: message from stranger, 6 characters, NOT in allowed_user_ids, ignored, a command",
      "discord: message from me, 0 characters, allowed, EMPTY (is Message Content Intent on?)",
      "discord: message from me, 2 characters, allowed, not a command",
    ]);
    expect(lines.join("\n")).not.toContain("secret-words");
  });

  it("ignores people who are not on the list, and other bots (including itself)", async () => {
    const dir = repo();
    mkdirSyncCursor(dir, "1");
    const n = net(() => [m("2", "!pause", "stranger"), m("3", "!pause", "me", true)]);
    expect(await pollOnce(poll(dir, n))).toBe(0);
    expect(existsSync(join(dir, ".roboto", "PAUSE"))).toBe(false);
    expect(n.calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });

  it("a command is never run twice, even if replying fails", async () => {
    const dir = repo();
    mkdirSyncCursor(dir, "1");
    const errors: unknown[] = [];
    const n = net((url) => (url.includes("after=1&") ? [m("2", "!ask once")] : []));
    const deps = { ...poll(dir, n), onError: (e: unknown) => errors.push(e) };
    const post = n.fetch;
    deps.fetch = async (url, init) => (init.method === "POST" ? { ok: false, status: 500, text: async () => "", json: async () => ({}) } : post(url, init));
    await pollOnce(deps);
    expect(errors).toHaveLength(1);
    n.calls.length = 0;
    await pollOnce({ ...deps, fetch: post });
    expect(takeInbox(dir)).toBe("once\n");
  });

  it("a Discord error is thrown for the loop to report", async () => {
    const dir = repo();
    const n = net();
    n.fail(401);
    await expect(pollOnce(poll(dir, n))).rejects.toThrow("401");
  });
});

describe("long replies on Discord", () => {
  const now = () => new Date("2026-11-27T12:00:00Z");
  const backlog = "# Backlog\n" + Array.from({ length: 40 }, (_, i) => `- [!] T${i + 1} ${"long title ".repeat(10)}end\n`).join("");

  /** Sends one command through a poll; returns what was posted. */
  async function ask(dir: string, command: string): Promise<string> {
    mkdirSyncCursor(dir, "1");
    const n = net((url) => (url.includes("after=1&") ? [{ id: "2", content: command, author: { id: "me" } }] : {}));
    await pollOnce({ dir, now, fetch: n.fetch, token: "tok", channelId: "C1", allowed: new Set(["me"]), onError: () => {} });
    return (JSON.parse(n.calls.find((c) => c.method === "POST")!.body!) as { content: string }).content;
  }

  /** `kept` must be whole lines from the start of `full`, and `left` the number of the rest. */
  function expectCut(posted: string[], full: string[]) {
    const kept = posted.slice(0, -1);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept).toEqual(full.slice(0, kept.length));
    expect(posted.at(-1)).toBe(`… ${full.length - kept.length} more lines`);
  }

  it("cuts a long !tasks at a line boundary and says how much is left out, but not for MCP", async () => {
    const dir = repo(backlog);
    const full = handleCommand("!tasks", { dir, now })!;
    expect(full).toContain("• T40 ");
    expect(full.length).toBeGreaterThan(1900);
    const posted = await ask(dir, "!TASKS");
    expect(posted.length).toBeLessThanOrEqual(1900);
    expectCut(posted.split("\n"), full.split("\n"));
  });

  it("keeps the code block of a long !status closed", async () => {
    const dir = repo();
    writeFileSync(join(dir, "roboto.toml"), `push_after_merge = false\n[checks]\ncommands = ["${"echo a long check line\\n".repeat(150)}true"]\n`);
    const full = handleCommand("!status", { dir, now })!;
    expect(full.length).toBeGreaterThan(1900);
    const posted = await ask(dir, "!status");
    expect(posted.length).toBeLessThanOrEqual(1900);
    const lines = posted.split("\n");
    expect(lines[0]).toBe("```");
    expect(lines.at(-1)).toBe("```");
    expectCut(lines.slice(1, -1), full.split("\n").slice(1, -1));
  });

  it("posts short replies unchanged", async () => {
    for (const command of ["!tasks", "!status"]) {
      const dir = repo();
      expect(await ask(dir, command)).toBe(handleCommand(command, { dir, now }));
    }
  });

  it("stays within the limit at every size, even when one line is too long", () => {
    expect(fitReply("x".repeat(1900), false)).toBe("x".repeat(1900));
    expect(fitReply("```\n" + "x".repeat(5000) + "\n```", true)).toBe("```\n… 1 more line\n```");
    const reply = "```\n" + Array.from({ length: 30 }, () => "abcdefg").join("\n") + "\n```";
    for (let limit = 30; limit <= reply.length; limit++) {
      const out = fitReply(reply, true, limit);
      expect(out.length).toBeLessThanOrEqual(limit);
      expect(out.endsWith("\n```")).toBe(true);
    }
  });
});

function mkdirSyncCursor(dir: string, id: string) {
  execFileSync("mkdir", ["-p", join(dir, ".roboto")]);
  writeFileSync(join(dir, ".roboto", "discord-cursor"), id);
}

describe("roboto run with messaging", () => {
  const base = (dir: string, extra: Partial<Parameters<typeof runCommand>[0]> = {}) => ({
    dir, once: true, fake: true, now: () => new Date("2026-11-27T12:00:00Z"), sleep: async () => {}, runner: new DemoAgent(), signal: new AbortController().signal, ...extra,
  });
  const out = { line: () => {} };

  it("turns asks into committed tasks before the run, and the dispatcher can pick them", async () => {
    const dir = repo("# Backlog\n- [ ] T1 First\n");
    appendInbox(dir, "write the docs");
    await runCommand(base(dir), out);
    const log = git(dir, "log", "--first-parent", "--format=%s");
    expect(log).toContain("chore(backlog): add ASK-1 from the inbox");
    expect(readFileSync(join(dir, "backlog.md"), "utf8")).toContain("ASK-1 write the docs");
    expect(git(dir, "status", "--porcelain")).toBe("");
    expect(takeInbox(dir)).toBe("");
  });

  it("keeps the inbox lines when the backlog cannot be written", async () => {
    const dir = repo("# Backlog\n- [ ] T1 First\n");
    appendInbox(dir, "write the docs");
    chmodSync(dir, 0o555);
    await runCommand(base(dir), out).catch(() => {});
    chmodSync(dir, 0o755);
    expect(takeInbox(dir)).toContain("write the docs");
  });

  it("tells every channel what happened, and a broken channel does not break the run", async () => {
    const dir = repo();
    writeFileSync(join(dir, "roboto.toml"), 'push_after_merge = false\n[notify.discord]\nwebhook_env = "HOOK"\n[notify.exec]\ncommand = "boom"\n');
    git(dir, "commit", "-qam", "chore: notify");
    const n = net();
    const sent: string[] = [];
    const lines: string[] = [];
    const code = await runCommand(base(dir, { env: { HOOK: "https://h.example/1" }, fetch: n.fetch, notifyExec: async () => { throw new Error("no such command"); } }), { line: (s = "") => void lines.push(s) });
    expect(code).toBe(0);
    void sent;
    expect(n.calls).toHaveLength(1);
    expect(JSON.parse(n.calls[0]!.body!).content).toMatch(/merged T1/);
    expect(lines.join("\n")).toContain("could not reach a notification channel: no such command");
  });

  it("does not send what notify.events leaves out", async () => {
    const dir = repo();
    writeFileSync(join(dir, "roboto.toml"), 'push_after_merge = false\n[notify]\nevents = ["human"]\n[notify.discord]\nwebhook_env = "HOOK"\n');
    git(dir, "commit", "-qam", "chore: notify");
    const n = net();
    await runCommand(base(dir, { env: { HOOK: "https://h.example/1" }, fetch: n.fetch }), out);
    expect(n.calls).toHaveLength(0);
  });
});

describe("a strange answer from Discord", () => {
  it("is an error, not a crash or an order", async () => {
    const dir = repo();
    mkdirSyncCursor(dir, "1");
    const n = net(() => ({ message: "rate limited" }));
    await expect(pollOnce({ dir, now: () => new Date(), fetch: n.fetch, token: "t", channelId: "C", allowed: new Set(["me"]), onError: () => {} })).rejects.toThrow("list of messages");
  });
});
