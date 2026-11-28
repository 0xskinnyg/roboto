import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const unit = readFileSync(join(root, "scripts", "roboto.service"), "utf8");
const lines = unit.split("\n").map((l) => l.trim());
const value = (key: string) => lines.find((l) => l.startsWith(`${key}=`))?.slice(key.length + 1);

describe("scripts/roboto.service", () => {
  it("has the three systemd sections", () => {
    for (const s of ["[Unit]", "[Service]", "[Install]"]) expect(lines).toContain(s);
  });

  it("waits for the network", () => {
    expect(value("After")).toContain("network-online.target");
  });

  it("runs roboto run in the foreground as the roboto user", () => {
    expect(value("User")).toBe("roboto");
    expect(value("WorkingDirectory")).toBeTruthy();
    expect(value("ExecStart")).toMatch(/roboto\.mjs run --foreground/);
  });

  it("reads its environment from a file and restarts on failure", () => {
    expect(value("EnvironmentFile")).toBe("/etc/roboto/roboto.env");
    expect(value("Restart")).toBe("on-failure");
    expect(value("RestartSec")).toBeTruthy();
  });

  it("is enabled for multi-user boot", () => {
    expect(value("WantedBy")).toBe("multi-user.target");
  });
});

describe("docs/DEPLOY.md", () => {
  const doc = readFileSync(join(root, "docs", "DEPLOY.md"), "utf8");
  it.each(["roboto doctor", "ANTHROPIC_API_KEY", "deploy key", "Node 22", "systemctl enable", "user.email"])("mentions %s", (t) => {
    expect(doc.toLowerCase()).toContain(t.toLowerCase());
  });
  it("mentions roboto doctor via the bundle", () => {
    expect(doc).toContain("roboto.mjs doctor");
  });
});
