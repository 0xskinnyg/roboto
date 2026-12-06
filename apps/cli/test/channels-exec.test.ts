import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { realExec } from "../src/channels.js";

const dir = () => mkdtempSync(join(tmpdir(), "roboto-exec-"));

describe("realExec", () => {
  it("rejects with the exit code and the end of stderr", async () => {
    const err = await realExec("echo first >&2; echo last-line >&2; exit 3", "", {}).then(
      () => undefined,
      (e: Error) => e,
    );
    expect(err?.message).toContain("exited 3");
    expect(err?.message).toContain("last-line");
  });

  it("keeps the message short when a command prints 1 MB to stderr", async () => {
    const err = await realExec("head -c 1048576 /dev/zero | tr '\\0' x >&2; echo END >&2; exit 1", "", {}).then(
      () => undefined,
      (e: Error) => e,
    );
    expect(err?.message).toContain("exited 1");
    expect(err?.message).toContain("END");
    expect(err!.message.length).toBeLessThan(300);
  });

  it("resolves when the command exits 0", async () => {
    await expect(realExec("cat >/dev/null", "hello", {})).resolves.toBeUndefined();
  });

  it("kills the whole process tree on timeout", async () => {
    const marker = join(dir(), "survived");
    // The inner shell would create the marker after 1s if it were left running.
    const err = await realExec(`(sleep 1; touch '${marker}') & wait`, "", {}, 200).then(
      () => undefined,
      (e: Error) => e,
    );
    expect(err?.message).toContain("timed out");
    await new Promise((r) => setTimeout(r, 1500));
    expect(existsSync(marker)).toBe(false);
  });
});
