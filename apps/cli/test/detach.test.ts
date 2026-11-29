import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { RUN_LOG, detachRun } from "../src/detach.js";

type SpawnFn = NonNullable<Parameters<typeof detachRun>[0]["spawnFn"]>;

function fakeSpawn(opts: { throws?: Error } = {}) {
  const calls: { cmd: string; args: string[]; options: Record<string, unknown> }[] = [];
  const child = Object.assign(new EventEmitter(), { unrefCalled: false, unref() { this.unrefCalled = true; } });
  const spawnFn = ((cmd: string, args: string[], options: Record<string, unknown>) => {
    if (opts.throws) throw opts.throws;
    calls.push({ cmd, args, options });
    return child;
  }) as unknown as SpawnFn;
  return { spawnFn, calls, child };
}

const tmp = () => mkdtempSync(join(tmpdir(), "roboto-detach-"));

describe("detachRun", () => {
  it("starts `run <dir> --foreground` in the workspace, detached, with stdio not inherited", () => {
    const dir = tmp();
    const { spawnFn, calls, child } = fakeSpawn();
    detachRun({ dir, fake: false, entry: "/x/roboto.mjs", spawnFn });
    expect(calls).toHaveLength(1);
    const { cmd, args, options } = calls[0]!;
    expect(cmd).toBe(process.execPath);
    expect(args.slice(-5)).toEqual(["/x/roboto.mjs", "--no-spiders", "run", resolve(dir), "--foreground"]);
    expect(args).not.toContain("--fake");
    expect(options.detached).toBe(true);
    expect(options.cwd).toBe(resolve(dir));
    const stdio = options.stdio as unknown[];
    expect(stdio[0]).toBe("ignore");
    expect(stdio[1]).toEqual(expect.any(Number));
    expect(stdio[2]).toBe(stdio[1]);
    expect(stdio).not.toContain("inherit");
    expect(child.unrefCalled).toBe(true);
  });

  it("passes --fake, and uses `start` when supervising", () => {
    const { spawnFn, calls } = fakeSpawn();
    detachRun({ dir: tmp(), fake: true, entry: "e.mjs", supervise: true, spawnFn });
    const args = calls[0]!.args;
    expect(args).toContain("start");
    expect(args).not.toContain("run");
    expect(args[args.length - 1]).toBe("--fake");
  });

  it("creates the log under the workspace's .roboto folder", () => {
    const dir = tmp();
    detachRun({ dir, fake: false, entry: "e.mjs", spawnFn: fakeSpawn().spawnFn });
    expect(existsSync(join(dir, ".roboto", RUN_LOG))).toBe(true);
  });

  it("reports an error event as a clear message, not an uncaught exception", () => {
    const dir = tmp();
    const { spawnFn, child } = fakeSpawn();
    const messages: string[] = [];
    detachRun({ dir, fake: false, entry: "e.mjs", spawnFn, onError: (m) => messages.push(m) });
    expect(() => child.emit("error", new Error("spawn ENOENT"))).not.toThrow();
    expect(messages).toEqual([`Could not start Roboto in ${resolve(dir)}: spawn ENOENT`]);
  });

  it("turns a thrown spawn error into a clear message", () => {
    const dir = tmp();
    const { spawnFn } = fakeSpawn({ throws: new Error("EACCES") });
    expect(() => detachRun({ dir, fake: false, entry: "e.mjs", spawnFn })).toThrow(`Could not start Roboto in ${resolve(dir)}: EACCES`);
  });
});
