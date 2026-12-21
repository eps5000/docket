import { createHash, randomUUID } from 'node:crypto';
import { extendAnchor } from './usage-session.mjs';

export const sessionCode = (id) => createHash('sha256').update(id).digest('hex');
const hash = (value) => sessionCode(JSON.stringify(value));
const fields = ['fresh_input', 'cached_input', 'cache_write', 'output'];
const quarter = 900_000;
export function attempt(state, settings, time) {
  const prior = state?.inventory;
  const reader = prior?.reader ?? hash(randomUUID());
  const generation = hash([
    reader,
    settings.workspaces.slice().sort(),
    settings.orca_worktrees === true,
  ]);
  return {
    scope: 'inventory',
    reader,
    generation,
    attempt: (prior?.attempt ?? 0) + 1,
    time,
    outcome: 'unresolved',
  };
}

// A file generation is the only owner of its contribution facts. Current
// membership is selected by generation, never by mutating a global response map.
const seal = ({ source, inode, offset, anchor, interpretation, members }) =>
  hash([source, inode, offset, anchor, interpretation, members]);

export function collectOutside(workspaces) {
  const interpretation = hash([...workspaces].sort());
  const observed = new Set(),
    changed = new Set();
  let members, anchor, due;
  function bound(entry, source) {
    const r = entry.receipt;
    return (
      !!r &&
      r.source === source &&
      r.inode === entry.i &&
      r.offset === entry.o &&
      r.interpretation === interpretation &&
      r.generation === seal(r)
    );
  }
  function observe(client, code, key, at, counts, placed = false) {
    const id = code + sessionCode(key).slice(0, 32);
    const prior = members[id];
    const slot = prior?.[1] ?? Math.floor(Date.parse(at) / quarter);
    const provider = client === 'codex' ? 1 : 0;
    if (!placed) observed.add(id);
    members[id] = [
      provider,
      slot,
      !placed || prior?.[2] === 1 ? 1 : 0,
      ...fields.map((field, i) => Math.max(prior?.[i + 3] ?? 0, counts[field])),
    ];
    due.add(id);
    changed.add(provider + code + slot);
  }
  function readings(files) {
    // Only verified file generations supply contributions or outstanding
    // work. The scheduling set used during scanning has no projection role.
    const eligible = Object.entries(files)
      .filter(([source, entry]) => bound(entry, source))
      .sort(([a], [b]) => a.localeCompare(b));
    const requested = new Set();
    const groupOf = (key, receipt) => {
      const [provider, slot] = receipt.members[key];
      return provider + key.slice(0, 64) + slot;
    };
    for (const [, { receipt }] of eligible)
      for (const key of receipt.due ?? []) requested.add(groupOf(key, receipt));
    const selected = new Set([...requested].sort().slice(0, 500));
    const groups = new Map();
    for (const [, entry] of eligible) {
      for (const [key, values] of Object.entries(entry.receipt.members)) {
        const [provider, slot, unplaced] = values;
        const code = key.slice(0, 64);
        const id = provider + code + slot;
        if (!selected.has(id)) continue;
        const group = groups.get(id) ?? { provider, code, slot, unknown: false, turns: new Map() };
        const old = group.turns.get(key);
        group.unknown ||= !!unplaced;
        group.turns.set(
          key,
          fields.map((_, i) => Math.max(values[i + 3], old?.[i] ?? 0)),
        );
        groups.set(id, group);
      }
    }
    const rows = [];
    for (const { provider, code, slot, unknown, turns } of groups.values()) {
      if (!unknown) continue;
      const row = {
        client: provider ? 'codex' : 'claude-code',
        session_code: code,
        quarter_start: new Date(slot * quarter).toISOString(),
        responses: turns.size,
        fresh_input: 0,
        cached_input: 0,
        cache_write: 0,
        output: 0,
      };
      for (const counts of turns.values())
        fields.forEach((field, i) => {
          row[field] += counts[i];
        });
      rows.push(row);
    }
    const remaining = new Map();
    for (const [source, { receipt }] of eligible) {
      if (receipt.due?.length)
        remaining.set(
          source,
          receipt.due.filter((key) => !selected.has(groupOf(key, receipt))),
        );
    }
    return { rows, remaining, complete: requested.size === selected.size };
  }
  return {
    observe,
    bound,
    readings,
    begin(entry) {
      members = entry.o ? { ...entry.receipt?.members } : {};
      due = new Set(entry.o ? entry.receipt?.due : []);
      anchor = entry.o ? entry.receipt?.anchor : '';
    },
    line(bytes) {
      if (typeof anchor === 'string') anchor = bytes ? extendAnchor(anchor, bytes) : null;
    },
    receipt(entry, source) {
      const r = { source, interpretation, inode: entry.i, offset: entry.o, anchor, members };
      return { ...r, generation: seal(r), due: [...due].sort() };
    },
    size: () => observed.size,
    full: () => changed.size >= 500,
  };
}

// A session check can rehydrate a placed ID transiently. The ordinary
// reader reconstructs Codex context from the current source bytes.
export function sanitizeFiles(files, known) {
  const clean = {};
  for (const [id, file] of Object.entries(files)) {
    const entry = { ...file };
    if (entry.sid) entry.code = sessionCode(entry.sid);
    delete entry.sid;
    if (entry.ws) entry.workspaceCode = sessionCode(entry.ws);
    if (!known.has(entry.ws)) {
      if (entry.workspaceCode)
        entry.u = [...new Set([...(entry.u ?? []), entry.workspaceCode.slice(0, 16)])];
    }
    delete entry.model;
    delete entry.ws;
    clean[id] = entry;
  }
  return clean;
}
