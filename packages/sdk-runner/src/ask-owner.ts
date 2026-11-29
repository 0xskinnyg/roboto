/** What the agent is told when the owner has not answered in time. */
export const NO_ANSWER = "no answer yet, continue with the safest option or stop";

export interface AskOwnerInput {
  question: string;
  options?: string[];
}

/** The owner's reply: a chosen option's label, or free text (or both). */
export interface OwnerAnswer {
  choice?: string;
  text?: string;
}

/** Everything the handler needs from outside. It does no I/O and reads no clock itself. */
export interface AskOwnerDeps {
  /** Stores the question and returns its id. */
  createDecision(question: string, options: string[]): { id: string };
  /** Tells the owner, through every channel. Called once per question. */
  notify(id: string): void | Promise<void>;
  /** The answer so far, or undefined while the decision is still open. */
  readAnswer(id: string): OwnerAnswer | undefined | Promise<OwnerAnswer | undefined>;
  /** Milliseconds, from any monotonic or wall clock. */
  now(): number;
  sleep(ms: number): Promise<void>;
  /** How long to wait for the answer (`ask_timeout_minutes`). */
  timeoutMs: number;
  /** Time between looks at the answer. Default 2000. */
  pollMs?: number;
}

/** The `ask_owner` tool: ask, tell the owner, and wait for the answer at most `timeoutMs`. Returns text for the agent. */
export async function askOwner(input: AskOwnerInput, deps: AskOwnerDeps): Promise<string> {
  const question = input.question.trim();
  if (!question) return "ask_owner needs a question";
  const options = (input.options ?? []).map((o) => o.trim()).filter((o) => o !== "");
  const { id } = deps.createDecision(question, options);
  await deps.notify(id);
  const deadline = deps.now() + deps.timeoutMs;
  const pollMs = deps.pollMs ?? 2000;
  for (;;) {
    const a = await deps.readAnswer(id);
    if (a) {
      if (a.text && a.choice) return `The owner chose "${a.choice}": ${a.text}`;
      if (a.text) return `The owner says: ${a.text}`;
      if (a.choice) return `The owner chose: ${a.choice}`;
    }
    const left = deadline - deps.now();
    if (left <= 0) return NO_ANSWER;
    await deps.sleep(Math.min(pollMs, left));
  }
}
