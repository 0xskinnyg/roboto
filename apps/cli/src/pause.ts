import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { STATE_DIR, type Out } from "./commands.js";

export const PAUSE_FILE = "PAUSE";

export function pause(dir: string, out: Out): void {
  const root = resolve(dir);
  mkdirSync(join(root, STATE_DIR), { recursive: true });
  writeFileSync(join(root, STATE_DIR, PAUSE_FILE), `paused ${new Date().toISOString()}\n`);
  out.line("paused: a running `roboto run` stops starting new runs after the current one. `roboto resume` lifts it.");
}

export function resume(dir: string, out: Out): void {
  const file = join(resolve(dir), STATE_DIR, PAUSE_FILE);
  if (existsSync(file)) {
    unlinkSync(file);
    out.line("resumed.");
  } else out.line("it was not paused.");
}
