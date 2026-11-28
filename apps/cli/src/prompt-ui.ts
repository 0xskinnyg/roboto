/** The bare-`roboto` prompt screen: a pure renderer and a pure parser for what the user types. */

import { spiderFrame } from "./prompt-art.js";

export const PROMPT_COMMANDS = ["status", "pause", "resume", "stop", "tasks", "help"] as const;
export type PromptCommandName = (typeof PROMPT_COMMANDS)[number];

export type PromptInput =
  | { kind: "command"; name: PromptCommandName }
  | { kind: "ask"; text: string }
  | { kind: "empty" }
  | { kind: "unknown"; name: string };

export function parsePromptInput(line: string): PromptInput {
  const text = line.trim();
  if (text === "") return { kind: "empty" };
  if (!text.startsWith("/")) return { kind: "ask", text };
  const name = (text.slice(1).split(/\s+/, 1)[0] ?? "").toLowerCase();
  if ((PROMPT_COMMANDS as readonly string[]).includes(name)) {
    return { kind: "command", name: name as PromptCommandName };
  }
  return { kind: "unknown", name };
}

export interface PromptScreenInput {
  frame: number;
  status: string;
  animate: boolean;
  width: number;
}

function clip(s: string, width: number): string {
  return s.length > width ? s.slice(0, Math.max(0, width)) : s;
}

/** The art, a status line and the prompt line, each clipped to `width` (the art is centred). */
export function renderPromptScreen(i: PromptScreenInput): string[] {
  const width = Math.max(1, Math.min(80, Math.floor(i.width)));
  const art = spiderFrame(i.frame, { animate: i.animate }).map((l) => {
    const pad = Math.max(0, Math.floor((width - l.length) / 2));
    return clip(" ".repeat(pad) + l.trimEnd(), width);
  });
  return [...art, "", clip(i.status, width), "> "];
}
