import type { AgentRunner, StepEventBody, StepRequest, StepResult } from "./step.js";

type Body = Exclude<StepEventBody, { type: "step.started" | "step.finished" }>;

/** A scripted agent for tests and for `roboto step --fake`. It never spends money. */
export class FakeAgent implements AgentRunner {
  readonly requests: StepRequest[] = [];

  constructor(
    private readonly script: readonly Body[] = [{ type: "assistant.text", text: "Hello from FakeAgent." }],
    private readonly result: Partial<StepResult> = {},
    private readonly crash?: Error,
  ) {}

  async *run(req: StepRequest): AsyncGenerator<Body, StepResult> {
    this.requests.push(req);
    for (const e of this.script) {
      if (req.signal?.aborted) return { outcome: "aborted", sessionId: null, numTurns: 0, costUsd: 0, text: null, errors: [] };
      yield e;
    }
    if (this.crash) throw this.crash;
    const last = [...this.script].reverse().find((e) => e.type === "assistant.text");
    return {
      outcome: "success",
      sessionId: "fake-session",
      numTurns: 1,
      costUsd: 0.01,
      text: last?.type === "assistant.text" ? last.text : null,
      errors: [],
      ...this.result,
    };
  }
}
