import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { sep } from "node:path";
import { describe, expect, it } from "vitest";

const under = (p: string | undefined, dir: string): boolean => {
  if (!p) return false;
  const real = realpathSync(p);
  const base = realpathSync(dir);
  return real.startsWith(base + sep);
};

describe("test home isolation", () => {
  it("keeps ROBOTO_HOME under the OS temp dir", () => {
    expect(under(process.env.ROBOTO_HOME, tmpdir())).toBe(true);
  });
  it("keeps HOME under the OS temp dir", () => {
    expect(under(process.env.HOME, tmpdir())).toBe(true);
  });
});
