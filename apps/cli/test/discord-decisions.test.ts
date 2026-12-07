import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Decision } from "@roboto/shared";
import type { Fetch } from "../src/channels.js";
import { pollOnce, type PollDeps } from "../src/control.js";
import { answerDecision, readDecision, saveDecision } from "../src/decisions.js";
import { PAUSE_FILE } from "../src/pause.js";

const decision: Decision = {
  id: "d1",
  task: "T1",
  question: "The reviewer did not approve on T1.",
  options: [
    { key: "1", label: "Retry", action: "retry_with_feedback" },
    { key: "2", label: "Skip", action: "skip" },
    { key: "3", label: "Other: type a message to Roboto", action: "other" },
  ],
  allowOther: true,
  status: "open",
  createdAt: "2026-11-27T10:00:00Z",
};

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "roboto-dd-"));
  writeFileSync(join(dir, "backlog.md"), "# Backlog\n- [ ] T1 First\n");
  writeFileSync(join(dir, "roboto.toml"), "");
  mkdirSync(join(dir, ".roboto"), { recursive: true });
  writeFileSync(join(dir, ".roboto", "discord-cursor"), "500");
  saveDecision(dir, decision);
  let incoming: unknown[] = [];
  const posts: { content: string; message_reference?: { message_id: string } }[] = [];
  const fetch: Fetch = async (_url, init) => {
    const data = init.method === "POST" ? { id: String(900 + posts.length) } : incoming;
    if (init.method === "POST") posts.push(JSON.parse(init.body!));
    return { ok: true, status: 200, text: async () => JSON.stringify(data), json: async () => data };
  };
  const deps: PollDeps = { dir, now: () => new Date("2026-11-27T12:00:00Z"), fetch, token: "t", channelId: "C1", allowed: new Set(["me"]), onError: (e) => { throw e; } };
  const reply = (id: string, content: string, author = "me", to = "900") => ({ id, content, author: { id: author }, message_reference: { message_id: to } });
  return { dir, deps, posts, reply, say: (...m: unknown[]) => (incoming = m) };
}

describe("decisions over Discord", () => {
  it("posts an open decision once, with its options, and remembers the message id", async () => {
    const t = setup();
    await pollOnce(t.deps);
    await pollOnce(t.deps);
    expect(t.posts).toHaveLength(1);
    expect(t.posts[0]!.content).toContain("1) Retry");
    expect(t.posts[0]!.content).toContain("with any text for Other");
    expect(readDecision(t.dir, "d1")!.discordMessageId).toBe("900");
  });

  it("a numbered reply from an allowed user answers it and Roboto confirms", async () => {
    const t = setup();
    await pollOnce(t.deps);
    t.say(t.reply("501", "2"));
    await pollOnce(t.deps);
    const d = readDecision(t.dir, "d1")!;
    expect(d.status).toBe("answered");
    expect(d.answer).toMatchObject({ by: "discord:me", action: "skip" });
    expect(t.posts.at(-1)!.content).toContain("Answered d1: Skip");
    expect(t.posts.at(-1)!.message_reference?.message_id).toBe("501");
  });

  it("the confirmation of a skip says what it did", async () => {
    const t = setup();
    await pollOnce(t.deps);
    t.say(t.reply("501", "2"));
    await pollOnce(t.deps);
    expect(t.posts.at(-1)!.content).toBe("Answered d1: Skip\nT1 skipped: marked [!] in the backlog.");
  });

  it("the confirmation says when the task was not found", async () => {
    const t = setup();
    await pollOnce(t.deps);
    writeFileSync(join(t.dir, "backlog.md"), "# Backlog\n- [ ] T2 Second\n");
    t.say(t.reply("501", "2"));
    await pollOnce(t.deps);
    expect(t.posts.at(-1)!.content).toBe("Answered d1: Skip\nnothing changed in the backlog: the task was not found.");
  });

  it("a long answer is cut in the confirmation, which keeps the follow-up, and is stored whole", async () => {
    const t = setup();
    await pollOnce(t.deps);
    const long = "x".repeat(2500);
    t.say(t.reply("501", long));
    await pollOnce(t.deps);
    const sent = t.posts.at(-1)!.content;
    expect(sent).toHaveLength(1900);
    expect(sent.startsWith("Answered d1: xxx")).toBe(true);
    expect(sent.endsWith("x…\nT1 reopened: marked [ ] in the backlog, ready to run again.")).toBe(true);
    expect(readDecision(t.dir, "d1")!.answer?.text).toBe(long);
  });

  it("a plain-text reply answers it as Other", async () => {
    const t = setup();
    await pollOnce(t.deps);
    t.say(t.reply("501", "pause for now!"));
    await pollOnce(t.deps);
    expect(readDecision(t.dir, "d1")).toMatchObject({ status: "answered", answer: { action: "other", text: "pause for now!" } });
  });

  it("free text is Other, with or without a leading 0", async () => {
    const t = setup();
    await pollOnce(t.deps);
    t.say(t.reply("501", "0 do it by hand"));
    await pollOnce(t.deps);
    expect(readDecision(t.dir, "d1")!.answer).toMatchObject({ action: "other", text: "do it by hand" });
  });

  it("a command sent as a reply runs, and leaves the decision open", async () => {
    const t = setup();
    await pollOnce(t.deps);
    const backlog = readFileSync(join(t.dir, "backlog.md"), "utf8");
    t.say(t.reply("501", " !pause "));
    await pollOnce(t.deps);
    expect(existsSync(join(t.dir, ".roboto", PAUSE_FILE))).toBe(true);
    expect(readDecision(t.dir, "d1")!.status).toBe("open");
    expect(readFileSync(join(t.dir, "backlog.md"), "utf8")).toBe(backlog);
    expect(t.posts.at(-1)!.content).toContain("Paused");
  });

  it("a command replied by a stranger does not run", async () => {
    const t = setup();
    await pollOnce(t.deps);
    t.say(t.reply("501", "!pause", "stranger"));
    await pollOnce(t.deps);
    expect(existsSync(join(t.dir, ".roboto", PAUSE_FILE))).toBe(false);
    expect(readDecision(t.dir, "d1")!.status).toBe("open");
  });

  it("a reply from a stranger is ignored", async () => {
    const t = setup();
    await pollOnce(t.deps);
    const before = t.posts.length;
    t.say(t.reply("501", "2", "stranger"));
    await pollOnce(t.deps);
    expect(readDecision(t.dir, "d1")!.status).toBe("open");
    expect(t.posts).toHaveLength(before);
  });

  it("a second reply changes nothing and gets an already-answered note", async () => {
    const t = setup();
    await pollOnce(t.deps);
    t.say(t.reply("501", "2"));
    await pollOnce(t.deps);
    t.say(t.reply("502", "1"));
    await pollOnce(t.deps);
    expect(readDecision(t.dir, "d1")!.answer?.action).toBe("skip");
    expect(t.posts.at(-1)!.content).toContain("already answered");
  });

  it("a bad number is explained, and the decision stays open", async () => {
    const t = setup();
    await pollOnce(t.deps);
    t.say(t.reply("501", "9"));
    await pollOnce(t.deps);
    expect(readDecision(t.dir, "d1")!.status).toBe("open");
    expect(t.posts.at(-1)!.content).toContain("not one of the choices");
  });

  it("a reply to some other message is not an answer", async () => {
    const t = setup();
    await pollOnce(t.deps);
    t.say(t.reply("501", "2", "me", "123"));
    await pollOnce(t.deps);
    expect(readDecision(t.dir, "d1")!.status).toBe("open");
    expect(readFileSync(join(t.dir, "backlog.md"), "utf8")).not.toContain("skipped");
  });

  /** Runs `during` while a POST is in flight, before Discord answers it. */
  const duringPost = (deps: PollDeps, during: () => void): PollDeps => ({
    ...deps,
    fetch: async (url, init) => {
      if (init.method === "POST") during();
      return deps.fetch(url, init);
    },
  });

  it("an answer given while the decision is being posted is kept, with the message id", async () => {
    const t = setup();
    await pollOnce(duringPost(t.deps, () => answerDecision(t.dir, "d1", "2", "cli", t.deps.now())));
    expect(readDecision(t.dir, "d1")).toMatchObject({ status: "answered", answer: { by: "cli", action: "skip" }, discordMessageId: "900" });
  });

  it("a decision file removed during the post is not recreated", async () => {
    const t = setup();
    const file = join(t.dir, ".roboto", "decisions", "d1.json");
    await pollOnce(duringPost(t.deps, () => rmSync(file)));
    expect(t.posts).toHaveLength(1);
    expect(existsSync(file)).toBe(false);
  });

  it("a decision file damaged during the post is left as it is", async () => {
    const t = setup();
    const file = join(t.dir, ".roboto", "decisions", "d1.json");
    await pollOnce(duringPost(t.deps, () => writeFileSync(file, "{")));
    expect(readFileSync(file, "utf8")).toBe("{");
  });

  it("a decision answered while an earlier one is being posted is not posted", async () => {
    const t = setup();
    saveDecision(t.dir, { ...decision, id: "d2", createdAt: "2026-11-27T11:00:00Z" });
    await pollOnce(duringPost(t.deps, () => answerDecision(t.dir, "d2", "2", "cli", t.deps.now())));
    expect(t.posts).toHaveLength(1);
    expect(readDecision(t.dir, "d2")).toMatchObject({ status: "answered" });
    expect(readDecision(t.dir, "d2")!.discordMessageId).toBeUndefined();
  });
});
