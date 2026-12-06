import { existsSync, mkdirSync, readdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { RESTART_EXIT } from "@roboto/core";
import { entryOf, promote, rollback } from "../src/promote.js";
import { defaultSelf, ensureDev, isSelfDir, readSelf, robotoHome, writeSelf, type Sh } from "../src/self.js";
import { supervise, type Child } from "../src/supervise.js";

const tmp = () => mkdtempSync(join(tmpdir(), "roboto-selftest-"));
const NOW = () => new Date("2026-11-28T12:00:00Z");

/** A dev clone that looks built: dist, agents and a cli package.json. */
function dev() {
  const d = tmp();
  mkdirSync(join(d, "apps/cli/dist"), { recursive: true });
  mkdirSync(join(d, "agents"));
  writeFileSync(join(d, "apps/cli/dist/roboto.mjs"), "// new\n");
  writeFileSync(join(d, "agents/executor.md"), "x");
  writeFileSync(join(d, "apps/cli/package.json"), JSON.stringify({ dependencies: { "@anthropic-ai/claude-agent-sdk": "1.0.0", commander: "1" } }));
  return d;
}
const oldRunner = () => {
  const r = join(tmp(), "runner");
  mkdirSync(join(r, "apps/cli/dist"), { recursive: true });
  writeFileSync(join(r, "apps/cli/dist/roboto.mjs"), "// old\n");
  return r;
};
const shOk = (calls: string[] = [], failOn = ""): Sh => (cmd, args) => {
  const line = `${cmd} ${args.join(" ")}`;
  calls.push(line);
  if (failOn && line.includes(failOn)) return { code: 1, out: `boom in ${failOn}` };
  return { code: 0, out: line.includes("--version") ? "0.0.9" : "ok" };
};

describe("home and config", () => {
  it("lives in ROBOTO_HOME or ~/.roboto", () => {
    expect(robotoHome({ ROBOTO_HOME: "/x/h" })).toBe("/x/h");
    expect(robotoHome({ HOME: "/u" })).toBe("/u/.roboto");
  });
  it("defaults next to the home, honours overrides, and round-trips", () => {
    const h = tmp();
    const c = defaultSelf(h, {}, "git@github.com:o/r.git");
    expect(c).toEqual({ origin: "git@github.com:o/r.git", dev: join(h, "dev"), runner: join(h, "runner") });
    expect(defaultSelf(h, { ROBOTO_DEV_DIR: "/d", ROBOTO_ORIGIN: "u" }, "x")).toMatchObject({ dev: "/d", origin: "u" });
    expect(readSelf(h)).toBeNull();
    writeSelf(h, c);
    expect(readSelf(h)).toEqual(c);
    expect(isSelfDir(h, c.dev)).toBe(true);
    expect(isSelfDir(h, "/elsewhere")).toBe(false);
  });
  it("ignores a broken self.json", () => {
    const h = tmp();
    writeFileSync(join(h, "self.json"), "{nope");
    expect(readSelf(h)).toBeNull();
  });
});

describe("ensureDev", () => {
  it("clones when missing and says so", () => {
    const calls: string[] = [];
    const base = tmp();
    const msg = ensureDev({ origin: "https://x/y.git", dev: join(base, "dev"), runner: "r" }, shOk(calls));
    expect(calls[0]).toContain("clone https://x/y.git");
    expect(msg).toContain("cloned");
  });
  it("refuses to clone without an origin, and reports a failed clone", () => {
    expect(() => ensureDev({ origin: "", dev: join(tmp(), "d"), runner: "r" }, shOk())).toThrow(/GitHub address/);
    expect(() => ensureDev({ origin: "u", dev: join(tmp(), "d"), runner: "r" }, shOk([], "clone"))).toThrow(/could not clone/);
  });
});

describe("promote", () => {
  it("builds, proves the new build starts, swaps it in and keeps the old one", () => {
    const d = dev(), r = oldRunner();
    const calls: string[] = [];
    const res = promote({ dev: d, runner: r, sh: shOk(calls), now: NOW });
    expect(res).toEqual({ ok: true, version: "0.0.9" });
    expect(calls.map((c) => c.split(" ")[0] + " " + c.split(" ")[1])).toEqual(["pnpm install", "pnpm build", "npm install", "node " + entryOf(r + ".next"), "node " + entryOf(r + ".next")]);
    expect(readFileSync(entryOf(r), "utf8")).toBe("// new\n");
    expect(readFileSync(entryOf(r + ".prev"), "utf8")).toBe("// old\n");
    expect(existsSync(r + ".next")).toBe(false);
    const pkg = JSON.parse(readFileSync(join(r, "package.json"), "utf8"));
    expect(Object.keys(pkg.dependencies)).toEqual(["@anthropic-ai/claude-agent-sdk"]);
  });
  it.each(["pnpm install", "pnpm build", "npm install", "--version", " status "])("leaves the running version alone when %s fails", (failOn) => {
    const d = dev(), r = oldRunner();
    const res = promote({ dev: d, runner: r, sh: shOk([], failOn), now: NOW });
    expect(res.ok).toBe(false);
    expect(readFileSync(entryOf(r), "utf8")).toBe("// old\n");
    expect(existsSync(r + ".prev")).toBe(false);
  });
  it("still reports success, and says so, when only the promoted.json note cannot be written", () => {
    const d = dev(), r = oldRunner();
    const said: string[] = [];
    // A directory named promoted.json in the new build makes the note's write fail after the swap.
    const sh: Sh = (cmd, args, cwd) => {
      if (args.includes("status")) mkdirSync(join(r + ".next", "promoted.json"));
      return shOk()(cmd, args, cwd);
    };
    const res = promote({ dev: d, runner: r, sh, now: NOW, log: (s) => said.push(s) });
    expect(res).toEqual({ ok: true, version: "0.0.9" });
    expect(said.some((s) => s.includes("could not write promoted.json"))).toBe(true);
    expect(readFileSync(entryOf(r), "utf8")).toBe("// new\n");
    expect(readFileSync(entryOf(r + ".prev"), "utf8")).toBe("// old\n");
    expect(existsSync(r + ".next")).toBe(false);
    expect(readdirSync(r).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });
  it("works for the first runner, when there is no old one", () => {
    const d = dev();
    const r = join(tmp(), "runner");
    expect(promote({ dev: d, runner: r, sh: shOk(), now: NOW }).ok).toBe(true);
    expect(existsSync(entryOf(r))).toBe(true);
  });
});

describe("rollback", () => {
  it("puts the previous runner back and keeps the bad one for a look", () => {
    const d = dev(), r = oldRunner();
    promote({ dev: d, runner: r, sh: shOk(), now: NOW });
    expect(rollback(r, NOW)).toBe(true);
    expect(readFileSync(entryOf(r), "utf8")).toBe("// old\n");
    expect(readFileSync(entryOf(r + ".bad"), "utf8")).toBe("// new\n");
  });
  it("says no when there is nothing to go back to", () => expect(rollback(oldRunner(), NOW)).toBe(false));
  it("leaves no temp file behind after a promote and after a rollback", () => {
    const d = dev(), r = oldRunner();
    promote({ dev: d, runner: r, sh: shOk(), now: NOW });
    expect(existsSync(join(r, "promoted.json"))).toBe(true);
    expect(readdirSync(r).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    expect(rollback(r, NOW)).toBe(true);
    expect(existsSync(join(r, "rolled-back.json"))).toBe(true);
    expect(readdirSync(r).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });
});

describe("supervise", () => {
  const harness = (codes: (number | null)[], opts: { ran?: number; runner?: string } = {}) => {
    let t = 0;
    const slept: number[] = [];
    const started: string[] = [];
    const ctl = new AbortController();
    const log: string[] = [];
    const run = supervise({
      dir: "/p", runner: opts.runner ?? oldRunner(), fake: false, signal: ctl.signal, now: NOW, log: (s) => void log.push(s),
      clock: () => t,
      sleep: async (ms) => void slept.push(ms),
      start: (entry): Child => {
        started.push(entry);
        const code = codes[started.length - 1];
        t += opts.ran ?? 1000;
        return { exited: Promise.resolve(code === undefined ? 0 : code), kill: () => {} };
      },
    });
    return { run, slept, started, log, ctl };
  };

  it("stops when Roboto stops cleanly", async () => {
    const h = harness([0]);
    expect(await h.run).toBe(0);
    expect(h.started).toHaveLength(1);
  });
  it("restarts at once after a version switch and then goes on", async () => {
    const h = harness([RESTART_EXIT, 0]);
    await h.run;
    expect(h.started).toHaveLength(2);
    expect(h.slept).toEqual([]);
  });
  it("waits ten minutes after a stop that needs a person, then tries again", async () => {
    const h = harness([1, 0]);
    await h.run;
    expect(h.slept).toEqual([600_000]);
  });
  it("backs off after crashes", async () => {
    const h = harness([2, 2, 2, 0]);
    await h.run;
    expect(h.slept).toEqual([5000, 10_000, 20_000]);
  });
  it("goes back to the old version when the new one crashes twice at once", async () => {
    const r = oldRunner();
    promote({ dev: dev(), runner: r, sh: shOk(), now: NOW });
    const h = harness([RESTART_EXIT, 2, 2, 0], { runner: r });
    await h.run;
    expect(h.log.some((l) => l.includes("going back to the previous version"))).toBe(true);
    expect(readFileSync(entryOf(r), "utf8")).toBe("// old\n");
    expect(h.started).toHaveLength(4);
  });
  it("gives up when it must go back and cannot", async () => {
    const h = harness([RESTART_EXIT, 2, 2, 2]);
    expect(await h.run).toBe(1);
  });
  it("a requested stop ends it and stops the child", async () => {
    const ctl = new AbortController();
    let killed = false;
    const code = await supervise({
      dir: "/p", runner: oldRunner(), fake: false, signal: ctl.signal, now: NOW, log: () => {}, clock: () => 0, sleep: async () => {},
      start: () => {
        setTimeout(() => ctl.abort(), 0);
        return { exited: new Promise((done) => ctl.signal.addEventListener("abort", () => done(null))), kill: () => void (killed = true) };
      },
    });
    expect(code).toBe(0);
    expect(killed).toBe(true);
  });
});

import { execFileSync } from "node:child_process";
import { aheadOfOrigin } from "../src/git.js";

describe("aheadOfOrigin", () => {
  const g = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...a], { cwd, encoding: "utf8" });
  it("counts commits GitHub does not have, and is zero without an origin", () => {
    const bare = tmp();
    g(bare, "init", "-q", "--bare", "-b", "main");
    const w = tmp();
    g(w, "init", "-q", "-b", "main");
    g(w, "config", "user.name", "T");
    g(w, "config", "user.email", "t@example.com");
    expect(aheadOfOrigin(w)).toBe(0);
    writeFileSync(join(w, "a"), "1");
    g(w, "add", "-A");
    g(w, "commit", "-qm", "one");
    g(w, "remote", "add", "origin", bare);
    g(w, "push", "-q", "origin", "main");
    expect(aheadOfOrigin(w)).toBe(0);
    writeFileSync(join(w, "a"), "2");
    g(w, "commit", "-qam", "two");
    writeFileSync(join(w, "a"), "3");
    g(w, "commit", "-qam", "three");
    expect(aheadOfOrigin(w)).toBe(2);
  }, 30_000);
});
