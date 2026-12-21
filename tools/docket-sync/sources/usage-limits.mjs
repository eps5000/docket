/** One bounded buffer per pass. Only numeric observations escape the parsed line. */
export function collectLimits() {
  const rows = new Map();
  function observe(line) {
    if (line?.type !== 'event_msg' || line.payload?.type !== 'token_count') return;
    const limits = line.payload.rate_limits;
    if (!limits || typeof line.timestamp !== 'string') return;
    const at = Date.parse(line.timestamp);
    if (!Number.isFinite(at) || at < 0 || at >= 253402300800000) return;
    for (const window of [limits.primary, limits.secondary]) {
      if (!window) continue;
      const { window_minutes, used_percent, resets_at } = window;
      if (
        !Number.isInteger(window_minutes) ||
        window_minutes < 1 ||
        window_minutes > 43200 ||
        !Number.isFinite(used_percent) ||
        used_percent < 0 ||
        used_percent > 100 ||
        !Number.isInteger(resets_at) ||
        resets_at * 1000 <= at ||
        resets_at >= 253402300800
      )
        continue;
      const key = [window_minutes, resets_at, Math.floor(at / 900000)].join(':');
      const read_at = new Date(at).toISOString();
      if (rows.has(key) && rows.get(key).read_at >= read_at) continue;
      rows.set(key, {
        client: 'codex',
        // The log has no account ID. The server reconciles clocks across passes.
        account: 'account 1',
        window_minutes,
        percent_used: Math.round(used_percent),
        source: 'session_log',
        read_at,
        resets_at: new Date(resets_at * 1000).toISOString(),
      });
      if (rows.size > 100) {
        let oldest;
        for (const [id, row] of rows) {
          if (!oldest || row.read_at < rows.get(oldest).read_at) oldest = id;
        }
        rows.delete(oldest);
      }
    }
  }
  return { observe, readings: () => [...rows.values()] };
}
