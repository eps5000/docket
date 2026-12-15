type Usage = {
  used?: number;
  input_tokens?: number;
  output_tokens?: number;
  cost_usd?: number | null;
};

export function formatChatCost(cost: number | null | undefined): string {
  if (cost == null || !Number.isFinite(cost)) return 'cost not reported';
  return `$${cost.toFixed(cost > 0 && cost < 0.01 ? 4 : 2)}`;
}

export function formatTurnUsage(usage: Usage | null | undefined, cost = usage?.cost_usd): string {
  const tokens =
    usage?.input_tokens != null || usage?.output_tokens != null
      ? (usage.input_tokens ?? 0) + (usage.output_tokens ?? 0)
      : null;
  return tokens == null
    ? `tokens not reported, ${cost == null ? 'cost not reported' : `about ${formatChatCost(cost)}`}`
    : `${tokens.toLocaleString()} tokens, ${cost == null ? 'cost not reported' : `about ${formatChatCost(cost)}`}`;
}
