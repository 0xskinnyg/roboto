import type { RunOutcome } from "./pipeline.js";

/** What Roboto tells a person about. Quiet runs (idle) are never sent. */
export const NOTIFY_EVENTS = ["merged", "stopped", "human", "budget"] as const;
export type NotifyEvent = (typeof NOTIFY_EVENTS)[number];

export interface Message {
  event: NotifyEvent;
  title: string;
  body: string;
  project: string;
}

/** A place a message can go: Discord, a script, Hermes. Sending may fail; the pipeline never depends on it. */
export interface Notifier {
  send(message: Message): Promise<void>;
}

const usd = (n: number) => `$${n.toFixed(2)}`;

/** The message for what a run did, or null when there is nothing to say. */
export function messageFor(outcome: RunOutcome, project: string): Message | null {
  switch (outcome.kind) {
    case "idle":
      return null;
    case "merged":
      return {
        event: "merged",
        project,
        title: `${project}: merged ${outcome.task}`,
        body: `${outcome.task} merged as ${outcome.sha} after ${outcome.rounds} round${outcome.rounds > 1 ? "s" : ""} (${usd(outcome.costUsd)})${
          outcome.pushed ? ", pushed" : outcome.pushError ? `, NOT pushed: ${outcome.pushError}` : ""
        }.`,
      };
    case "stopped": {
      const event: NotifyEvent = outcome.code === "human" ? "human" : outcome.code === "budget_day" ? "budget" : "stopped";
      const what = event === "human" ? "needs you" : event === "budget" ? "hit the daily budget" : `stopped (${outcome.code})`;
      return {
        event,
        project,
        title: `${project}: ${outcome.task ? `${outcome.task} ` : ""}${what}`,
        body: `${outcome.message} (${usd(outcome.costUsd)} spent in this run)`,
      };
    }
  }
}

export const shouldSend = (events: readonly NotifyEvent[], m: Message) => events.includes(m.event);

/** Sends to every channel. One channel failing never stops the others, or the run. */
export class FanOut implements Notifier {
  constructor(
    private readonly channels: readonly Notifier[],
    private readonly onError: (e: unknown) => void = () => {},
  ) {}
  async send(m: Message): Promise<void> {
    await Promise.all(
      this.channels.map(async (c) => {
        try {
          await c.send(m);
        } catch (e) {
          this.onError(e);
        }
      }),
    );
  }
}
