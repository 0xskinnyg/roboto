import { lstatSync, statSync, mkdirSync, mkdtempSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { commandLink, entryOf, pointCommandAt } from "../src/promote.js";

function world() {
  const d = mkdtempSync(join(tmpdir(), "roboto-link-"));
  const runner = join(d, "runner");
  mkdirSync(join(runner, "apps", "cli", "dist"), { recursive: true });
  writeFileSync(entryOf(runner), "#!/usr/bin/env node\n");
  const old = join(d, "old.mjs");
  writeFileSync(old, "");
  const link = join(d, "bin-roboto");
  return { d, runner, old, link };
}

describe("the roboto command follows the promoted runner", () => {
  it("moves a symlink that pointed at an older checkout to the runner", () => {
    const w = world();
    symlinkSync(w.old, w.link);
    expect(pointCommandAt(w.link, w.runner)).toBe(true);
    expect(readlinkSync(w.link)).toBe(entryOf(w.runner));
  });

  it("makes the runner's entry executable, so the command can run", () => {
    const w = world();
    symlinkSync(w.old, w.link);
    pointCommandAt(w.link, w.runner);
    expect(statSync(entryOf(w.runner)).mode & 0o111).not.toBe(0);
  });

  it("leaves a real file alone", () => {
    const w = world();
    writeFileSync(w.link, "mine");
    expect(pointCommandAt(w.link, w.runner)).toBe(false);
    expect(lstatSync(w.link).isSymbolicLink()).toBe(false);
  });

  it("creates nothing when there is no command yet, or no built runner", () => {
    const w = world();
    expect(pointCommandAt(w.link, w.runner)).toBe(false);
    symlinkSync(w.old, w.link);
    expect(pointCommandAt(w.link, join(w.d, "missing"))).toBe(false);
    expect(readlinkSync(w.link)).toBe(w.old);
  });

  it("finds the command in ROBOTO_BIN_DIR", () => {
    expect(commandLink({ ROBOTO_BIN_DIR: "/x/bin" })).toBe("/x/bin/roboto");
  });
});
