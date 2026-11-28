import { execFileSync } from "node:child_process";
import { accessSync, constants, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const script = join(root, "scripts", "benchmark.sh");
const doc = readFileSync(join(root, "docs", "BENCHMARK.md"), "utf8");
const ids = [...doc.matchAll(/^\| (T\d+) \|/gm)].map((m) => m[1] as string);

describe("scripts/benchmark.sh", () => {
  it("exists, is executable and fails on any error", () => {
    expect(() => accessSync(script, constants.X_OK)).not.toThrow();
    expect(readFileSync(script, "utf8")).toContain("set -euo pipefail");
  });

  it("--dry-run exits 0 and plans every task of the doc", () => {
    expect(ids.length).toBeGreaterThanOrEqual(5);
    const out = execFileSync("bash", [script, "--dry-run", "--model", "sonnet"], { encoding: "utf8", env: { ...process.env, ANTHROPIC_API_KEY: "" } });
    for (const id of ids) expect(out).toContain(`task ${id}:`);
    expect(out).toContain("sonnet");
  });
});

describe("docs/BENCHMARK.md", () => {
  it("has no result yet", () => {
    expect(doc).toMatch(/## Results\s+No run yet\./);
  });
});

describe("README.md", () => {
  it("contains no benchmark figures", () => {
    const readme = readFileSync(join(root, "README.md"), "utf8");
    expect(readme).not.toMatch(/(tokens|dollars|\$\d[\d.]*)\s+per\s+(passing|merged)\s+task/i);
    expect(readme).not.toMatch(/\d\s*%\s+(cheaper|less|fewer)/i);
  });
});
