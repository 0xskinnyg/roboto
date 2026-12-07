import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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

  const seed = (text: string) => {
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, SECRETS_FILE), text);
  };
  const text = () => readFileSync(join(home, SECRETS_FILE), "utf8");

  it("update, add and removal keep every unrelated line of a CRLF file", () => {
    seed("# mine\r\n\r\nexport X=1\r\nA_KEY=a\r\n#B_KEY=old\r\nB_KEY=b\r\n");
    saveSecret(home, "A_KEY", "a2");
    expect(text()).toBe("# mine\r\n\r\nexport X=1\r\nA_KEY=a2\r\n#B_KEY=old\r\nB_KEY=b\r\n");
    saveSecret(home, "C_KEY", "c");
    expect(text()).toBe("# mine\r\n\r\nexport X=1\r\nA_KEY=a2\r\n#B_KEY=old\r\nB_KEY=b\r\nC_KEY=c\r\n");
    saveSecret(home, "B_KEY", null);
    expect(text()).toBe("# mine\r\n\r\nexport X=1\r\nA_KEY=a2\r\n#B_KEY=old\r\nC_KEY=c\r\n");
    expect(loadSecrets(home)).toEqual({ A_KEY: "a2", C_KEY: "c" });
  });

  it("updates and removes every line of a repeated name", () => {
    seed("A_KEY=1\n# keep\nA_KEY=2\r\nB_KEY=b\nA_KEY=3");
    saveSecret(home, "A_KEY", "new");
    expect(text()).toBe("A_KEY=new\n# keep\nA_KEY=new\r\nB_KEY=b\nA_KEY=new");
    expect(loadSecrets(home)).toEqual({ A_KEY: "new", B_KEY: "b" });
    saveSecret(home, "A_KEY", null);
    expect(text()).toBe("# keep\nB_KEY=b\n");
    expect(loadSecrets(home)).toEqual({ B_KEY: "b" });
  });

  it("appends on its own line when the last line has no ending", () => {
    seed("# note");
    saveSecret(home, "A_KEY", "x");
    expect(text()).toBe("# note\nA_KEY=x\n");
    seed("# one\r\n# two");
    saveSecret(home, "A_KEY", "x");
    expect(text()).toBe("# one\r\n# two\r\nA_KEY=x\r\n");
  });

  it("file is 0600 and folder is 0700", () => {
    saveSecret(home, "A_KEY", "x");
    expect(statSync(join(home, SECRETS_FILE)).mode & 0o777).toBe(0o600);
    expect(statSync(home).mode & 0o777).toBe(0o700);
  });
});
