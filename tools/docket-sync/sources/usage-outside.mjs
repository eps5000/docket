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
  function readings(files, inventory) {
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
    // An unseen generation has no numeric authority. Its keys can only
    // keep the corresponding verified union pending across this POST.
    const blocked = new Set();
    for (const [id, entry] of Object.entries(inventory)) {
      if (files[id] || !entry.receipt) continue;
      for (const key of Object.keys(entry.receipt.members))
        blocked.add(groupOf(key, entry.receipt));
    }
    const selected = new Set(
      [...requested]
        .sort((a, b) => Number(blocked.has(a)) - Number(blocked.has(b)) || a.localeCompare(b))
        .slice(0, 500),
    );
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
          receipt.due.filter(
            (key) => !selected.has(groupOf(key, receipt)) || blocked.has(groupOf(key, receipt)),
          ),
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

const MAX_ANCESTORS = 24;
const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MESSAGE_ID = /^[A-Za-z0-9_-]{1,120}$/;
const MODEL = /^[A-Za-z0-9._:/[\]-]{1,100}$/;
const shortHash = (text) => sessionCode(text).slice(0, 16);
/** Identical to `normalizeWorkspace` in shared/src/api/usage.ts (a test holds them together). */
export function normalizeWorkspace(path) {
  let out = path
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/');
  if (out.length > 1) out = out.replace(/\/+$/, '');
  if (/^[A-Za-z]:(\/|$)/.test(out)) out = out.toLowerCase();
  return out;
}

/** The folder and each parent, nearest first. */
function ancestors(folder) {
  const out = [];
  let at = folder;
  while (at && out.length < MAX_ANCESTORS) {
    out.push(at);
    const cut = at.lastIndexOf('/');
    if (cut <= 0) break;
    at = at.slice(0, cut);
  }
  return out;
}

/** The longest known workspace holding `cwd`, or null. */
function matchWorkspace(cwd, known) {
  if (typeof cwd !== 'string' || cwd.length === 0 || cwd.length > 4096) return null;
  for (const folder of ancestors(normalizeWorkspace(cwd))) {
    if (known.set.has(folder)) return folder;
  }
  return null;
}

/** Remember an unknown folder as hashes only, so it can be recognised if it becomes known. */
function rememberUnknown(entry, cwd) {
  if (typeof cwd !== 'string' || cwd.length === 0 || cwd.length > 4096) return;
  const seen = new Set(entry.u ?? []);
  for (const folder of ancestors(normalizeWorkspace(cwd))) {
    if (seen.size >= MAX_ANCESTORS) break;
    seen.add(shortHash(folder));
  }
  entry.u = [...seen];
}

const whole = (value) => (Number.isSafeInteger(value) && value > 0 ? value : 0);
const timeOf = (value) => {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
};
const modelOf = (value) => (typeof value === 'string' && MODEL.test(value) ? value : null);

/** Two reads of one response: the largest of each number. */
function addRecord(records, record) {
  const had = records.get(record.key);
  if (!had) {
    records.set(record.key, record);
    return;
  }
  for (const field of ['fresh_input', 'cached_input', 'cache_write', 'cache_write_1h', 'output']) {
    had[field] = Math.max(had[field], record[field]);
  }
  had.model ??= record.model;
}

const hasTokens = (r) => r.fresh_input + r.cached_input + r.cache_write + r.output > 0;

// ---- Claude Code ----

function claudeLine(line, entry, known, records) {
  const message = line.message;
  if (!message || typeof message !== 'object') return;
  const usage = message.usage;
  if (!usage || typeof usage !== 'object') return;
  if (typeof message.id !== 'string' || !MESSAGE_ID.test(message.id)) return;
  if (typeof line.sessionId !== 'string' || !SESSION_ID.test(line.sessionId)) return;
  const at = timeOf(line.timestamp);
  if (!at) return;
  const details = usage.cache_creation;
  const counts = {
    fresh_input: whole(usage.input_tokens),
    cached_input: whole(usage.cache_read_input_tokens),
    cache_write: whole(usage.cache_creation_input_tokens),
    cache_write_1h:
      details && typeof details === 'object' ? whole(details.ephemeral_1h_input_tokens) : 0,
    output: whole(usage.output_tokens),
  };
  if (!hasTokens(counts)) return;
  const workspace = matchWorkspace(line.cwd, known);
  if (!workspace) {
    rememberUnknown(entry, line.cwd);
    known.outside?.observe('claude-code', sessionCode(line.sessionId), message.id, at, counts);
    return true;
  }
  known.outside?.observe('claude-code', sessionCode(line.sessionId), message.id, at, counts, true);
  entry.sid = line.sessionId;
  entry.ws = workspace;
  const record = {
    key: `claude-code:${message.id}`,
    client: 'claude-code',
    session_id: line.sessionId,
    at,
    workspace,
    model: modelOf(message.model),
    // Claude reports these separately: input_tokens excludes both cache counts.
    ...counts,
  };
  record.cache_write_1h = Math.min(record.cache_write_1h, record.cache_write);
  if (hasTokens(record)) addRecord(records, record);
  return true;
}

// ---- Codex ----

const field = (usage, key) => whole(usage[`${key}_tokens`] ?? usage[key]);

/**
 * Codex's input count normally includes its cached tokens. When the reported
 * total shows they were counted on top instead, input is already fresh.
 */
function codexTokens(usage) {
  const input = field(usage, 'input');
  const cached = field(usage, 'cached_input');
  const write = field(usage, 'cache_write_input');
  const output = field(usage, 'output');
  const total = field(usage, 'total');
  const separate = cached + write > 0 && total === input + cached + write + output;
  return {
    fresh_input: separate ? input : Math.max(0, input - cached - write),
    cached_input: cached,
    cache_write: write,
    cache_write_1h: 0,
    output,
  };
}

// Replay and forward reads interpret exactly the same placement evidence.
// A new session cannot inherit its predecessor's identity. Conflicting or
// structurally unreadable contexts cannot authorize any subsequent turn.
function contextLine(line, entry, known) {
  if (!line || typeof line !== 'object' || Array.isArray(line)) return invalidate(entry);
  const payload = line.payload;
  if (line.type === 'session_meta') reset(entry);
  if (line.type === 'session_meta' || line.type === 'turn_context') {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return invalidate(entry);
    if (line.type === 'session_meta') {
      const id = payload.session_id ?? payload.id;
      if (typeof id !== 'string' || !SESSION_ID.test(id)) return invalidate(entry);
      entry.sid = id;
      entry.code = sessionCode(id);
    } else entry.model = modelOf(payload.model);
  }
  if (line.cwd !== undefined && payload?.cwd !== undefined && line.cwd !== payload.cwd)
    return invalidate(entry);
  if (line.cwd !== undefined || payload?.cwd !== undefined)
    codexFolder(line.cwd !== undefined ? line.cwd : payload.cwd, entry, known);
}

function codexLine(line, entry, known, records, lineOffset) {
  contextLine(line, entry, known);
  const payload = line?.payload;
  if (entry.ambiguous || !payload) return;
  if (line.type !== 'event_msg' || payload.type !== 'token_count') return;
  const last = payload.info?.last_token_usage;
  if (!last || typeof last !== 'object' || (!entry.sid && !entry.code)) return;
  const counts = codexTokens(last);
  if (!hasTokens(counts)) return;
  const at = timeOf(line.timestamp);
  if (!at) return;
  const cumulative = payload.info.total_token_usage;
  const total = cumulative && typeof cumulative === 'object' ? field(cumulative, 'total') : 0;
  const placed = !!entry.sid && known.set.has(entry.ws);
  known.outside?.observe(
    'codex',
    entry.code ?? sessionCode(entry.sid),
    String(total > 0 ? total : `o${lineOffset}`),
    at,
    counts,
    placed,
  );
  if (!placed) return true;
  const record = {
    key: `codex:${entry.sid}:${total > 0 ? total : `o${lineOffset}`}`,
    client: 'codex',
    session_id: entry.sid,
    at,
    workspace: entry.ws,
    model: entry.model ?? null,
    ...counts,
  };
  if (hasTokens(record)) addRecord(records, record);
  return true;
}

function codexFolder(cwd, entry, known) {
  const workspace = matchWorkspace(cwd, known);
  entry.ws = workspace;
  if (!workspace) rememberUnknown(entry, cwd);
}

// ---- Reading ----

const CLAUDE_MARKS = [Buffer.from('"usage"'), Buffer.from('"cwd"')];
/** Parse a line that may hold what we need. The parsed value never leaves this pass. */
function handleLine(bytes, file, entry, known, records, lineOffset, planLimits) {
  if (file.client === 'codex' && entry.ambiguous) return;
  if (file.client !== 'codex' && !CLAUDE_MARKS.some((mark) => bytes.includes(mark))) return;
  let line;
  try {
    line = JSON.parse(bytes.toString('utf8'));
  } catch {
    if (file.client === 'codex') invalidate(entry);
    // Not logged: the error message can quote the line.
    return;
  }
  if (!line || typeof line !== 'object') {
    if (file.client === 'codex') invalidate(entry);
    return;
  }
  // Track the whole file, including earlier workspaces and fragments that
  // have no usage. Old offsets without this history cannot certify a log.
  const cwd = file.client === 'codex' && line.cwd === undefined ? line.payload?.cwd : line.cwd;
  if (entry.placed && cwd !== undefined) {
    const ws = matchWorkspace(cwd, known);
    const hash = ws && shortHash(ws);
    if (!hash) entry.placed = null;
    else if (!entry.placed.includes(hash)) {
      entry.placed = entry.placed.length < MAX_ANCESTORS ? [...entry.placed, hash] : null;
    }
  }
  if (file.client === 'codex') planLimits?.observe(line);
  if (file.client === 'codex') return codexLine(line, entry, known, records, lineOffset) === true;
  return claudeLine(line, entry, known, records) === true;
}

export function sessionIndex(previous, known, settings) {
  // Session checks need a transient match to the requested ID, including
  // the earlier complete prefix. Keep the stored proof and pin untouched.
  const indexed = { ...previous.files };
  const byCode = new Map([...known.set].map((ws) => [sessionCode(ws), ws]));
  for (const [id, entry] of Object.entries(indexed)) {
    if (entry.workspaceCode) indexed[id] = { ...entry, ws: byCode.get(entry.workspaceCode) };
  }
  const requested = settings.session_check?.session_id;
  if (requested) {
    const digest = sessionCode(requested);
    for (const [id, entry] of Object.entries(indexed)) {
      if (entry.code === digest) indexed[id] = { ...entry, sid: requested };
    }
  }

  return indexed;
}
export const wasPlaced = (entry, known) => entry.ws && known.set.has(entry.ws);

// A Codex context is valid only across continuously classified bytes.
// Unknown gaps retire that authority, even inside a single read buffer.
function reset(entry) {
  delete entry.sid;
  delete entry.code;
  delete entry.ws;
  delete entry.workspaceCode;
  delete entry.model;
}
function invalidate(entry) {
  reset(entry);
  entry.ambiguous = true;
  entry.placed = null;
  entry.proof = null;
  entry.anchor = null;
}

// Opaque identities are the only handoff from collect to the network.
// The diagnostic view is a copy. Editing it cannot change a delivery.
const projections = new WeakMap(),
  tickets = new WeakMap();
export const deliveryKey = (source, result) =>
  source.name === 'usage' ? tickets.get(result) : result;
function publish(result, facts) {
  const key = {};
  tickets.set(result, key);
  projections.set(
    key,
    structuredClone({
      ...facts,
      coverage_complete: result.coverage_complete,
      backlog_files: result.backlog_files,
    }),
  );
  for (const field of Object.keys(facts))
    Object.defineProperty(result, field, {
      enumerable: true,
      get: () => structuredClone(facts[field]),
    });
  return result;
}
export const emptyRead = (state) => publish({ state }, { records: [] });
export function createLedger() {
  let session, anonymous;
  const pending = new WeakMap(),
    admitted = new Map(),
    keys = new Set();
  return {
    keys,
    reset,
    invalidate,
    context(known) {
      const current = {};
      return {
        observe(bytes) {
          if (current.ambiguous) return;
          let line;
          try {
            line = JSON.parse(bytes.toString('utf8'));
          } catch {
            return invalidate(current);
          }
          contextLine(line, current, known);
        },
        apply(entry) {
          Object.assign(entry, current);
        },
      };
    },
    begin() {
      const rows = new Map(),
        key = {
          get size() {
            return rows.size;
          },
        };
      pending.set(key, rows);
      return key;
    },
    line(bytes, file, entry, known, key, offset, limits) {
      return handleLine(bytes, file, entry, known, pending.get(key), offset, limits);
    },
    admit(key) {
      for (const record of pending.get(key).values()) {
        addRecord(admitted, record);
        keys.add(sessionCode(record.key));
      }
      pending.delete(key);
    },
    check(collector, request, index) {
      session = collector(request, index);
      return { state: session.state, afterUsageSave: session.afterUsageSave };
    },
    project(outside, verified, inventory) {
      anonymous = outside?.readings(verified, inventory);
      return anonymous && { remaining: anonymous.remaining, complete: anonymous.complete };
    },
    publish({ budget, now, acceptsExtras }, result) {
      const records = [...admitted.values()];
      result.max_collection_lag_ms = records.length
        ? records.reduce((lag, r) => Math.max(lag, now - Date.parse(r.at)), 0)
        : null;
      return publish(result, {
        records,
        provider_scan: Object.values(budget.providerScan),
        ...(acceptsExtras
          ? {
              plan_limits: budget.planLimits.readings(),
              outside_totals: anonymous.rows,
              session_check: session.check ?? null,
            }
          : {}),
      });
    },
  };
}

// All ordinary sync deliveries, including failure reports, share this
// assembly point. Usage has no path from a caller-supplied record array.
export async function deliver({
  docket,
  source,
  signal,
  key,
  settings,
  capabilities,
  size,
  forServer,
  error,
}) {
  const send = (body) => docket.post(source.name, body, { signal });
  if (error)
    return send({ records: [], run: { ok: false, error, interval_ms: source.intervalMs } });
  const usage = source.name === 'usage';
  const result = usage ? projections.get(key) : key;
  if (usage && !result) throw Error('missing_projection');
  const records = usage
    ? result.records
    : Array.isArray(result?.records)
      ? result.records.map((record) => forServer(record, source.name, capabilities)).filter(Boolean)
      : [];

  const total = source.local === true ? 0 : Math.max(1, Math.ceil(records.length / size));
  for (let i = 0; i < total; i += 1) {
    const batch = records.slice(i * size, (i + 1) * size);
    const last = i === total - 1;
    // The settings reply is the additive capability signal. Old servers
    // omit session_check and must never receive any of these new fields.
    const usageExtras = source.name === 'usage' && last && Object.hasOwn(settings, 'session_check');
    await send({
      records: batch,
      ...(usageExtras
        ? {
            plan_limits: result.plan_limits ?? [],
            outside_totals: result.outside_totals ?? [],
            ...(result.session_check ? { session_check: result.session_check } : {}),
          }
        : {}),
      // The last batch closes the run, so a run cut short never looks finished.
      run: {
        ok: last,
        partial: !last,
        interval_ms: source.intervalMs,
        ...(usageExtras ? { provider_scan: result.provider_scan ?? [] } : {}),
        ...(source.name === 'usage' && capabilities.usageRunMetadata && i === total - 1
          ? {
              coverage_complete: result.coverage_complete === true,
              backlog_files: result.backlog_files ?? 0,
            }
          : {}),
      },
    });
  }

  return records.length;
}
