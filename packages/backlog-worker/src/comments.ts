/** Something that happened to a task that the ticket should hear about. */
export type TaskEvent =
  | { type: "started"; ticket: string; taskKey: string }
  | { type: "merged"; ticket: string; taskKey: string; sha: string; /** Optional base URL of the repo, for example `https://github.com/o/r`, to turn the sha into a link. */ repoUrl?: string }
  | { type: "blocked"; ticket: string; taskKey: string; reason: string };

export interface TicketComment {
  ticket: string;
  body: string;
}

/** The comment to post for an event. Pure: no I/O. */
export function commentFor(event: TaskEvent): TicketComment {
  switch (event.type) {
    case "started":
      return { ticket: event.ticket, body: `Roboto started working on ${event.taskKey}.` };
    case "merged": {
      const short = event.sha.slice(0, 7);
      const base = event.repoUrl?.replace(/\/+$/, "");
      const ref = base ? `${base}/commit/${event.sha}` : short;
      return { ticket: event.ticket, body: `Roboto merged ${event.taskKey}. Merge commit: ${ref}` };
    }
    case "blocked":
      return { ticket: event.ticket, body: `Roboto is blocked on ${event.taskKey} and needs a human: ${event.reason}` };
  }
}
