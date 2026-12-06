import { describe, expect, it } from "vitest";
import { globToRegExp, matchesAny } from "../src/glob.js";
import { ALWAYS_PROTECTED } from "../src/pipeline.js";

describe("glob rules", () => {
  it("`**` in the middle matches zero or more folders", () => {
    const g = ["a/**/b.ts"];
    expect(matchesAny("a/b.ts", g)).toBe(true);
    expect(matchesAny("a/x/y/b.ts", g)).toBe(true);
    expect(matchesAny("ab.ts", g)).toBe(false);
    expect(matchesAny("a/xb.ts", g)).toBe(false);
  });

  it("`?` is exactly one character and never `/`", () => {
    const g = ["a?.ts"];
    expect(matchesAny("ab.ts", g)).toBe(true);
    expect(matchesAny("a.ts", g)).toBe(false);
    expect(matchesAny("abc.ts", g)).toBe(false);
    expect(matchesAny("a/.ts", g)).toBe(false);
  });

  it("`*` does not cross `/`", () => {
    expect(matchesAny("src/a.ts", ["src/*.ts"])).toBe(true);
    expect(matchesAny("src/x/a.ts", ["src/*.ts"])).toBe(false);
    expect(matchesAny("src/x/a.ts", ["src/**"])).toBe(true);
  });

  it("protects .roboto/** and roboto.toml", () => {
    const g = [...ALWAYS_PROTECTED];
    expect(matchesAny(".roboto/state.json", g)).toBe(true);
    expect(matchesAny(".roboto/a/b/c", g)).toBe(true);
    expect(matchesAny("roboto.toml", g)).toBe(true);
    expect(matchesAny(".git/config", g)).toBe(true);
    expect(matchesAny("sub/roboto.toml", g)).toBe(false);
    expect(matchesAny("roboto.toml.bak", g)).toBe(false);
    expect(matchesAny("xroboto.toml", g)).toBe(false);
    expect(matchesAny("robotoxtoml", g)).toBe(false);
  });

  it("treats regex-special characters literally", () => {
    for (const name of ["a+b", "a(b)", "a[b]", "a$b", "a^b", "a|b", "a{b}", "a\\b"]) {
      expect(globToRegExp(name).test(name)).toBe(true);
    }
    expect(matchesAny("aab", ["a+b"])).toBe(false);
    expect(matchesAny("ab", ["a|b"])).toBe(false);
    expect(matchesAny("a", ["a|b"])).toBe(false);
    expect(matchesAny("b", ["[b]"])).toBe(false);
    expect(matchesAny("[b]", ["[b]"])).toBe(true);
    expect(matchesAny("a.ts", ["a.ts"])).toBe(true);
    expect(matchesAny("axts", ["a.ts"])).toBe(false);
    expect(matchesAny("dir (1)/f$.ts", ["dir (1)/f$.ts"])).toBe(true);
  });

  it("ignores a leading ./ on the path", () => {
    expect(matchesAny("./roboto.toml", ["roboto.toml"])).toBe(true);
    expect(matchesAny("./.roboto/x", [".roboto/**"])).toBe(true);
    expect(matchesAny("./src/a.ts", ["src/*.ts"])).toBe(true);
  });

  // Before normalisation: `././a`, `/a/b`, `a/../b` and `a\b` all returned false against `a`, `a/b`, `b`.
  it("normalises ./, leading /, .. and backslashes", () => {
    expect(matchesAny("./a/b", ["a/b"])).toBe(true);
    expect(matchesAny("././a", ["a"])).toBe(true);
    expect(matchesAny("/a/b", ["a/b"])).toBe(true);
    expect(matchesAny("a/../b", ["b"])).toBe(true);
    expect(matchesAny("a/../b", ["a/b"])).toBe(false);
    expect(matchesAny("a\\b", ["a/b"])).toBe(true);
  });

  it("does not let odd paths slip past protected globs", () => {
    const g = [...ALWAYS_PROTECTED];
    expect(matchesAny("src/../roboto.toml", g)).toBe(true);
    expect(matchesAny("src/../.roboto/x", g)).toBe(true);
    expect(matchesAny(".roboto\\x", g)).toBe(true);
    expect(matchesAny("./.roboto/x", g)).toBe(true);
    expect(matchesAny("/roboto.toml", g)).toBe(true);
    expect(matchesAny("a/./../roboto.toml", g)).toBe(true);
    expect(matchesAny("sub/../sub/roboto.toml", g)).toBe(false);
  });

  it("keeps a .. that climbs above the root, so it matches no in-repo glob", () => {
    expect(matchesAny("../roboto.toml", ["roboto.toml"])).toBe(false);
    expect(matchesAny("a/../../b", ["b"])).toBe(false);
    expect(matchesAny("../a", ["a"])).toBe(false);
  });
});
