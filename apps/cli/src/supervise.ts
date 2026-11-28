import { spawn } from "node:child_process";
import { HEALTHY_AFTER_MS, RESTART_EXIT, superviseDecision, type SuperviseState } from "@roboto/core";
import { entryOf, rollback } from "./promote.js";

export interface Child {
  /** Resolves with the exit code (null for a signal). */
  exited: Promise<number | null>;
  kill(): void;
}

export interface SuperviseOptions {
  dir: string;
  runner: string;
  fake: boolean;
  start?: (entry: string, dir: string, fake: boolean) => Child;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Milliseconds, monotonic enough for run lengths. */
  clock: () => number;
  now: () => Date;
  signal: AbortSignal;
  log: (s: string) => void;
  /** Stop after this many restarts (tests). */
  maxStarts?: number;
}

export const realStart = (entry: string, dir: string, fake: boolean): Child => {
  const p = spawn(process.execPath, [entry, "--no-spiders", "run", dir, "--foreground", ...(fake ? ["--fake"] : [])], { cwd: dir, stdio: "inherit", env: { ...process.env, ROBOTO_SUPERVISED: "1" } });
  return { exited: new Promise((done) => (p.on("close", (c) => done(c)), p.on("error", () => done(1)))), kill: () => void p.kill("SIGTERM") };
};

/**
 * Keeps Roboto running: starts it from the runner, starts it again when it ends, and goes back to the old
 * version when a new one will not stay up. Returns when Roboto stopped cleanly or a stop was asked for.
 */
export async function supervise(o: SuperviseOptions): Promise<number> {
  const start = o.start ?? realStart;
  let state: SuperviseState = { quickCrashes: 0, unconfirmed: false, stopRequested: false };
  let starts = 0;
  for (;;) {
    if (o.signal.aborted) return 0;
    const began = o.clock();
    o.log(`starting Roboto (${entryOf(o.runner)})`);
    const child = start(entryOf(o.runner), o.dir, o.fake);
    const onAbort = () => child.kill();
    o.signal.addEventListener("abort", onAbort, { once: true });
    const code = await child.exited;
    o.signal.removeEventListener("abort", onAbort);
    const ranMs = o.clock() - began;
    starts++;
    if (state.unconfirmed && ranMs >= HEALTHY_AFTER_MS) state = { ...state, unconfirmed: false, quickCrashes: 0 };
    state = { ...state, stopRequested: o.signal.aborted };
    const d = superviseDecision({ code, ranMs }, state);
    if (d.action === "stop") {
      o.log(`Roboto is not restarting: ${d.why}`);
      return 0;
    }
    if (d.action === "rollback") {
      const ok = rollback(o.runner, o.now);
      o.log(ok ? `going back to the previous version: ${d.why}` : `${d.why}, and there is no previous version to go back to`);
      state = { quickCrashes: 0, unconfirmed: false, stopRequested: false };
      if (!ok) return 1;
      continue;
    }
    o.log(`${d.why}${d.delayMs ? `; waiting ${Math.round(d.delayMs / 1000)}s` : ""}`);
    state = { ...state, quickCrashes: d.quickCrashes, unconfirmed: code === RESTART_EXIT ? true : state.unconfirmed };
    if (o.maxStarts !== undefined && starts >= o.maxStarts) return 0;
    if (d.delayMs > 0) await o.sleep(d.delayMs, o.signal);
  }
}
