import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SECRETS_FILE, loadSecrets, parseSecrets, saveSecret, withSecrets } from "../src/secrets.js";

describe("secrets", () => {
  let home: string;
  beforeEach(() => { home = join(mkdtempSync(join(tmpdir(), "roboto-secrets-")), "home"); });
  afterEach(() => rmSync(join(home, ".."), { recursive: true, force: true }));

  it("an unset env key does not hide the saved secret", () => {
    saveSecret(home, "A_KEY", "file");
    const env = withSecrets({ A_KEY: undefined, OTHER: "x" }, home);
    expect(env.A_KEY).toBe("file");
    expect(env.OTHER).toBe("x");
  });

  it("a real env value wins over the file", () => {
    saveSecret(home, "A_KEY", "file");
    expect(withSecrets({ A_KEY: "env" }, home).A_KEY).toBe("env");
  });

  it("saveSecret then parseSecrets round-trips", () => {
    saveSecret(home, "A_KEY", "one=two");
    saveSecret(home, "B_KEY", "three");
    expect(loadSecrets(home)).toEqual({ A_KEY: "one=two", B_KEY: "three" });
    expect(parseSecrets("A_KEY=1\nB_KEY=2\n")).toEqual({ A_KEY: "1", B_KEY: "2" });
  });

  it("keeps leading and trailing spaces of a saved value", () => {
    saveSecret(home, "MY_TOKEN", " a b ");
    expect(loadSecrets(home).MY_TOKEN).toBe(" a b ");
  });

  it("parses CRLF line endings without a trailing \\r", () => {
    expect(parseSecrets("A_KEY=one\r\nB_KEY=two\r\n")).toEqual({ A_KEY: "one", B_KEY: "two" });
  });

  it("parseSecrets skips names saveSecret would refuse", () => {
    expect(parseSecrets("A=1\nlower=2\nOK_NAME=3\n")).toEqual({ OK_NAME: "3" });
  });

  it("null removes a secret", () => {
    saveSecret(home, "A_KEY", "x");
    saveSecret(home, "B_KEY", "y");
    saveSecret(home, "A_KEY", null);
    expect(loadSecrets(home)).toEqual({ B_KEY: "y" });
  });

  it("rejects invalid names and line breaks", () => {
    for (const name of ["bad name", "a_key", "A", "1ABC", ""]) expect(() => saveSecret(home, name, "x")).toThrow();
    expect(() => saveSecret(home, "A_KEY", "a\nB_KEY=c")).toThrow();
    expect(() => saveSecret(home, "A_KEY", "a\rb")).toThrow();
  });

  it("file is 0600 and folder is 0700", () => {
    saveSecret(home, "A_KEY", "x");
    expect(statSync(join(home, SECRETS_FILE)).mode & 0o777).toBe(0o600);
    expect(statSync(home).mode & 0o777).toBe(0o700);
  });
});
