import { createHash } from 'node:crypto';

export const sessionCode = (id) => createHash('sha256').update(id).digest('hex');
const fields = ['fresh_input', 'cached_input', 'cache_write', 'output'];
const quarterMs = 15 * 60_000;

/**
 * Send cumulative snapshots, never deltas. The runner saves the cursor only
 * after every upload succeeds. Replaying a prefix after losing that cursor
 * cannot lower a larger snapshot already held by the server.
 *
 * Response fingerprints are local only. They let split Claude messages and
 * repeated Codex events contribute their per-field maxima across passes.
 */
export function collectOutside(previous = {}) {
  const state = { ...previous };
  const changed = new Map();
  const copied = new Set();
  const observed = new Set();

  function observe(client, code, key, at, counts) {
    const bucket = Math.floor(Date.parse(at) / quarterMs);
    const fingerprint = sessionCode(key).slice(0, 32);
    observed.add(code + fingerprint);
    // Copy on write: a failed pass must leave the prior cursor usable.
    if (!copied.has(code)) {
      const old = state[code];
      state[code] = { responses: { ...old?.responses }, totals: { ...old?.totals } };
      copied.add(code);
    }
    const { responses, totals } = state[code];
    const prior = responses[fingerprint];
    const slot = prior?.[0] ?? bucket;
    const id = code + ':' + slot;
    if (!changed.has(id)) {
      const row = totals[slot]
        ? { ...totals[slot] }
        : {
            client,
            session_code: code,
            quarter_start: new Date(slot * quarterMs).toISOString(),
            responses: 0,
            fresh_input: 0,
            cached_input: 0,
            cache_write: 0,
            output: 0,
          };
      totals[slot] = row;
      changed.set(id, row);
    }
    const row = totals[slot];
    if (!prior) row.responses++;
    const next = [slot];
    for (const field of fields) {
      const old = prior?.[next.length] ?? 0;
      const value = Math.max(old, counts[field]);
      next.push(value);
      row[field] += value - old;
    }
    responses[fingerprint] = next;
  }

  return {
    observe,
    state,
    size: () => observed.size,
    full: () => changed.size >= 500,
    readings: () => [...changed.values()],
  };
}

/** Apply to every cursor, including untouched entries from older readers. */
export function sanitizeFiles(files, known) {
  const clean = {};
  for (const [id, file] of Object.entries(files)) {
    const entry = { ...file };
    if (entry.sid) entry.code = sessionCode(entry.sid);
    delete entry.sid;
    if (!known.has(entry.ws)) {
      delete entry.ws;
      delete entry.model;
    }
    clean[id] = entry;
  }
  return clean;
}
