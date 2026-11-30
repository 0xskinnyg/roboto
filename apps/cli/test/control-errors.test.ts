import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Decision } from "@roboto/shared";
import type { Message } from "@roboto/core";
import { buildNotifier, type Fetch } from "../src/channels.js";
import { controlLoop, pollOnce, type PollDeps } from "../src/control.js";
import { readDecision, saveDecision } from "../src/decisions.js";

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

const ok = (data: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify(data), json: async () => data });
const bad = { ok: false, status: 500, text: async () => "boom", json: async () => ({}) };

type Mode = "ok" | "500" | "reject";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "roboto-ce-"));
  writeFileSync(join(dir, "backlog.md"), "# Backlog\n- [ ] T1 First\n");
  writeFileSync(join(dir, "roboto.toml"), "");
  mkdirSync(join(dir, ".roboto"), { recursive: true });
  writeFileSync(join(dir, ".roboto", "discord-cursor"), "500");
  saveDecision(dir, { ...decision, discordMessageId: "900" });
  let mode: Mode = "ok";
  let incoming: unknown[] = [];
  const posts: unknown[] = [];
  const fetch: Fetch = async (_url, init) => {
    if (mode === "reject") throw new Error("network down");
    if (mode === "500") return bad;
    if (init.method === "POST") {
      posts.push(JSON.parse(init.body!));
      return ok({ id: "901" });
    }
    return ok(incoming);
  };
  const errors: unknown[] = [];
  const deps: PollDeps = { dir, now: () => new Date("2026-11-27T12:00:00Z"), fetch, token: "t", channelId: "C1", allowed: new Set(["me"]), onError: (e) => errors.push(e) };
  return { dir, deps, errors, posts, mode: (m: Mode) => (mode = m), say: (...m: unknown[]) => (incoming = m) };
}

const reply = { id: "501", content: "2", author: { id: "me" }, message_reference: { message_id: "900" } };

describe("a failed Discord call does not stop the loop", () => {
  for (const mode of ["500", "reject"] as const) {
    it(`pollOnce throws on ${mode}, the control loop reports it, and the next poll answers a decision`, async () => {
      const t = setup();
      t.mode(mode);
      await expect(pollOnce(t.deps)).rejects.toThrow();

      // The loop swallows the failure into onError and keeps going.
      const ctl = new AbortController();
      let sleeps = 0;
      await controlLoop(t.deps, 1, ctl.signal, async () => {
        if (++sleeps === 2) {
          t.mode("ok");
          t.say(reply);
        }
        if (sleeps === 3) ctl.abort();
      });
      expect(t.errors.length).toBeGreaterThanOrEqual(2);
      expect(String((t.errors[0] as Error).message)).toMatch(mode === "500" ? /500/ : /network down/);
      expect(readDecision(t.dir, "d1")!.status).toBe("answered");
      expect(readFileSync(join(t.dir, ".roboto", "discord-cursor"), "utf8")).toBe("501");
    });
  }

  it("a failed reply is reported, and the decision stays answered", async () => {
    const t = setup();
    t.say(reply);
    let posting = false;
    const inner = t.deps.fetch;
    t.deps.fetch = async (u, i) => {
      if (i.method === "POST") {
        posting = true;
        return bad;
      }
      return inner(u, i);
    };
    await expect(pollOnce(t.deps)).resolves.toBe(1);
    expect(posting).toBe(true);
    expect(t.errors).toHaveLength(1);
    expect(readDecision(t.dir, "d1")!.status).toBe("answered");
  });
});

describe("a failed notification does not stop the run", () => {
  const msg: Message = { event: "merged", title: "p: merged T1", body: "done", project: "p" };
  for (const mode of ["500", "reject"] as const) {
    it(`the notifier reports ${mode} through onError and the next send works`, async () => {
      let m: Mode = mode;
      const sent: string[] = [];
      const errors: unknown[] = [];
      const fetch: Fetch = async (url) => {
        if (m === "reject") throw new Error("network down");
        if (m === "500") return bad;
        sent.push(url);
        return ok({});
      };
      const n = buildNotifier(
        { events: ["merged"], discord: { webhook_env: "HOOK" } } as never,
        { env: { HOOK: "https://hook.example/x" }, fetch, exec: async () => {}, onError: (e) => errors.push(e) },
      )!;
      await expect(n.send(msg)).resolves.toBeUndefined();
      expect(errors).toHaveLength(1);
      m = "ok";
      await expect(n.send(msg)).resolves.toBeUndefined();
      expect(sent).toEqual(["https://hook.example/x"]);
      expect(errors).toHaveLength(1);
    });
  }
});
