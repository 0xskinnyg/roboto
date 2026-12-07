import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { realSleep } from "../src/run.js";

const MAX_TIMER_MS = 2_147_483_647;
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

describe("realSleep", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const start = (signal: AbortSignal) => {
    const state = { done: false };
    void realSleep(THIRTY_DAYS_MS, signal).then(() => (state.done = true));
    return state;
  };

  it("waits the full time when it is longer than one timer allows", async () => {
    const state = start(new AbortController().signal);
    await vi.advanceTimersByTimeAsync(MAX_TIMER_MS);
    expect(state.done).toBe(false);
    await vi.advanceTimersByTimeAsync(THIRTY_DAYS_MS - MAX_TIMER_MS - 1);
    expect(state.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(state.done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ends at once on an abort during a later piece", async () => {
    const abort = new AbortController();
    const state = start(abort.signal);
    await vi.advanceTimersByTimeAsync(MAX_TIMER_MS + 1000);
    expect(state.done).toBe(false);
    abort.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(state.done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
