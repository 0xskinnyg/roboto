import { createInterface } from "node:readline";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { numbered, parseBacklog } from "@roboto/core";
import { UserError, loadConfig } from "./commands.js";
import { handleCommand } from "./control.js";
import { answerDecision, followUp, listOpen } from "./decisions.js";
import { appendInbox } from "./inbox.js";

export interface McpDeps {
  dir: string;
  now: () => Date;
  /** Recorded as the one who answered a decision. */
  who: string;
}

interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run: (args: Record<string, unknown>) => string;
}

const str = (args: Record<string, unknown>, key: string): string => {
  const v = args[key];
  if (typeof v !== "string" || !v.trim()) throw new UserError(`${key} is required (a non-empty string)`);
  return v.trim();
};

/** The four tools, with no transport. Errors are thrown as UserError. */
export function handlers(d: McpDeps): Tool[] {
  const none = { type: "object", properties: {}, additionalProperties: false };
  return [
    { name: "status", description: "Budget, last step and roles of the Roboto in this repository", inputSchema: none, run: () => handleCommand("!status", d) ?? "" },
    {
      name: "tasks",
      description: "Open and done task counts, what is ready next, what needs the owner, and the open questions (ids for answer_decision)",
      inputSchema: none,
      run: () => {
        const file = join(resolve(d.dir), loadConfig(d.dir).backlog);
        const tasks = parseBacklog(existsSync(file) ? readFileSync(file, "utf8") : "");
        const open = listOpen(d.dir).map((q) => {
          const choices = numbered(q).map((o, i) => `    ${i + 1}. ${o.label}`);
          const other = q.options.find((o) => o.action === "other");
          if (other) choices.push(`    0. ${other.label} (answer with: 0 <message>)`);
          return [`• ${q.id} ${q.question}`, ...choices].join("\n");
        });
        return [handleCommand("!tasks", d) ?? `${tasks.length} tasks`, open.length ? "Open questions:\n" + open.join("\n") : "No open questions."].join("\n");
      },
    },
    {
      name: "ask",
      description: "Tell Roboto what to do: it becomes a task at the top of the backlog before the next run",
      inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false },
      run: (a) => {
        appendInbox(d.dir, str(a, "text"));
        return "Queued. It becomes a task at the top of the backlog before the next run.";
      },
    },
    {
      name: "answer_decision",
      description: "Answer a question Roboto asked: a choice number, or free text",
      inputSchema: { type: "object", properties: { id: { type: "string" }, answer: { type: "string" } }, required: ["id", "answer"], additionalProperties: false },
      run: (a) => {
        const done = answerDecision(d.dir, str(a, "id"), str(a, "answer"), d.who, d.now());
        const choice = done.answer?.choice;
        const said = done.answer?.text ?? done.options.find((o) => o.key === choice)?.label ?? choice ?? "(no text)";
        return `answered ${done.id}: ${said}\n${followUp(d.dir, done)}`;
      },
    },
  ];
}

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** The id of a message, or null when there is none to read. Never throws. */
const idOf = (msg: unknown): string | number | null => {
  const id = isObject(msg) ? msg.id : undefined;
  return typeof id === "string" || typeof id === "number" ? id : null;
};

/** One JSON-RPC message in, the reply out (undefined for notifications). */
export function respond(tools: Tool[], msg: Json): Json | undefined {
  const raw = msg.id;
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string" && typeof raw !== "number") {
    return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "invalid request: id must be a string or a number" } };
  }
  const id: string | number = raw;
  const ok = (result: unknown): Json => ({ jsonrpc: "2.0", id, result });
  const fail = (code: number, message: string): Json => ({ jsonrpc: "2.0", id, error: { code, message } });
  switch (msg.method) {
    case "initialize": {
      const asked = isObject(msg.params) ? msg.params.protocolVersion : undefined;
      return ok({ protocolVersion: typeof asked === "string" ? asked : "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "roboto", version: "0.0.1" } });
    }
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case "tools/call": {
      const p = msg.params;
      if (!isObject(p)) return fail(-32602, "invalid params: params must be an object");
      const tool = tools.find((t) => t.name === p.name);
      if (!tool) return fail(-32602, `unknown tool ${String(p.name)}`);
      if (p.arguments !== undefined && !isObject(p.arguments)) return fail(-32602, "invalid params: arguments must be an object");
      try {
        return ok({ content: [{ type: "text", text: tool.run(p.arguments ?? {}) }] });
      } catch (e) {
        if (!(e instanceof UserError)) throw e;
        return ok({ isError: true, content: [{ type: "text", text: e.message }] });
      }
    }
    default:
      return fail(-32601, `method not found: ${String(msg.method)}`);
  }
}

/** MCP over stdio: one JSON message per line. Resolves when stdin ends. Refuses to start unless `[mcp_serve] enabled = true`. */
export async function serve(d: McpDeps, stdin: NodeJS.ReadableStream, stdout: { write(s: string): unknown }): Promise<void> {
  if (!loadConfig(d.dir).mcp_serve.enabled) {
    throw new UserError("roboto mcp serve is off. Enable it with [mcp_serve] enabled = true in roboto.toml");
  }
  const tools = handlers(d);
  const send = (m: Json) => void stdout.write(JSON.stringify(m) + "\n");
  const rl = createInterface({ input: stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
      continue;
    }
    if (!isObject(msg)) {
      send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "invalid request: not a JSON object" } });
      continue;
    }
    try {
      const r = respond(tools, msg);
      if (r) send(r);
    } catch (e) {
      send({ jsonrpc: "2.0", id: idOf(msg), error: { code: -32603, message: e instanceof Error ? e.message : String(e) } });
    }
  }
}
