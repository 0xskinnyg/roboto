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
 * Cache-write tokens are charged at the input price, on top of the input tokens.
 * Without a price: a flat `unpricedStepUsd`, so a model nobody priced can never run for free.
 */
export function estimateCost(model: string, usage: TokenUsage | null, prices: Readonly<Record<string, Price>>, unpricedStepUsd: number): Estimate {
  const price = Object.hasOwn(prices, model) ? prices[model] : undefined;
  if (!price) return { costUsd: unpricedStepUsd, estimated: true, basis: `no [pricing."${model}"] in roboto.toml: charged a flat $${unpricedStepUsd.toFixed(2)} a step` };
  if (!usage) return { costUsd: unpricedStepUsd, estimated: true, basis: "the provider reported no usage: charged a flat per-step estimate" };
  const cachedPriceRaw = price.cached_input_per_mtok ?? price.input_per_mtok;
  if (![price.input_per_mtok, price.output_per_mtok, cachedPriceRaw].every(Number.isFinite)) {
    return { costUsd: unpricedStepUsd, estimated: true, basis: `unpriced: invalid price for "${model}" in roboto.toml: charged a flat $${unpricedStepUsd.toFixed(2)} a step` };
  }
  const input = tokenCount(usage.inputTokens);
  const cached = tokenCount(usage.cachedInputTokens);
  const out = tokenCount(usage.outputTokens) + tokenCount(usage.reasoningOutputTokens);
  const cacheWrite = tokenCount(usage.cacheWriteInputTokens ?? 0);
  const fresh = Math.max(0, input - cached);
  const usd = ((fresh + cacheWrite) * price.input_per_mtok + cached * cachedPriceRaw + out * price.output_per_mtok) / 1e6;
  const costUsd = Number.isFinite(usd) && usd >= 0 ? Math.round(usd * 1e6) / 1e6 : 0;
  return { costUsd, estimated: true, basis: `${input} in (${cached} cached) and ${out} out at the prices in roboto.toml` };
}

/** A token count that is not finite or is below 0 counts as 0. */
function tokenCount(n: number): number {
  return Number.isFinite(n) && n > 0 ? n : 0;
}
