export interface TimedResponse {
  ok: boolean;
  status: number;
  text(): Promise<string>;
  json(): Promise<unknown>;
}
export type TimedInit = { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal };
export type TimedFetchFn = (url: string, init: TimedInit) => Promise<TimedResponse>;

export const DEFAULT_FETCH_TIMEOUT_MS = 30_000;

const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return "the server";
  }
};

/**
 * Wraps `fetch` so a hung server cannot block the caller forever. After `ms` the call rejects with
 * "request to <host> timed out after <n>s". The message names the host only, never the URL (tokens can sit in it).
 * The timeout is raced here as well as passed as a `signal`, so a fetch that ignores the signal still rejects.
 * A caller's own abort is passed through as it is and is not reported as a timeout.
 */
export function timedFetch(ms = DEFAULT_FETCH_TIMEOUT_MS, base: TimedFetchFn = fetch as unknown as TimedFetchFn): TimedFetchFn {
  return (url, init) => {
    const timeout = AbortSignal.timeout(ms);
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    const message = `request to ${hostOf(url)} timed out after ${ms / 1000}s`;
    return new Promise<TimedResponse>((resolve, reject) => {
      const onTimeout = () => reject(new Error(message));
      const onCaller = () => reject(init.signal?.reason ?? new Error("aborted"));
      if (init.signal?.aborted) return onCaller();
      timeout.addEventListener("abort", onTimeout, { once: true });
      init.signal?.addEventListener("abort", onCaller, { once: true });
      const cleanup = () => {
        timeout.removeEventListener("abort", onTimeout);
        init.signal?.removeEventListener("abort", onCaller);
      };
      base(url, { ...init, signal }).then(
        (r) => (cleanup(), resolve(r)),
        (e: unknown) => (cleanup(), reject(timeout.aborted && !init.signal?.aborted ? new Error(message) : e)),
      );
    });
  };
}
