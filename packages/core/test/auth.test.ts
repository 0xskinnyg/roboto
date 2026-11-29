import { describe, expect, it } from "vitest";
import { authRequestMessage, detectAuthError, redactSecrets } from "../src/index.js";

describe("detectAuthError", () => {
  it.each([
    ["Error: No existing credentials found. Please run `vercel login`", "Vercel", "vercel login", "VERCEL_TOKEN"],
    ["vercel: Error! The specified token is not valid", "Vercel", "vercel login", "VERCEL_TOKEN"],
    ["An error occurred (ExpiredToken) when calling the GetCallerIdentity operation", "AWS", "aws sso login", "AWS_ACCESS_KEY_ID"],
    ["Unable to locate credentials. You can configure credentials by running aws configure", "AWS", "aws sso login", "AWS_ACCESS_KEY_ID"],
    ["remote: HTTP 401 Bad credentials", "GitHub", "gh auth login", "GH_TOKEN"],
    ["You are not logged into any GitHub hosts. Run gh auth login to authenticate.", "GitHub", "gh auth login", "GH_TOKEN"],
    ['{"type":"authentication_error","message":"invalid x-api-key"}', "Anthropic", "claude login", "ANTHROPIC_API_KEY"],
    ["ANTHROPIC_API_KEY: missing", "Anthropic", "claude login", "ANTHROPIC_API_KEY"],
    ["Invalid API key. Please run /login", "Anthropic", "claude login", "ANTHROPIC_API_KEY"],
  ])("%s", (out, service, command, envVar) => {
    expect(detectAuthError(out)).toEqual({ service, command, envVar });
  });

  it.each([
    "curl: HTTP 401 Unauthorized",
    "request failed with status code 403",
    "HTTP/1.1 403 Forbidden",
    "You are not logged in",
  ])("generic: %s", (out) => {
    const r = detectAuthError(out);
    expect(r).not.toBeNull();
    expect(r!.envVar).toBeUndefined();
    expect(r!.command).toContain("login");
  });

  it.each([
    "listening on port 4010",
    "src/app.ts:401:12 error TS2322: Type 'string' is not assignable",
    "Tests: 403 passed",
    "Error: ENOENT: no such file or directory",
    "",
    "ANTHROPIC_API_KEY=sk-ant-api03-ABCDEFGHIJKLMNOP1234",
    "loading aws credentials from env",
    "see https://github.com/acme/app/blob/main/src/a.ts#L401",
    "vercel build: 403 files",
    "@anthropic-ai/sdk build\nsrc/a.ts:401:12 error TS2322: Type 'string' is not assignable",
  ])("not an auth error: %s", (out) => {
    expect(detectAuthError(out)).toBeNull();
  });

  it("never returns or echoes a secret", () => {
    const secret = "sk-ant-api03-ABCDEFGHIJKLMNOP1234";
    const out = `401 Unauthorized\nANTHROPIC_API_KEY=${secret}\nAuthorization: Bearer abcdefghijklmnop123`;
    const r = detectAuthError(out);
    expect(r).not.toBeNull();
    expect(JSON.stringify(r)).not.toContain(secret);
    expect(authRequestMessage(r!)).not.toContain(secret);
  });
});

describe("redactSecrets", () => {
  it("masks token-looking strings", () => {
    const text = "key sk-ant-api03-ABCDEFGHIJKLMNOP1234 gh ghp_abcdefghijklmnopqrstuvwx AKIAABCDEFGHIJKLMNOP VERCEL_TOKEN=abc12345 Bearer abcdefghij1234";
    const out = redactSecrets(text);
    for (const s of ["ABCDEFGHIJKLMNOP1234", "ghp_abcdef", "AKIAABCDEFGHIJKLMNOP", "abc12345", "abcdefghij1234"]) expect(out).not.toContain(s);
    expect(out).toContain("VERCEL_TOKEN=[redacted]");
  });
  it("leaves plain text alone", () => {
    expect(redactSecrets("build failed in 3s")).toBe("build failed in 3s");
  });
});

describe("authRequestMessage", () => {
  it("names the command and variable and refuses the secret", () => {
    const m = authRequestMessage({ service: "Vercel", command: "vercel login", envVar: "VERCEL_TOKEN" });
    expect(m).toContain("vercel login");
    expect(m).toContain("export VERCEL_TOKEN=...");
    expect(m).toContain("Do not paste the secret");
  });
});
