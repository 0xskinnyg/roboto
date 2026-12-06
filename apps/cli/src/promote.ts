import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { realSh, type Sh } from "./self.js";
import { writeFileAtomic } from "./store.js";

export const entryOf = (runner: string) => join(runner, "apps", "cli", "dist", "roboto.mjs");

/** Where the `roboto` command on the PATH lives (see scripts/install.sh). */
export const commandLink = (env: NodeJS.ProcessEnv = process.env): string => join(env.ROBOTO_BIN_DIR || join(homedir(), ".local", "bin"), "roboto");

/**
 * Points an existing `roboto` symlink at the runner, so the command you type is always the newest promoted build.
 * Only a symlink is moved: a real file, or no command at all, is left alone. Returns true when it moved the link.
 */
export function pointCommandAt(link: string, runner: string): boolean {
  try {
    if (!lstatSync(link).isSymbolicLink()) return false;
    const entry = entryOf(runner);
    if (!existsSync(entry)) return false;
    chmodSync(entry, 0o755); // a copy of the build loses its executable bit, and the shell then says "permission denied"
    const tmp = `${link}.${process.pid}.tmp`;
    rmSync(tmp, { force: true });
    symlinkSync(entry, tmp);
    renameSync(tmp, link);
    return true;
  } catch {
    return false;
  }
}

export interface PromoteOptions {
  /** The `roboto` command to repoint at the new runner once it is in place. Left alone when it is not a symlink. */
  bin?: string;
  /** The dev clone with the merged code. */
  dev: string;
  /** The runner folder in use; `<runner>.next` and `<runner>.prev` sit beside it. */
  runner: string;
  sh?: Sh;
  now: () => Date;
  log?: (s: string) => void;
}

export type PromoteResult = { ok: true; version: string } | { ok: false; step: string; message: string };

const fail = (step: string, message: string): PromoteResult => ({ ok: false, step, message });

/**
 * Builds the code in `dev` into `<runner>.next`, proves it starts, then swaps it in and keeps the old runner as `.prev`.
 * Nothing in the running runner is touched until the new one has passed. Any failure leaves things as they were.
 */
export function promote(o: PromoteOptions): PromoteResult {
  const sh = o.sh ?? realSh;
  const say = o.log ?? (() => {});
  const next = `${o.runner}.next`;
  const prev = `${o.runner}.prev`;

  say("  … building the new version");
  const install = sh("pnpm", ["install", "--frozen-lockfile"], o.dev);
  if (install.code !== 0) return fail("install", install.out);
  const build = sh("pnpm", ["build"], o.dev);
  if (build.code !== 0) return fail("build", build.out);

  try {
    rmSync(next, { recursive: true, force: true });
    mkdirSync(join(next, "apps", "cli", "dist"), { recursive: true });
    mkdirSync(join(next, "agents"), { recursive: true });
    cpSync(join(o.dev, "apps", "cli", "dist"), join(next, "apps", "cli", "dist"), { recursive: true });
    cpSync(join(o.dev, "agents"), join(next, "agents"), { recursive: true });
    const deps = (JSON.parse(readFileSync(join(o.dev, "apps", "cli", "package.json"), "utf8")) as { dependencies?: Record<string, string> }).dependencies ?? {};
    const keep = Object.fromEntries(Object.entries(deps).filter(([k]) => k === "@anthropic-ai/claude-agent-sdk" || k === "@openai/codex-sdk"));
    writeFileAtomic(join(next, "package.json"), JSON.stringify({ name: "roboto-runner", private: true, type: "module", dependencies: keep }) + "\n");
  } catch (e) {
    return fail("copy", e instanceof Error ? e.message : String(e));
  }
  const modules = sh("npm", ["install", "--omit=dev", "--no-audit", "--no-fund", "--silent"], next);
  if (modules.code !== 0) return fail("npm", modules.out);

  try {
    chmodSync(entryOf(next), 0o755);
  } catch (e) {
    return fail("copy", e instanceof Error ? e.message : String(e));
  }
  // Prove the new build starts and can read this repository before it replaces anything.
  const v = sh("node", [entryOf(next), "--version"], next);
  if (v.code !== 0 || v.out.trim() === "") return fail("verify", v.out || "the new build printed no version");
  const st = sh("node", [entryOf(next), "status", o.dev], next);
  if (st.code !== 0) return fail("verify", `status failed: ${st.out}`);

  try {
    rmSync(prev, { recursive: true, force: true });
    if (existsSync(o.runner)) renameSync(o.runner, prev);
    renameSync(next, o.runner);
  } catch (e) {
    // Put the old one back if the second rename failed.
    const message = e instanceof Error ? e.message : String(e);
    if (!existsSync(o.runner) && existsSync(prev)) {
      try {
        renameSync(prev, o.runner);
      } catch (e2) {
        return fail("swap", `${message} (the old runner could not be restored from ${prev}: ${e2 instanceof Error ? e2.message : String(e2)})`);
      }
    }
    return fail("swap", message);
  }
  say(`  … switched to version ${v.out.trim()}`);
  // The new build is live now. A note that cannot be written must not turn that into a failed swap.
  try {
    writeFileAtomic(join(o.runner, "promoted.json"), JSON.stringify({ at: o.now().toISOString(), version: v.out.trim() }) + "\n");
  } catch (e) {
    say(`  … could not write promoted.json (the new version is still in place): ${e instanceof Error ? e.message : String(e)}`);
  }
  if (o.bin && pointCommandAt(o.bin, o.runner)) say(`  … the roboto command now runs this version (${o.bin})`);
  return { ok: true, version: v.out.trim() };
}

/** Puts the previous runner back. False when there is none to go back to. */
export function rollback(runner: string, now: () => Date): boolean {
  const prev = `${runner}.prev`;
  if (!existsSync(prev)) return false;
  const bad = `${runner}.bad`;
  rmSync(bad, { recursive: true, force: true });
  if (existsSync(runner)) renameSync(runner, bad);
  renameSync(prev, runner);
  writeFileAtomic(join(runner, "rolled-back.json"), JSON.stringify({ at: now().toISOString() }) + "\n");
  return true;
}
