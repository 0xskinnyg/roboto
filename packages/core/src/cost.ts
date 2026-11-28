/** Tokens a step used. Reasoning tokens are reported apart for Codex; for Claude they are already inside `outputTokens`. */
export interface TokenUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  /** Tokens written to the provider's cache, when it reports them. */
  cacheWriteInputTokens?: number;
}

export interface Price {
  input_per_mtok: number;
  output_per_mtok: number;
  cached_input_per_mtok?: number;
}

export interface Estimate {
  costUsd: number;
  /** Always true: a figure worked out from tokens and a price list, not a bill. */
  estimated: true;
  /** Why it is a guess, in words for a person. */
  basis: string;
}

/**
 * The cost of a step from a provider that reports tokens, not dollars.
 * With a price for the model: tokens times price. Reasoning tokens are added to the output tokens, which may
 * count some twice: for a budget cap, too high is the safe way to be wrong.
 * Without a price: a flat `unpricedStepUsd`, so a model nobody priced can never run for free.
 */
export function estimateCost(model: string, usage: TokenUsage | null, prices: Readonly<Record<string, Price>>, unpricedStepUsd: number): Estimate {
  const price = prices[model];
  if (!price) return { costUsd: unpricedStepUsd, estimated: true, basis: `no [pricing."${model}"] in roboto.toml: charged a flat $${unpricedStepUsd.toFixed(2)} a step` };
  if (!usage) return { costUsd: unpricedStepUsd, estimated: true, basis: "the provider reported no usage: charged a flat per-step estimate" };
  const cachedPrice = price.cached_input_per_mtok ?? price.input_per_mtok;
  const fresh = Math.max(0, usage.inputTokens - usage.cachedInputTokens);
  const usd = (fresh * price.input_per_mtok + usage.cachedInputTokens * cachedPrice + (usage.outputTokens + usage.reasoningOutputTokens) * price.output_per_mtok) / 1e6;
  return { costUsd: Math.round(usd * 1e6) / 1e6, estimated: true, basis: `${usage.inputTokens} in (${usage.cachedInputTokens} cached) and ${usage.outputTokens + usage.reasoningOutputTokens} out at the prices in roboto.toml` };
}
