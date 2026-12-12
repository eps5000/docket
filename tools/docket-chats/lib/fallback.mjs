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
