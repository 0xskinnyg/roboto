import type { Provider } from "@roboto/shared";
import type { AgentRunner, StepEventBody, StepRequest, StepResult } from "./step.js";

type Body = Exclude<StepEventBody, { type: "step.started" | "step.finished" }>;

/**
 * Sends each step to the runner of the provider its agent names, so one pipeline can use
 * Claude for the dispatcher and a GPT model for the executor. Runners are created on first use,
 * so a provider nobody uses never has to be installed or signed in.
 */
export class RoutingRunner implements AgentRunner {
  private readonly made = new Map<Provider, AgentRunner>();

  constructor(private readonly factories: Partial<Record<Provider, () => Promise<AgentRunner> | AgentRunner>>) {}

  async *run(req: StepRequest): AsyncGenerator<Body, StepResult> {
    const provider = req.spec.provider;
    let runner = this.made.get(provider);
    if (!runner) {
      const make = this.factories[provider];
      if (!make) throw new Error(`no runner for provider "${provider}"`);
      runner = await make();
      this.made.set(provider, runner);
    }
    return yield* runner.run(req);
  }
}
