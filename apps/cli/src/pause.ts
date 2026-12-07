import { existsSync, mkdirSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { STATE_DIR, requireConfigFile, type Out } from "./commands.js";
import { writeFileAtomic } from "./store.js";

export const PAUSE_FILE = "PAUSE";

export function pause(dir: string, out: Out): void {
  const root = resolve(dir);
  requireConfigFile(root);
  mkdirSync(join(root, STATE_DIR), { recursive: true });
  writeFileAtomic(join(root, STATE_DIR, PAUSE_FILE), `paused ${new Date().toISOString()}\n`);
  out.line("paused: a running `roboto run` stops starting new runs after the current one. `roboto resume` lifts it.");
}

export function resume(dir: string, out: Out): void {
  const root = resolve(dir);
  requireConfigFile(root);
  const file = join(root, STATE_DIR, PAUSE_FILE);
  if (existsSync(file)) {
    unlinkSync(file);
    out.line("resumed.");
  } else out.line("it was not paused.");
}
