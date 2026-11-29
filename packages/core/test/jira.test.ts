import { describe, expect, it } from "vitest";
import type { JiraIssue } from "@roboto/shared";
import { issuesToTasks, mergeComment, parseBacklog, planSync, progressComment, stateForTask, taskLine } from "../src/index.js";

const NOW = new Date("2026-11-29T10:00:00Z");
const issue = (key: string, o: Partial<JiraIssue> = {}): JiraIssue => ({ key, summary: `Title ${key}`, description: "", labels: ["roboto"], status: "todo", ...o });

describe("jira mapping", () => {
  it("ignores issues without the roboto label", () => {
    expect(issuesToTasks([issue("A-1", { labels: ["other"] }), issue("A-2")], "").map((i) => i.key)).toEqual(["A-2"]);
  });

  it("skips keys already in the backlog and duplicates", () => {
    const out = issuesToTasks([issue("A-1"), issue("A-2"), issue("A-2")], "- [x] A-1 Old\n");
    expect(out.map((i) => i.key)).toEqual(["A-2"]);
  });

  it("renders a line the backlog parser reads back, with a short description", () => {
    const text = taskLine(issue("A-3", { description: "x ".repeat(300) }));
    const [t] = parseBacklog(text);
    expect(t).toMatchObject({ key: "A-3", title: "Title A-3", status: "open" });
    expect(t!.body.length).toBeLessThanOrEqual(200);
  });

  it("maps the four states", () => {
    expect(stateForTask("open")).toBe("todo");
    expect(stateForTask("active")).toBe("in_progress");
    expect(stateForTask("done")).toBe("done");
    expect(stateForTask("human")).toBe("blocked");
  });

  it("chooses Blocked for a task marked [!]", () => {
    const plan = planSync([issue("A-1", { status: "in_progress" })], "- [!] A-1 Stuck\n", { now: NOW });
    expect(plan.transitions).toEqual([{ key: "A-1", to: "blocked" }]);
  });

  it("writes comments with the time and links the merge commit", () => {
    expect(progressComment("started", NOW)).toContain("2026-11-29T10:00:00.000Z");
    expect(mergeComment("abc1234", NOW)).toContain("abc1234");
    const plan = planSync([issue("A-1", { status: "in_progress" })], "- [x] A-1 Done\n", { now: NOW, merged: { "A-1": "abc1234" } });
    expect(plan.transitions).toEqual([{ key: "A-1", to: "done" }]);
    expect(plan.comments[0]!.body).toContain("abc1234");
  });

  it("reopens: an open task whose ticket is In Progress goes back to To Do", () => {
    const plan = planSync([issue("A-1", { status: "in_progress" })], "- [ ] A-1 Again\n", { now: NOW });
    expect(plan.transitions).toEqual([{ key: "A-1", to: "todo" }]);
    expect(plan.comments[0]!.body).toContain("reopened");
    expect(plan.comments[0]!.body).not.toContain("review");
  });

  it("done with no known sha gets the generic merged comment", () => {
    const plan = planSync([issue("A-1", { status: "in_progress" })], "- [x] A-1 Done\n", { now: NOW });
    expect(plan.comments[0]!.body).toBe(progressComment("merged", NOW));
  });

  it("marks an active task In Progress", () => {
    const plan = planSync([issue("A-1")], "- [ ] A-1 Go\n", { now: NOW, active: new Set(["A-1"]) });
    expect(plan.transitions).toEqual([{ key: "A-1", to: "in_progress" }]);
  });

  it("is idempotent: planning again after applying gives nothing to do", () => {
    let issues = [issue("A-1"), issue("A-2", { status: "in_progress" }), issue("A-3", { labels: [] })];
    let backlog = "- [x] A-2 Finished\n";
    const first = planSync(issues, backlog, { now: NOW, merged: { "A-2": "deadbee" } });
    expect(first.add.map((i) => i.key)).toEqual(["A-1"]);
    expect(first.transitions).toEqual([{ key: "A-2", to: "done" }]);
    backlog += first.add.map(taskLine).join("\n") + "\n";
    issues = issues.map((i) => ({ ...i, status: first.transitions.find((t) => t.key === i.key)?.to ?? i.status }));
    expect(planSync(issues, backlog, { now: NOW, merged: { "A-2": "deadbee" } })).toEqual({ add: [], transitions: [], comments: [] });
  });
});
