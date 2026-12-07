import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decisionFor } from "@roboto/core";
import type { StopCode } from "@roboto/shared";
import { describe, expect, it } from "vitest";
import { answerDecision, damagedDecisions, decideCommand, listAll, listOpen, readDecision, saveDecision } from "../src/decisions.js";
import { run, type Env } from "../src/main.js";

const NOW = new Date("2026-11-28T12:00:00Z");

function setup(code: StopCode = "guard", extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), "roboto-decide-"));
  writeFileSync(join(dir, "roboto.toml"), 'backlog = "backlog.md"\n');
  writeFileSync(join(dir, "backlog.md"), "- [!] T1 First task\n- [ ] T2 Second\n");
  mkdirSync(join(dir, ".roboto"));
  const d = decisionFor({ code, message: "Msg.", task: "T1" }, { id: "d1", now: NOW, ...extra })!;
  saveDecision(dir, d);
  return dir;
}

async function decide(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const io: Env = { stdout: { write: (s) => out.push(s) }, stderr: { write: (s) => err.push(s) }, env: { USER: "ana" }, now: () => NOW };
  const code = await run(["decide", ...args], io).catch((e: Error) => {
    err.push(e.message);
    return 1;
  });
  return { code, out: out.join(""), err: err.join("") };
}
const backlog = (dir: string) => readFileSync(join(dir, "backlog.md"), "utf8");

describe("roboto decide", () => {
  it("prints the open menu with the answer command", async () => {
    const dir = setup();
    const r = await decide([dir]);
    expect(r.out).toContain("1) Show me the change");
    expect(r.out).toContain("0) Other");
    expect(r.out).toContain("roboto decide d1");
    expect((await decide([setup("budget_day")])).out).toContain("Raise today's cap");
  });

  it("says so when nothing is open", async () => {
    const dir = mkdtempSync(join(tmpdir(), "roboto-none-"));
    writeFileSync(join(dir, "roboto.toml"), "");
    expect((await decide([dir])).out).toContain("no open decisions");
  });

  it("list, show and answer outside a workspace say to run init and create nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "roboto-plain-"));
    for (const r of [await decide([dir]), await runIn(dir, ["d1", "1"])]) {
      expect(r.code).not.toBe(0);
      expect(r.err).toContain("Run: roboto init");
      expect(r.out).toBe("");
    }
    // The CLI reads a single argument as a folder, so showing one decision is only reachable directly.
    const lines: string[] = [];
    expect(() => decideCommand(dir, "d1", undefined, "ana", NOW, { line: (s = "") => lines.push(s) })).toThrow("Run: roboto init");
    expect(lines).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("skip marks the task for a human and closes the question", async () => {
    const dir = setup();
    const io = await runIn(dir, ["d1", "2"]);
    expect(io.code).toBe(0);
    expect(backlog(dir)).toMatch(/- \[!\] T1[\s\S]*skipped by the owner/);
    const d = readDecision(dir, "d1")!;
    expect(d.status).toBe("answered");
    expect(d.answer).toMatchObject({ by: "ana", at: NOW.toISOString(), action: "skip" });
    expect(listOpen(dir)).toEqual([]);
  });

  it("widen scope writes a patch note and leaves roboto.toml alone", async () => {
    const dir = setup();
    await runIn(dir, ["d1", "1"]);
    expect(existsSync(join(dir, ".roboto", "decisions", "d1.patch"))).toBe(true);
    expect(readFileSync(join(dir, "roboto.toml"), "utf8")).toBe('backlog = "backlog.md"\n');
  });

  it("free text reopens the task with the instruction", async () => {
    const dir = setup();
    await runIn(dir, ["d1", "0 use the older API"]);
    expect(backlog(dir)).toMatch(/- \[ \] T1[\s\S]*the owner says: use the older API/);
    expect(readDecision(dir, "d1")!.answer?.text).toBe("use the older API");
  });

  it("retry and reword options change the task", async () => {
    const a = setup("review_block");
    await runIn(a, ["d1", "1"]);
    expect(backlog(a)).toMatch(/- \[ \] T1[\s\S]*reviewer's feedback/);
    const b = setup("review_block");
    await runIn(b, ["d1", "3"]);
    expect(backlog(b)).toMatch(/- \[!\] T1[\s\S]*reword/);
  });

  it("budget and sign-in answers are recorded without touching the backlog", async () => {
    const a = setup("budget_day");
    await runIn(a, ["d1", "2"]);
    expect(readDecision(a, "d1")!.answer?.action).toBe("wait_utc");
    expect(backlog(a)).toBe("- [!] T1 First task\n- [ ] T2 Second\n");
    const b = setup("guard", { authNeeded: true });
    await runIn(b, ["d1", "1"]);
    expect(backlog(b)).toMatch(/- \[ \] T1[\s\S]*sign-in/);
    const c = setup("budget_step");
    await runIn(c, ["d1", "1"]);
    expect(readDecision(c, "d1")!.answer?.action).toBe("raise_cap");
  });

  it("refuses a second answer, an unknown number and a missing id, changing nothing", async () => {
    const dir = setup();
    expect((await runIn(dir, ["d1", "9"])).code).not.toBe(0);
    expect(readDecision(dir, "d1")!.status).toBe("open");
    expect((await runIn(dir, ["nope", "1"])).code).not.toBe(0);
    expect((await runIn(dir, ["../x", "1"])).code).not.toBe(0);
    expect((await runIn(dir, ["d1", "2"])).code).toBe(0);
    const again = await runIn(dir, ["d1", "1"]);
    expect(again.code).not.toBe(0);
    expect(again.err).toContain("already answered");
    expect(readDecision(dir, "d1")!.answer?.action).toBe("skip");
  });
});

describe("what an answer did", () => {
  const lines = (s: string) => s.trim().split("\n");

  it("widen scope names the patch and says the task stays [!]", async () => {
    const r = await runIn(setup(), ["d1", "1"]);
    expect(lines(r.out)[1]).toContain(".roboto/decisions/d1.patch");
    expect(lines(r.out)[1]).toContain("stays [!] until you edit the guard in roboto.toml");
  });

  it("skip, reword, retry and free text say what happened to the task", async () => {
    expect((await runIn(setup(), ["d1", "2"])).out).toContain("T1 skipped: marked [!]");
    expect((await runIn(setup(), ["d1", "3"])).out).toContain("T1 marked [!]: reword it");
    expect((await runIn(setup("review_block"), ["d1", "1"])).out).toContain("T1 reopened: marked [ ]");
    expect((await runIn(setup(), ["d1", "0 hi"])).out).toContain("T1 reopened: marked [ ]");
    expect((await runIn(setup("guard", { authNeeded: true }), ["d1", "1"])).out).toContain("T1 reopened");
  });

  it("raise cap and wait for UTC say the backlog is unchanged", async () => {
    expect((await runIn(setup("budget_step"), ["d1", "1"])).out).toContain("nothing changed in the backlog. Raise the cap");
    expect((await runIn(setup("budget_day"), ["d1", "2"])).out).toContain("nothing changed in the backlog. The run can continue after 00:00 UTC");
  });

  it("does not claim a change when the task is not in the backlog", async () => {
    const dir = setup();
    writeFileSync(join(dir, "backlog.md"), "- [ ] T2 Second\n");
    const r = await runIn(dir, ["d1", "2"]);
    expect(r.out).toContain("nothing changed in the backlog: the task was not found");
    expect(r.out).not.toContain("skipped");
  });

  it("never prints only the label", async () => {
    for (const [code, n] of [["guard", "1"], ["guard", "2"], ["guard", "3"], ["review_block", "1"], ["budget_day", "1"], ["budget_day", "2"]] as const) {
      expect(lines((await runIn(setup(code), ["d1", n])).out).length).toBeGreaterThanOrEqual(2);
    }
  });
});

/** Runs with `dir` as the working folder, since `decide <id> <answer>` looks in the current folder. */
async function runIn(dir: string, args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const io: Env = { stdout: { write: (s) => out.push(s) }, stderr: { write: (s) => err.push(s) }, env: { USER: "ana" }, now: () => NOW, cwd: () => dir };
  const code = await run(["decide", ...args], io).catch((e: Error) => {
    err.push(e.message);
    return 1;
  });
  return { code, out: out.join(""), err: err.join("") };
}

describe("damaged decision files", () => {
  const decisions = (dir: string) => join(dir, ".roboto", "decisions");

  it("lists the good decision and warns about the broken file", async () => {
    const dir = setup();
    writeFileSync(join(decisions(dir), "broken.json"), "{ not json");
    const r = await decide([dir]);
    expect(r.out).toContain("1) Show me the change");
    expect(r.out).toMatch(/warning: damaged decision file broken\.json: .+/);
    expect(r.out).not.toContain("d1.json");
  });

  it("warns when the only decision is damaged", async () => {
    const dir = setup();
    writeFileSync(join(decisions(dir), "d1.json"), "");
    const r = await decide([dir]);
    expect(r.out).toContain("warning: damaged decision file d1.json");
    expect(r.out).toContain("no open decisions");
  });

  it("prints no warning when every file is fine", async () => {
    expect((await decide([setup()])).out).not.toContain("warning");
  });

  it("damagedDecisions reports invalid JSON, a missing field and a missing folder", () => {
    const dir = setup();
    writeFileSync(join(decisions(dir), "a.json"), "{ nope");
    writeFileSync(join(decisions(dir), "b.json"), JSON.stringify({ id: "b", status: "open" }));
    writeFileSync(join(decisions(dir), "c.json"), "[]");
    const bad = damagedDecisions(dir);
    expect(bad.map((x) => x.file)).toEqual(["a.json", "b.json", "c.json"]);
    expect(bad[0]!.reason).toBeTruthy();
    expect(bad[1]!.reason).toBe("missing field createdAt");
    expect(bad[2]!.reason).toBe("not a JSON object");
    expect(damagedDecisions(mkdtempSync(join(tmpdir(), "roboto-nodir-")))).toEqual([]);
  });

  it("skips and reports files with no createdAt, non-object options or no status, without throwing", async () => {
    const dir = setup();
    const good = JSON.parse(readFileSync(join(decisions(dir), "d1.json"), "utf8")) as Record<string, unknown>;
    const { createdAt: _c, ...noCreated } = good;
    const { status: _s, ...noStatus } = good;
    writeFileSync(join(decisions(dir), "nocreated.json"), JSON.stringify({ ...noCreated, id: "nocreated" }));
    writeFileSync(join(decisions(dir), "nullopt.json"), JSON.stringify({ ...good, id: "nullopt", options: [null] }));
    writeFileSync(join(decisions(dir), "nostatus.json"), JSON.stringify({ ...noStatus, id: "nostatus" }));
    expect(listOpen(dir).map((d) => d.id)).toEqual(["d1"]);
    expect(listAll(dir).map((d) => d.id)).toEqual(["d1"]);
    expect(damagedDecisions(dir).map((b) => b.file)).toEqual(["nocreated.json", "nostatus.json", "nullopt.json"]);
    const r = await decide([dir]);
    expect(r.err).toBe("");
    expect(r.out).toContain("1) Show me the change");
    expect(r.out.match(/warning: damaged decision file/g)).toHaveLength(3);
    for (const f of ["nocreated.json", "nullopt.json", "nostatus.json"]) expect(r.out).toContain(`warning: damaged decision file ${f}`);
  });

  it("readDecision treats a file that is not a decision object as damaged", () => {
    const dir = setup();
    for (const [i, body] of ["null", "[]", "{}", '"x"'].entries()) {
      const id = `bad${i}`;
      writeFileSync(join(decisions(dir), `${id}.json`), body);
      expect(readDecision(dir, id)).toBeUndefined();
      expect(() => answerDecision(dir, id, "1", "ana", NOW)).toThrow(/no decision/);
    }
    expect(readDecision(dir, "d1")!.id).toBe("d1");
    expect(listAll(dir).map((d) => d.id)).toEqual(["d1"]);
    expect(listOpen(dir).map((d) => d.id)).toEqual(["d1"]);
  });
});
