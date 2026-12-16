/** Classify only the quota shape emitted by the pinned Claude and Codex ACP adapters. */
export function usageLimit(error, now) {
  if (error?.code !== -32003 || typeof error?.data?.resetsAt !== 'string') return null;
  const reset = Date.parse(error.data.resetsAt);
  if (!Number.isFinite(reset) || reset <= now) return null;
  return new Date(reset).toISOString();
}

/** Project order starts with the chat's chosen agent, followed by configured fallbacks. */
export function nextAgent(primary, fallback, limited, now) {
  for (const name of new Set([primary, ...(Array.isArray(fallback) ? fallback : [])])) {
    if (!name) continue;
    const reset = limited.get(name);
    if (!reset || Date.parse(reset) <= now) return name;
  }
  return null;
}

export function earliestReset(limited, names, now) {
  return (
    [...new Set(names)]
      .map((agent) => ({ agent, reset_at: limited.get(agent) }))
      .filter(({ reset_at }) => reset_at && Date.parse(reset_at) > now)
      .sort((a, b) => Date.parse(a.reset_at) - Date.parse(b.reset_at))[0] || null
  );
}

/** The tokens an ACP prompt result reports, cached reads and writes counted as input. */
export function turnTokenCounts(result) {
  const reported = result?._meta?.usage ?? result?.usage;
  if (!reported || typeof reported !== 'object') return null;
  const input = reported.input_tokens ?? reported.inputTokens;
  const cachedRead = reported.cached_read_tokens ?? reported.cachedReadTokens;
  const cachedWrite = reported.cached_write_tokens ?? reported.cachedWriteTokens;
  const output = reported.output_tokens ?? reported.outputTokens;
  const counts = {};
  const valid = (value) => Number.isSafeInteger(value) && value >= 0;
  if (valid(input)) {
    const total =
      input + (valid(cachedRead) ? cachedRead : 0) + (valid(cachedWrite) ? cachedWrite : 0);
    if (Number.isSafeInteger(total)) counts.input_tokens = total;
  }
  if (valid(output)) counts.output_tokens = output;
  return Object.keys(counts).length ? counts : null;
}
