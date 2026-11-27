import { describe, expect, it } from "vitest";
import { AgentFileError, parseAgentFile } from "../src/index.js";

const OK = `---
name: executor
model: sonnet
maxTurns: 40
maxBudgetUsd: 1.5
permissionMode: bypassPermissions
tools: [Read, Edit]
disallowedTools: ["Bash(git push*)"]
owns: ["src/**"]
---
You implement one task.
`;

describe("agent files", () => {
  it("reads the frontmatter and the prompt", () => {
    const a = parseAgentFile(OK, "executor.md");
    expect(a.name).toBe("executor");
    expect(a.maxTurns).toBe(40);
    expect(a.tools).toEqual(["Read", "Edit"]);
    expect(a.disallowedTools).toEqual(["Bash(git push*)"]);
    expect(a.prompt).toBe("You implement one task.");
  });

  it("fills in defaults", () => {
    const a = parseAgentFile("---\nname: x\nmodel: sonnet\n---\nHi", "x.md");
    expect(a.maxTurns).toBe(30);
    expect(a.maxBudgetUsd).toBe(0.5);
    expect(a.permissionMode).toBe("default");
    expect(a.tools).toEqual([]);
  });

  it("refuses a file with no frontmatter", () => {
    expect(() => parseAgentFile("just text", "x.md")).toThrow(/frontmatter/);
  });

  it("names the bad field", () => {
    expect(() => parseAgentFile("---\nname: x\nmodel: sonnet\nmaxTurns: 0\n---\nHi", "x.md")).toThrow(/maxTurns/);
    expect(() => parseAgentFile("---\nname: x\nmodel: sonnet\npermissionMode: yolo\n---\nHi", "x.md")).toThrow(/permissionMode/);
    expect(() => parseAgentFile("---\nname: x\nmodel: sonnet\ntypo: 1\n---\nHi", "x.md")).toThrow(AgentFileError);
  });

  it("requires the name to match the file name", () => {
    expect(() => parseAgentFile(OK, "dispatcher.md")).toThrow(/must match the file name/);
  });

  it("refuses an empty prompt and broken YAML", () => {
    expect(() => parseAgentFile("---\nname: x\nmodel: sonnet\n---\n  \n", "x.md")).toThrow(/prompt/);
    expect(() => parseAgentFile("---\nname: [x\n---\nHi", "x.md")).toThrow(/not valid YAML/);
  });
});
