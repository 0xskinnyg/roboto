import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run, type Env } from "../src/main.js";
import { SPIDER_HANGING, SPIDER_SMALL, banner, crowd, wordmark } from "../src/spiders.js";

function harness(env: NodeJS.ProcessEnv = {}, isTTY = false) {
  const out: string[] = [];
  const err: string[] = [];
  const io: Env = {
    stdout: { write: (s) => out.push(s), isTTY },
    stderr: { write: (s) => err.push(s) },
    env,
    now: () => new Date("2026-11-27T12:00:00Z"),
  };
  return { io, out: () => out.join(""), err: () => err.join("") };
}

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "roboto-"));
  execFileSync("git", ["init", "-q", dir]);
  return dir;
}

describe("spiders", () => {
  it("draws the spiders in plain ascii", () => {
    for (const line of [...SPIDER_SMALL, ...SPIDER_HANGING, ...crowd().split("\n")]) {
      expect(line).toMatch(/^[\x20-\x7e]*$/);
    }
  });

  it("fits an 80 column terminal", () => {
    for (const line of banner().split("\n")) expect([...line].length).toBeLessThanOrEqual(80);
    for (const line of crowd(72).split("\n")) expect([...line].length).toBeLessThanOrEqual(80);
  });

  it("spells ROBOTO in two rows of equal width", () => {
    const [a, b] = wordmark();
    expect([...a].length).toBe([...b].length);
    expect([...a].length).toBe(6 * 3 + 5);
  });
});

describe("starting as a program", () => {
  it("starts whatever its file is called, including through a symlink", () => {
    const main = join(__dirname, "..", "src", "main.ts");
    const link = join(mkdtempSync(join(tmpdir(), "roboto-link-")), "anything.ts");
    symlinkSync(main, link);
    // Node plus tsx's loader: no pnpm, no shell, no stdin, and a hard time limit,
    // so a slow machine fails this test instead of hanging the whole suite.
    const r = spawnSync(process.execPath, ["--import", "tsx", link, "--version"], {
      cwd: join(__dirname, "..", "..", ".."),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 45_000,
      // A temp home, so the machine's daily cap cannot affect the result.
      env: { ...process.env, ROBOTO_HOME: mkdtempSync(join(tmpdir(), "roboto-home-")) },
    });
    // One object, so a failure shows the exit status, the signal (a timeout is
    // SIGTERM) and stderr, not just an empty stdout.
    expect({ status: r.status, signal: r.signal, stdout: r.stdout.trim(), stderr: r.stderr }).toEqual({
      status: 0,
      signal: null,
      stdout: "0.0.1",
      stderr: "",
    });
  }, 60_000);
});

describe("roboto", () => {
  it("shows the banner with no arguments", async () => {
    const h = harness();
    expect(await run([], h.io)).toBe(0);
    expect(h.out()).toContain("█▀█");
    expect(h.out()).toMatch(/[\u2800-\u28ff]{20}/); // the spider scene
    expect(h.out()).toContain("roboto init <repo>");
  });

  it("drops the art with --no-spiders", async () => {
    const h = harness();
    expect(await run(["--no-spiders"], h.io)).toBe(0);
    expect(h.out()).not.toContain("o.o");
    expect(h.out()).toContain("roboto 0.0.1");
  });

  it("colors only on a terminal, and never with NO_COLOR", async () => {
    const tty = harness({}, true);
    await run([], tty.io);
    expect(tty.out()).toContain("\u001b[1m");
    const piped = harness();
    await run([], piped.io);
    expect(piped.out()).not.toContain("\u001b[");
    const nocolor = harness({ NO_COLOR: "1" }, true);
    await run([], nocolor.io);
    expect(nocolor.out()).not.toContain("\u001b[");
  });

  it("prints its version", async () => {
    const h = harness();
    expect(await run(["--version"], h.io)).toBe(0);
    expect(h.out().trim()).toBe("0.0.1");
  });

  it("init writes the config once, and keeps an existing one", async () => {
    const dir = repo();
    const a = harness();
    expect(await run(["init", dir], a.io)).toBe(0);
    expect(existsSync(join(dir, "roboto.toml"))).toBe(true);
    expect(existsSync(join(dir, ".roboto"))).toBe(true);
    writeFileSync(join(dir, "roboto.toml"), "step_delay_seconds = 60\n");
    const b = harness();
    expect(await run(["init", dir], b.io)).toBe(0);
    expect(b.out()).toContain("already exists");
    expect(readFileSync(join(dir, "roboto.toml"), "utf8")).toBe("step_delay_seconds = 60\n");
  });

  it("init keeps .roboto out of git status, once, without touching .gitignore", async () => {
    const dir = repo();
    await run(["init", dir], harness().io);
    await run(["init", dir], harness().io);
    const exclude = readFileSync(join(dir, ".git", "info", "exclude"), "utf8");
    expect(exclude.split("\n").filter((l) => l === ".roboto/")).toHaveLength(1);
    expect(existsSync(join(dir, ".gitignore"))).toBe(false);
    expect(execFileSync("git", ["status", "--porcelain", "-uall"], { cwd: dir, encoding: "utf8" })).toBe("?? roboto.toml\n");
  });

  it("init refuses a folder that is not a git repository", async () => {
    const dir = mkdtempSync(join(tmpdir(), "roboto-"));
    const h = harness();
    expect(await run(["init", dir], h.io)).toBe(1);
    expect(h.err()).toContain("not a git repository");
    expect(existsSync(join(dir, "roboto.toml"))).toBe(false);
  });

  it("status reads the config", async () => {
    const dir = repo();
    await run(["init", dir], harness().io);
    const h = harness();
    expect(await run(["status", dir], h.io)).toBe(0);
    expect(h.out()).toContain("$0.00 of $5.00 on 2026-11-27 UTC");
    expect(h.out()).toContain("non-stop (no rest between tasks)");
  });

  it("status explains a missing or broken config instead of crashing", async () => {
    const dir = repo();
    const missing = harness();
    expect(await run(["status", dir], missing.io)).toBe(1);
    expect(missing.err()).toContain("roboto init");
    writeFileSync(join(dir, "roboto.toml"), "max_review_rounds = 0\n");
    const broken = harness();
    expect(await run(["status", dir], broken.io)).toBe(1);
    expect(broken.err()).toContain("max_review_rounds");
  });
});

describe("README", () => {
  it("lists every command the CLI accepts as `roboto <name>`", async () => {
    const h = harness();
    await run(["--help"], h.io);
    const text = h.out() + h.err();
    const section = text.split("Commands:\n")[1] ?? "";
    const names = section
      .split("\n")
      .map((l) => /^ {2}([a-z][\w-]*)/.exec(l)?.[1])
      .filter((n): n is string => n !== undefined && n !== "help");
    expect(names.length).toBeGreaterThan(10);
    const readme = readFileSync(join(__dirname, "..", "..", "..", "README.md"), "utf8");
    const missing = names.filter((n) => !readme.includes(`roboto ${n}`));
    expect(missing, `README.md does not mention these commands as \`roboto <name>\`: ${missing.join(", ")}`).toEqual([]);
  });
});
