import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { decisionFor } from "@roboto/core";
import type { Decision } from "@roboto/shared";
import { describe, expect, it, vi } from "vitest";
import { decideCommand, saveDecision } from "../src/decisions.js";
import { handlers, respond, serve } from "../src/mcp-serve.js";

// Lets a test make the `status` tool's handler throw something that is not an Error.
const boom = vi.hoisted(() => ({ active: false, value: undefined as unknown }));
vi.mock("../src/control.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/control.js")>();
  return {
    ...real,
    handleCommand: (...args: Parameters<typeof real.handleCommand>) => {
      if (boom.active) throw boom.value;
      return real.handleCommand(...args);
    },
  };
});

const NOW = new Date("2026-11-28T12:00:00Z");

function setup(enabled: boolean) {
  const dir = mkdtempSync(join(tmpdir(), "roboto-mcp-"));
  writeFileSync(join(dir, "roboto.toml"), `backlog = "backlog.md"\n${enabled ? "[mcp_serve]\nenabled = true\n" : ""}`);
  writeFileSync(join(dir, "backlog.md"), "- [!] T1 First task\n- [ ] T2 Second\n");
  mkdirSync(join(dir, ".roboto"));
  saveDecision(dir, decisionFor({ code: "guard", message: "Msg.", task: "T1" }, { id: "d1", now: NOW })!);
  return dir;
}

/** Sends the requests over in-memory streams and returns the replies by id. */
async function talk(dir: string, calls: { method: string; params?: unknown }[]) {
  const input = new PassThrough();
  const lines: string[] = [];
  const done = serve({ dir, now: () => NOW, who: "mcp-test" }, input, { write: (s) => lines.push(s) });
  calls.forEach((c, i) => input.write(JSON.stringify({ jsonrpc: "2.0", id: i + 1, ...c }) + "\n"));
  input.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  input.end();
  await done;
  return lines.join("").trim().split("\n").map((l) => JSON.parse(l));
}
const call = (name: string, args: unknown = {}) => ({ method: "tools/call", params: { name, arguments: args } });
const text = (r: { result: { content: { text: string }[] } }) => r.result.content[0]!.text;

describe("roboto mcp serve", () => {
  it("is off unless [mcp_serve] enabled = true", async () => {
    await expect(talk(setup(false), [])).rejects.toThrow(/\[mcp_serve\] enabled = true/);
  });

  it("lists the four tools and answers no reply to notifications", async () => {
    const r = await talk(setup(true), [{ method: "initialize", params: { protocolVersion: "2024-11-05" } }, { method: "tools/list" }]);
    expect(r).toHaveLength(2);
    expect(r[0].result.serverInfo.name).toBe("roboto");
    expect(r[1].result.tools.map((t: { name: string }) => t.name)).toEqual(["status", "tasks", "ask", "answer_decision"]);
  });

  it("rejects a request whose id is not a string or a number", () => {
    for (const id of [{ a: 1 }, [1], true, false]) {
      expect(respond([], { jsonrpc: "2.0", id, method: "ping" })).toEqual({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "invalid request: id must be a string or a number" },
      });
    }
  });

  it("still answers string and number ids (including 0 and '') and ignores notifications", () => {
    for (const id of ["a", "", 7, 0]) {
      expect(respond([], { jsonrpc: "2.0", id, method: "ping" })).toEqual({ jsonrpc: "2.0", id, result: {} });
    }
    expect(respond([], { jsonrpc: "2.0", method: "ping" })).toBeUndefined();
    expect(respond([], { jsonrpc: "2.0", id: null, method: "ping" })).toBeUndefined();
  });

  it("initialize only echoes a string protocolVersion", async () => {
    const r = await talk(setup(true), [
      { method: "initialize", params: { protocolVersion: "2025-03-26" } },
      { method: "initialize", params: { protocolVersion: 5 } },
      { method: "initialize", params: { protocolVersion: { a: 1 } } },
      { method: "initialize" },
    ]);
    expect(r.map((x) => x.result.protocolVersion)).toEqual(["2025-03-26", "2024-11-05", "2024-11-05", "2024-11-05"]);
  });

  it("docs/MCP.md lists exactly the tools the server has", async () => {
    const r = await talk(setup(true), [{ method: "tools/list" }]);
    const real: string[] = r[0].result.tools.map((t: { name: string }) => t.name);
    const doc = readFileSync(join(import.meta.dirname, "..", "..", "..", "docs", "MCP.md"), "utf8");
    const section = /^## Tools\s*$([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(doc)?.[1];
    expect(section, 'docs/MCP.md needs a "## Tools" section').toBeDefined();
    const documented = [...section!.matchAll(/^- `([A-Za-z0-9_]+)`/gm)].map((m) => m[1]!);
    for (const name of real) expect(documented, `docs/MCP.md does not mention tool ${name}`).toContain(name);
    for (const name of documented) expect(real, `docs/MCP.md names ${name}, which is not a tool`).toContain(name);
  });

  it("status and tasks show the project and the open questions", async () => {
    const r = await talk(setup(true), [call("status"), call("tasks")]);
    expect(text(r[0])).toContain("```");
    expect(text(r[1])).toContain("1 open");
    expect(text(r[1])).toContain("T1 First task");
    expect(text(r[1])).toContain("d1");
  });

  const tasksCall = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "tasks", arguments: {} } };
  type ToolReply = { error?: unknown; result: { isError?: boolean; content: { text: string }[] } };

  it("tasks replies isError, not -32603, when roboto.toml is damaged", () => {
    // serve checks the config once at start, so call the handlers directly after damaging it.
    const dir = setup(true);
    const tools = handlers({ dir, now: () => NOW, who: "x" });
    writeFileSync(join(dir, "roboto.toml"), "backlog = [[[ not toml\n");
    const r = respond(tools, tasksCall) as ToolReply;
    expect(r.error).toBeUndefined();
    expect(r.result.isError).toBe(true);
    expect(r.result.content[0]!.text).toContain("roboto.toml is not valid TOML");
  });

  it("tasks replies isError, not -32603, when roboto.toml is missing", () => {
    const dir = setup(true);
    const tools = handlers({ dir, now: () => NOW, who: "x" });
    rmSync(join(dir, "roboto.toml"));
    const r = respond(tools, tasksCall) as ToolReply;
    expect(r.error).toBeUndefined();
    expect(r.result.isError).toBe(true);
    expect(r.result.content[0]!.text).toContain("roboto.toml");
  });

  /** A guard decision `d1` with its options rearranged. */
  function withOptions(arrange: (options: Decision["options"]) => Decision["options"]) {
    const dir = setup(true);
    const d = decisionFor({ code: "guard", message: "Msg.", task: "T1" }, { id: "d1", now: NOW })!;
    saveDecision(dir, { ...d, options: arrange(d.options) });
    return { dir, options: d.options };
  }
  const saved = (dir: string) => JSON.parse(readFileSync(join(dir, ".roboto", "decisions", "d1.json"), "utf8"));

  it("tasks numbers the choices the way answer_decision reads them, with Other as 0", async () => {
    const otherFirst = (o: Decision["options"]) => [o.at(-1)!, ...o.slice(0, -1)];
    const { dir, options } = withOptions(otherFirst);
    const [list] = await talk(dir, [call("tasks")]);
    const listed = [...text(list).matchAll(/^ {4}(\d+)\. (.+)$/gm)].map((m) => ({ n: m[1]!, label: m[2]! }));
    expect(listed.map((l) => l.n)).toEqual(["1", "2", "3", "0"]);
    expect(listed.at(-1)!.label).toContain("0 <message>");

    for (const { n, label } of listed.filter((l) => l.n !== "0")) {
      const fresh = withOptions(otherFirst).dir;
      const [r] = await talk(fresh, [call("answer_decision", { id: "d1", answer: n })]);
      expect(r.result.isError).toBeUndefined();
      expect(saved(fresh).answer.choice).toBe(options.find((o) => o.label === label)!.key);
    }

    await talk(dir, [call("answer_decision", { id: "d1", answer: "0 do it by hand" })]);
    expect(saved(dir).answer).toMatchObject({ choice: options.find((o) => o.action === "other")!.key, text: "do it by hand" });
  });

  it("tasks does not offer 0 when a decision has no other option", async () => {
    const { dir } = withOptions((o) => o.filter((x) => x.action !== "other"));
    const [list] = await talk(dir, [call("tasks")]);
    expect(text(list)).toContain("    1. ");
    expect(text(list)).not.toMatch(/^ {4}0\. /m);
  });

  it("ask writes to the inbox", async () => {
    const dir = setup(true);
    const r = await talk(dir, [call("ask", { text: "add a README" }), call("ask", {})]);
    expect(text(r[0])).toContain("Queued");
    expect(readFileSync(join(dir, ".roboto", "inbox.md"), "utf8")).toContain("add a README");
    expect(r[1].result.isError).toBe(true);
  });

  it("answer_decision accepts a number and refuses a second answer", async () => {
    const dir = setup(true);
    const r = await talk(dir, [call("answer_decision", { id: "d1", answer: "2" }), call("answer_decision", { id: "d1", answer: "2" })]);
    expect(r[0].result.isError).toBeUndefined();
    expect(text(r[0])).toContain("answered d1");
    expect(text(r[0])).not.toContain("undefined");
    expect(r[1].result.isError).toBe(true);
    expect(text(r[1])).toContain("already");
    const saved = JSON.parse(readFileSync(join(dir, ".roboto", "decisions", "d1.json"), "utf8"));
    expect(saved.answer.by).toBe("mcp-test");
  });

  it("answer_decision says what the answer did, like decideCommand", async () => {
    for (const answer of ["1", "2", "please reword it"]) {
      const printed: string[] = [];
      decideCommand(setup(true), "d1", answer, "cli-test", NOW, { line: (s = "") => printed.push(s) });
      expect(printed).toHaveLength(2);
      const r = await talk(setup(true), [call("answer_decision", { id: "d1", answer })]);
      expect(text(r[0])).toBe(printed.join("\n"));
    }
  });

  it("answer_decision falls back to the choice key when the option has no label", async () => {
    const dir = setup(true);
    const d = decisionFor({ code: "guard", message: "Msg.", task: "T1" }, { id: "d2", now: NOW })!;
    saveDecision(dir, { ...d, options: d.options.map((o) => ({ ...o, label: undefined })) } as unknown as typeof d);
    const r = await talk(dir, [call("answer_decision", { id: "d2", answer: "1" })]);
    expect(r[0].result.isError).toBeUndefined();
    expect(text(r[0])).toMatch(/^answered d2: \S+/);
    expect(text(r[0])).not.toContain("undefined");
  });

  it("answer_decision accepts free text", async () => {
    const dir = setup(true);
    const r = await talk(dir, [call("answer_decision", { id: "d1", answer: "please reword it" })]);
    expect(text(r[0])).toContain("please reword it");
    expect(text(r[0])).not.toContain("undefined");
    expect(readFileSync(join(dir, "backlog.md"), "utf8")).toContain("the owner says: please reword it");
  });

  it("refuses a bad id, a bare 0, an unknown tool and a path-like id", async () => {
    const dir = setup(true);
    const r = await talk(dir, [call("answer_decision", { id: "nope", answer: "1" }), call("answer_decision", { id: "../x", answer: "1" }), call("answer_decision", { id: "d1", answer: "0" }), call("nothing")]);
    expect(r[0].result.isError).toBe(true);
    expect(r[1].result.isError).toBe(true);
    expect(r[2].result.isError).toBe(true);
    expect(r[3].error.code).toBe(-32602);
    expect(existsSync(join(dir, ".roboto", "decisions", "d1.json"))).toBe(true);
  });

  it("answers a bad line with a parse error and an unknown method with an error", async () => {
    const dir = setup(true);
    const input = new PassThrough();
    const lines: string[] = [];
    const done = serve({ dir, now: () => NOW, who: "x" }, input, { write: (s) => lines.push(s) });
    input.write("not json\n" + JSON.stringify({ jsonrpc: "2.0", id: 1, method: "bogus" }) + "\n");
    input.end();
    await done;
    const r = lines.join("").trim().split("\n").map((l) => JSON.parse(l));
    expect(r[0].error.code).toBe(-32700);
    expect(r[1].error.code).toBe(-32601);
  });

  it("sends a string error message when a handler throws something that is not an Error", async () => {
    const dir = setup(true);
    try {
      boom.active = true;
      boom.value = "plain string failure";
      const [a] = await talk(dir, [call("status")]);
      expect(a.error.code).toBe(-32603);
      expect(typeof a.error.message).toBe("string");
      expect(a.error.message).toContain("plain string failure");
      boom.value = undefined;
      const [b] = await talk(dir, [call("status")]);
      expect(b.error.code).toBe(-32603);
      expect(typeof b.error.message).toBe("string");
    } finally {
      boom.active = false;
    }
  });

  it("survives lines that are not objects and bad tools/call params", async () => {
    const dir = setup(true);
    const input = new PassThrough();
    const lines: string[] = [];
    const done = serve({ dir, now: () => NOW, who: "x" }, input, { write: (s) => lines.push(s) });
    const rpc = (o: object) => JSON.stringify({ jsonrpc: "2.0", ...o });
    input.write(["null", "42", "[]", '"x"', rpc({ id: 1, method: "tools/call", params: null }), rpc({ id: 2, method: "tools/call", params: { name: "status", arguments: "x" } }), rpc({ id: 3, method: "tools/list" })].join("\n") + "\n");
    input.end();
    await done;
    const r = lines.join("").trim().split("\n").map((l) => JSON.parse(l));
    expect(r).toHaveLength(7);
    for (const i of [0, 1, 2, 3]) {
      expect(r[i].error.code).toBe(-32600);
      expect(r[i].id).toBeNull();
    }
    expect(r[4].id).toBe(1);
    expect(r[4].error.code).toBe(-32602);
    expect(r[5].id).toBe(2);
    expect(r[5].error.code).toBe(-32602);
    expect(r[6].id).toBe(3);
    expect(r[6].result.tools).toHaveLength(4);
  });
  it("tools/call rejects params that are missing or not an object", () => {
    for (const params of [undefined, "x", ["status"], 5]) {
      const r = respond([], { jsonrpc: "2.0", id: 7, method: "tools/call", ...(params === undefined ? {} : { params }) });
      expect(r?.id).toBe(7);
      expect((r?.error as { code: number }).code).toBe(-32602);
      expect((r?.error as { message: string }).message).toContain("params must be an object");
    }
  });

  it("tools/call rejects arguments that are an array, null or a number", () => {
    const tools = [{ name: "t", description: "", inputSchema: {}, run: () => "ran" }];
    for (const args of [[], ["a"], null, 5]) {
      const r = respond(tools as never, { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "t", arguments: args } });
      expect(r?.id).toBe(8);
      expect((r?.error as { code: number }).code).toBe(-32602);
      expect((r?.error as { message: string }).message).toContain("arguments must be an object");
    }
  });

  it("tools/call rejects a tool name that is missing or not a string", () => {
    const tools = [{ name: "t", description: "", inputSchema: {}, run: () => "ran" }];
    for (const name of [undefined, 5, null, ["t"]]) {
      const r = respond(tools as never, { jsonrpc: "2.0", id: 9, method: "tools/call", params: name === undefined ? {} : { name } });
      expect(r?.id).toBe(9);
      expect((r?.error as { code: number }).code).toBe(-32602);
      expect((r?.error as { message: string }).message).toContain("unknown tool");
    }
  });
});
