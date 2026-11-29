import { describe, expect, it } from "vitest";
import { FakeJira, MCP_TOOLS, commentFor, createMcpJiraClient, type CallTool } from "../src/index.js";

describe("commentFor", () => {
  it("started", () => {
    expect(commentFor({ type: "started", ticket: "P-1", taskKey: "A-1" })).toEqual({ ticket: "P-1", body: "Roboto started working on A-1." });
  });
  it("merged links the commit", () => {
    const sha = "abcdef1234567890";
    expect(commentFor({ type: "merged", ticket: "P-1", taskKey: "A-1", sha, repoUrl: "https://github.com/o/r/" }).body).toBe(`Roboto merged A-1. Merge commit: https://github.com/o/r/commit/${sha}`);
    expect(commentFor({ type: "merged", ticket: "P-1", taskKey: "A-1", sha }).body).toContain("abcdef1");
  });
  it("blocked gives the reason", () => {
    expect(commentFor({ type: "blocked", ticket: "P-1", taskKey: "A-1", reason: "guard" })).toEqual({ ticket: "P-1", body: "Roboto is blocked on A-1 and needs a human: guard" });
  });
});

describe("addComment", () => {
  it("fake stores comments per ticket", async () => {
    const f = new FakeJira({ tickets: [{ id: "P-1", summary: "s", description: "", labels: [], status: "todo" }] });
    await f.addComment("P-1", "one");
    await f.addComment("P-1", "two");
    expect(f.comments["P-1"]).toEqual(["one", "two"]);
    await expect(f.addComment("P-9", "x")).rejects.toThrow(/no such ticket/);
  });
  it("mcp calls the comment tool", async () => {
    const calls: { name: string; args: Record<string, unknown> }[] = [];
    const callTool: CallTool = async (name, args) => (calls.push({ name, args }), {});
    await createMcpJiraClient({ callTool, project: "P" }).addComment("P-1", "hi");
    expect(calls).toEqual([{ name: MCP_TOOLS.comment, args: { issueIdOrKey: "P-1", commentBody: "hi" } }]);
  });
});
