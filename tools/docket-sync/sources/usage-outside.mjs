import { createHash } from 'node:crypto';
import { extendAnchor } from './usage-session.mjs';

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
  const mixed = new Map();
  const observed = new Set();
  let members;
  let anchor;

  // A cursor is usable only with the response contributions for its prefix.
  // Old cursors without a receipt replay even if there was no cwd to hash.
  function bound(entry) {
    const receipt = entry.receipt;
    return (
      receipt?.offset === entry.o &&
      receipt.inode === entry.i &&
      Object.hasOwn(receipt, 'anchor') &&
      Array.isArray(receipt.members) &&
      receipt.members.every((id) => previous[id.slice(0, 64)]?.responses?.[id.slice(64)])
    );
  }

  function observe(client, code, key, at, counts, placed = false) {
    const fingerprint = sessionCode(key).slice(0, 32);
    members.add(code + fingerprint);
    if (!placed) observed.add(code + fingerprint);
    if (!mixed.has(code)) {
      state[code] = { responses: { ...state[code]?.responses } };
      mixed.set(
        code,
        new Set(
          Object.values(state[code].responses)
            .filter((r) => r[5])
            .map((r) => r[0]),
        ),
      );
    }
    const { responses } = state[code];
    const prior = responses[fingerprint];
    const slot = prior?.[0] ?? Math.floor(Date.parse(at) / quarterMs);
    const next = [
      slot,
      ...fields.map((field, i) => Math.max(prior?.[i + 1] ?? 0, counts[field])),
      !placed || prior?.[5] === true,
    ];
    responses[fingerprint] = next;
    const id = code + ':' + slot;
    if (next[5]) mixed.get(code).add(slot);
    if (mixed.get(code).has(slot)) changed.set(id, { client, code, slot });
  }

  // Derive union counts directly from distinct fingerprints, including placed
  // responses. Never store a second, independently mutable set of totals.
  function readings() {
    const rows = new Map();
    const codes = new Set();
    for (const [id, { client, code, slot }] of changed) {
      codes.add(code);
      rows.set(id, {
        client,
        session_code: code,
        quarter_start: new Date(slot * quarterMs).toISOString(),
        responses: 0,
        fresh_input: 0,
        cached_input: 0,
        cache_write: 0,
        output: 0,
      });
    }
    for (const code of codes) {
      for (const response of Object.values(state[code].responses)) {
        const row = rows.get(code + ':' + response[0]);
        if (!row) continue;
        row.responses++;
        fields.forEach((field, i) => {
          row[field] += response[i + 1];
        });
      }
    }
    return [...rows.values()].filter((row) => row.responses);
  }

  return {
    observe,
    bound,
    begin(entry) {
      members = new Set(entry.receipt?.members);
      anchor = entry.o ? entry.receipt?.anchor : '';
    },
    line(bytes) {
      if (typeof anchor === 'string') anchor = bytes ? extendAnchor(anchor, bytes) : null;
    },
    receipt(entry) {
      return { offset: entry.o, inode: entry.i, members: [...members], anchor };
    },
    discard(revoked, files) {
      if (!revoked.size) return;
      for (const file of Object.values(files))
        for (const id of file.receipt?.members ?? []) revoked.delete(id);
      for (const id of revoked) {
        const code = id.slice(0, 64);
        if (!state[code]) continue;
        if (state[code] === previous[code])
          state[code] = { responses: { ...state[code].responses } };
        delete state[code].responses[id.slice(64)];
      }
    },
    state,
    size: () => observed.size,
    full: () => changed.size >= 500,
    readings,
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
      if (entry.ws)
        entry.u = [...new Set([...(entry.u ?? []), sessionCode(entry.ws).slice(0, 16)])];
      delete entry.ws;
      delete entry.model;
    }
    clean[id] = entry;
  }
  return clean;
}
