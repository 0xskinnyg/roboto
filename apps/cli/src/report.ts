import { resolve } from "node:path";
import { dayKey, formatReport } from "@roboto/core";
import { loadConfig, UserError, type Out } from "./commands.js";
import { FileStore } from "./store.js";

const validDay = (d: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;

/** roboto report: what Roboto did on one day (today, UTC, unless `day` is given). */
export function report(target: string, now: Date, day: string | undefined, out: Out): void {
  const d = day ?? dayKey(now);
  if (!validDay(d)) throw new UserError(`--day must be a date like 2026-11-28, not "${d}"`);
  const dir = resolve(target);
  const cfg = loadConfig(dir);
  const store = new FileStore(dir);
  for (const l of formatReport({ day: d, ledger: store.ledger(), runs: store.runs(), dailyBudgetUsd: cfg.budget.daily_usd })) out.line(l);
}
