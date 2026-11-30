import { describe, expect, it } from "vitest";
import { JiraRestClient, startWorker, type HttpFetch } from "../src/index.js";

const NOW = new Date("2026-11-30T10:00:00Z");
const backlog = "# Backlog\n- [ ] T1 First\n";

describe("a failed Jira call does not end the worker", () => {
  for (const mode of ["500", "reject"] as const) {
    it(`reports ${mode} and syncs again on the next pass`, async () => {
      let m: "500" | "reject" | "ok" = mode;
      const calls: string[] = [];
      const fetch: HttpFetch = async (url, init) => {
        calls.push(`${init.method} ${url}`);
        if (m === "reject") throw new Error("network down");
        if (m === "500") return { ok: false, status: 500, text: async () => "boom", json: async () => ({}) };
        return { ok: true, status: 200, text: async () => "{}", json: async () => ({ issues: [], isLast: true, total: 0 }) };
      };
      const client = new JiraRestClient({ site: "x.atlassian.net", email: "a@b.c", token: "tok", project: "P", fetch });
      const reports: unknown[] = [];
      const worker = startWorker({
        backlogPath: "/fake/backlog.md",
        client,
        readFile: async () => backlog,
        watch: () => () => {},
        now: () => NOW,
        onSync: (r) => reports.push(r),
      });
      await worker.idle();
      expect(reports).toHaveLength(1);
      expect(reports[0]).toHaveProperty("error");
      expect(JSON.stringify(reports[0])).not.toContain("tok");

      m = "ok";
      worker.refresh();
      await worker.idle();
      expect(reports).toHaveLength(2);
      expect(reports[1]).not.toHaveProperty("error");
      expect(calls.length).toBeGreaterThan(1);
      worker.stop();
    });
  }
});
