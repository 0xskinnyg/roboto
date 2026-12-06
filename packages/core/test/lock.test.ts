import { describe, expect, it } from "vitest";
import { lockState, parseLock, renderLock, type LockInfo } from "../src/index.js";

const NOW = new Date("2026-11-27T12:00:00Z");
const info = (heartbeatAt: string): LockInfo => ({ pid: 42, startedAt: "2026-11-27T10:00:00Z", heartbeatAt });
const alive = () => true;

describe("lockState", () => {
  it("no lock is free", () => expect(lockState(null, NOW, alive)).toEqual({ state: "free" }));
  it("a fresh heartbeat from a live process is held", () => {
    expect(lockState(info("2026-11-27T11:59:45Z"), NOW, alive).state).toBe("held");
  });
  it("a process that is gone leaves a stale lock, however fresh the heartbeat", () => {
    expect(lockState(info("2026-11-27T11:59:59Z"), NOW, () => false)).toMatchObject({ state: "stale", why: "process 42 is gone" });
  });
  it("a heartbeat older than two minutes is stale, even from a live process id (reused or hung)", () => {
    expect(lockState(info("2026-11-27T11:57:00Z"), NOW, alive)).toMatchObject({ state: "stale", why: "no heartbeat for 180s" });
    expect(lockState(info("2026-11-27T11:58:00Z"), NOW, alive).state).toBe("held"); // exactly two minutes: still held
  });
  it("a heartbeat that cannot be read is stale", () => {
    expect(lockState(info("not a date"), NOW, alive).state).toBe("stale");
  });
  it("a heartbeat far in the future is stale, and says so", () => {
    expect(lockState(info("2026-11-27T13:00:00Z"), NOW, alive)).toMatchObject({ state: "stale", why: "heartbeat is 3600s in the future" });
  });
  it("a small clock skew ahead is still held; only more than two minutes ahead is stale", () => {
    expect(lockState(info("2026-11-27T12:00:05Z"), NOW, alive).state).toBe("held");
    expect(lockState(info("2026-11-27T12:02:00Z"), NOW, alive).state).toBe("held");
    expect(lockState(info("2026-11-27T12:02:01Z"), NOW, alive).state).toBe("stale");
  });
});

describe("lock file", () => {
  it("round-trips, and damage means no lock", () => {
    const i = info("2026-11-27T11:59:45Z");
    expect(parseLock(renderLock(i))).toEqual(i);
    for (const bad of ["", "{", "[]", '{"pid":"x"}', '{"pid":1}']) expect(parseLock(bad)).toBeNull();
  });
  it("refuses a process id that is not a positive integer", () => {
    const at = "2026-11-27T11:59:45Z";
    for (const pid of [0, -1, 1.5]) expect(parseLock(JSON.stringify({ pid, startedAt: at, heartbeatAt: at }))).toBeNull();
    expect(parseLock(JSON.stringify({ pid: 1, startedAt: at, heartbeatAt: at }))?.pid).toBe(1);
  });
});
