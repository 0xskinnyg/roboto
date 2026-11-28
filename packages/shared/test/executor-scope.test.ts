import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseAgentFile } from "../src/index.js";

describe("the bundled executor's write scope", () => {
  const spec = parseAgentFile(readFileSync(join(__dirname, "../../../agents/executor.md"), "utf8"), "executor.md");
  it("covers the code and tests of every package and app, and nothing broader", () => {
    expect(spec.owns).toEqual(["src/**", "test/**", "tests/**", "package.json", "packages/*/src/**", "packages/*/test/**", "apps/*/src/**", "apps/*/test/**"]);
  });
  it("does not own the files that define the rules: the agents, the spec, the protected docs, the config", () => {
    for (const p of ["agents/**", "SPEC.md", "CLAUDE.md", "docs/DECISIONS.md", "roboto.toml", "backlog.md", "pnpm-lock.yaml", ".roboto/**"]) expect(spec.owns).not.toContain(p);
  });
});
