/** Structural inputs: the CLI's ledger and run entries satisfy these without core importing them. */
export interface ReportLedgerEntry {
  day: string;
  role: string;
  costUsd: number;
}
export interface ReportRunEntry {
  at: string;
  taskKey: string;
  kind: "idle" | "merged" | "stopped";
  code?: string;
}

export interface ReportInput {
  /** YYYY-MM-DD, UTC. */
  day: string;
  ledger: readonly ReportLedgerEntry[];
  runs: readonly ReportRunEntry[];
  dailyBudgetUsd: number;
}

const usd = (n: number) => (Number.isFinite(n) ? `$${n.toFixed(2)}` : "no limit");

/** What Roboto did on one day, as lines of text. Pure: the caller reads the files and says which day. */
export function formatReport(i: ReportInput): string[] {
  const steps = i.ledger.filter((e) => e.day === i.day);
  const runs = i.runs.filter((r) => r.at.slice(0, 10) === i.day);
  const lines: string[] = [`Roboto report for ${i.day} (UTC)`, ""];

  const merged = runs.filter((r) => r.kind === "merged");
  lines.push(`tasks merged   ${merged.length}`);
  for (const r of merged) lines.push(`  ${r.taskKey || "(no task)"}`);

  const stopped = runs.filter((r) => r.kind === "stopped");
  lines.push(`runs stopped   ${stopped.length}`);
  const byCode = new Map<string, string[]>();
  for (const r of stopped) {
    const code = r.code ?? "unknown";
    byCode.set(code, [...(byCode.get(code) ?? []), r.taskKey]);
  }
  for (const [code, keys] of [...byCode].sort(([a], [b]) => a.localeCompare(b))) {
    const tasks = keys.filter((k) => k !== "");
    lines.push(`  ${code} x${keys.length}${tasks.length ? ` (${tasks.join(", ")})` : ""}`);
  }

  lines.push("", "steps and cost by role");
  const roles = new Map<string, { steps: number; cost: number }>();
  for (const s of steps) {
    const r = roles.get(s.role) ?? { steps: 0, cost: 0 };
    roles.set(s.role, { steps: r.steps + 1, cost: r.cost + s.costUsd });
  }
  if (roles.size === 0) lines.push("  none");
  for (const [role, r] of [...roles].sort(([a], [b]) => a.localeCompare(b)))
    lines.push(`  ${role.padEnd(12)} ${String(r.steps).padStart(4)} steps  ${usd(r.cost).padStart(9)}`);

  const total = steps.reduce((n, s) => n + s.costUsd, 0);
  lines.push("", `total          ${usd(total)} of ${usd(i.dailyBudgetUsd)} daily budget`);
  lines.push(total > i.dailyBudgetUsd ? `over budget by ${usd(total - i.dailyBudgetUsd)}` : (Number.isFinite(i.dailyBudgetUsd) ? `under budget, ${usd(i.dailyBudgetUsd - total)} left` : "no budget limit"));
  return lines;
}
