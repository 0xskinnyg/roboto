import { describe, expect, it } from "vitest";
import { SPIDER_FRAME_COUNT, spiderFrame } from "../src/prompt-art.js";
import { PROMPT_COMMANDS, parsePromptInput, renderPromptScreen } from "../src/prompt-ui.js";

describe("prompt art", () => {
  it("has 2-3 frames, each line within 80 columns", () => {
    expect(SPIDER_FRAME_COUNT).toBeGreaterThanOrEqual(2);
    expect(SPIDER_FRAME_COUNT).toBeLessThanOrEqual(3);
    for (let i = 0; i < SPIDER_FRAME_COUNT; i++) {
      for (const line of spiderFrame(i, { animate: true })) expect(line.length).toBeLessThanOrEqual(80);
    }
  });
  it("animated frames differ and wrap", () => {
    const f = (i: number) => spiderFrame(i, { animate: true }).join("\n");
    expect(f(0)).not.toBe(f(1));
    expect(f(1)).not.toBe(f(2));
    expect(f(0)).not.toBe(f(2));
    expect(f(SPIDER_FRAME_COUNT)).toBe(f(0));
    expect(f(-1)).toBe(f(SPIDER_FRAME_COUNT - 1));
  });
  it("static mode always returns one frame", () => {
    const a = spiderFrame(0, { animate: false }).join("\n");
    expect(spiderFrame(1, { animate: false }).join("\n")).toBe(a);
    expect(spiderFrame(2, { animate: false }).join("\n")).toBe(a);
  });
});

describe("renderPromptScreen", () => {
  it("shows art, status and prompt within the width", () => {
    for (const width of [80, 60, 40]) {
      const out = renderPromptScreen({ frame: 1, status: "idle " + "x".repeat(100), animate: true, width });
      for (const l of out) expect(l.length).toBeLessThanOrEqual(width);
      expect(out.at(-1)).toBe("> ");
      expect(out.some((l) => l.startsWith("idle"))).toBe(true);
    }
  });
  it("is static when animate is false", () => {
    const r = (frame: number) => renderPromptScreen({ frame, status: "s", animate: false, width: 80 });
    expect(r(0)).toEqual(r(2));
  });
});

describe("parsePromptInput", () => {
  it("parses every command", () => {
    for (const name of PROMPT_COMMANDS) {
      expect(parsePromptInput(`/${name}`)).toEqual({ kind: "command", name });
    }
    expect(parsePromptInput("  /STATUS  ")).toEqual({ kind: "command", name: "status" });
  });
  it("plain text is an ask", () => {
    expect(parsePromptInput("  what is next? ")).toEqual({ kind: "ask", text: "what is next?" });
  });
  it("handles empty and unknown input", () => {
    expect(parsePromptInput("")).toEqual({ kind: "empty" });
    expect(parsePromptInput("   ")).toEqual({ kind: "empty" });
    expect(parsePromptInput("/nope now")).toEqual({ kind: "unknown", name: "nope" });
    expect(parsePromptInput("/")).toEqual({ kind: "unknown", name: "" });
  });
});
