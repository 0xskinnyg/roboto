import { describe, expect, it } from "vitest";
import { timedFetch, type TimedFetchFn } from "../src/timed-fetch.js";

const init = { method: "GET", headers: {} };
const ok = { ok: true, status: 200, text: async () => "hi", json: async () => ({}) };

describe("timedFetch", () => {
  it("rejects with a clear message naming the host, not the URL, when the server never answers", async () => {
    const hung: TimedFetchFn = () => new Promise(() => {}); // ignores the signal on purpose
    const f = timedFetch(20, hung);
    const err = await f("https://example.atlassian.net/rest?token=SECRET", init).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/timed out/);
    expect((err as Error).message).toContain("example.atlassian.net");
    expect((err as Error).message).not.toContain("SECRET");
  });

  it("reports a timeout when the fetch honours the signal and rejects with an abort error", async () => {
    const honours: TimedFetchFn = (_u, i) => new Promise((_, rej) => i.signal?.addEventListener("abort", () => rej(new Error("The operation was aborted"))));
    await expect(timedFetch(20, honours)("https://discord.com/api", init)).rejects.toThrow(/timed out after 0\.02s/);
  });

  it("passes a fast response through", async () => {
    const f = timedFetch(1000, async () => ok);
    expect(await f("https://discord.com/api", init)).toBe(ok);
  });

  it("lets a caller abort through, and does not call it a timeout", async () => {
    const honours: TimedFetchFn = (_u, i) => new Promise((_, rej) => i.signal?.addEventListener("abort", () => rej(i.signal?.reason)));
    const c = new AbortController();
    const p = timedFetch(5000, honours)("https://discord.com/api", { ...init, signal: c.signal });
    c.abort(new Error("stopped by user"));
    await expect(p).rejects.toThrow("stopped by user");
  });
});
