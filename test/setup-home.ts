import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

// Test infrastructure: every test file gets its own throwaway HOME and ROBOTO_HOME,
// so no test can read or write the real ~/.roboto.
const saved = { HOME: process.env.HOME, ROBOTO_HOME: process.env.ROBOTO_HOME };
const root = mkdtempSync(join(tmpdir(), "roboto-test-"));
const home = join(root, "home");
const robotoHome = join(root, "roboto-home");
mkdirSync(home);
mkdirSync(robotoHome);
process.env.HOME = home;
process.env.ROBOTO_HOME = robotoHome;

afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(root, { recursive: true, force: true });
});
