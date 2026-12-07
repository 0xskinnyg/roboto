import { RoutingRunner, type AgentRunner } from "@roboto/core";
import type { RobotoConfig } from "@roboto/shared";

/** The runner for real work: each step goes to the provider its agent names. SDKs load only when first used. */
export async function realRunner(cfg: RobotoConfig, env: NodeJS.ProcessEnv = process.env): Promise<AgentRunner> {
  const { SdkRunner } = await import("@roboto/sdk-runner");
  const { CodexRunner } = await import("@roboto/codex-runner");
  return new RoutingRunner({
    claude: () => new SdkRunner(env, cfg.mcp.server, undefined, cfg.pricing, cfg.unpriced_step_usd),
    codex: () => new CodexRunner({ env, prices: cfg.pricing, unpricedStepUsd: cfg.unpriced_step_usd }),
  });
}
