import { canonicalize, compare, readings, isWithin } from '../lib/usage-paths.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { extendAnchor } from './usage-session.mjs';

export const sessionCode = (id) => createHash('sha256').update(id).digest('hex');
const hash = (value) => sessionCode(JSON.stringify(value));
const digest = (value) =>
  createHash('sha256')
    .update(JSON.stringify(['placement-820', value]))
    .digest('hex');
const item = /^([a-z][a-z0-9]*-\d+)(?:-|$)/i;
export const worktreeLimit = 5000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const display = ({ root, parts }) => root + (root === '/' ? '' : '/') + parts.join('/');

// Selectors are optional CLI hints, never authority for paired status.
// When supplied they must describe exactly the omitted hosts.
function consistentSelectors(selectors, omitted) {
  if (selectors === undefined) return true;
  if (!Array.isArray(selectors) || selectors.length !== omitted.size) return false;
  const remaining = new Set(omitted);
  return selectors.every(
    (row) =>
      remaining.delete(row?.hostId) &&
      (row.selector === null ||
        (typeof row.selector === 'string' && row.selector.trim().length > 0)),
  );
}

const paired = (id) => typeof id === 'string' && /^runtime:/.test(id) && uuid.test(id.slice(8));
const ssh = (id) => typeof id === 'string' && /^ssh:[^|\s]+$/.test(id);

// Coverage is a property of the whole reply. The local runtime covers
// its SSH targets too, so only paired environments can be omitted.
function coveredHosts(scope) {
  const { hostIds, omittedHostIds } = scope ?? {};
  if (!Array.isArray(hostIds) || !Array.isArray(omittedHostIds)) return null;
  const hosts = new Set(hostIds);
  const omitted = new Set(omittedHostIds);
  if (
    hosts.size !== hostIds.length ||
    !hosts.has('local') ||
    !hostIds.every((id) => id === 'local' || paired(id) || ssh(id)) ||
    omitted.size !== omittedHostIds.length ||
    !omittedHostIds.every((id) => paired(id) && !hosts.has(id)) ||
    !consistentSelectors(scope.omittedHostSelectors, omitted)
  )
    return null;
  return hosts;
}

function ownership(row, hosts, legacy) {
  const host = row?.hostId;
  if (legacy) return host === undefined && row?.identity === undefined ? 'excluded' : 'ambiguous';
  if (
    typeof host !== 'string' ||
    (row.identity !== undefined && row.identity?.executionHostId !== host)
  )
    return 'ambiguous';
  if (paired(host)) return 'excluded';
  if (!hosts.has(host)) return 'ambiguous';
  return host === 'local' ? 'local' : 'excluded';
}

// A remote path need not have a local Windows reading.
function validRow(row, mismatched) {
  if (typeof row?.id !== 'string') return false;
  const [repo, embedded, extra] = row.id.split('::');
  const clean = (value) => typeof value === 'string' && !/\p{Cc}/u.test(value);
  if (
    !uuid.test(repo) ||
    extra !== undefined ||
    !clean(row.path) ||
    (row.branch !== null && !clean(row.branch))
  )
    return false;
  // Keep the original fourth argument, including a missing embedded
  // path, at the locked comparison boundary for drive registrations.
  if (readings(row.path).length && !isWithin(row.path, row.path, undefined, embedded))
    mismatched.add(row);
  return (
    clean(embedded) &&
    ['posix', 'win32'].some((platform) => {
      const path = canonicalize(row.path, platform);
      const claimed = canonicalize(embedded, platform);
      // Drive paths already went through the locked comparison above.
      return path && claimed && (!compare(path, claimed) || readings(row.path).length);
    })
  );
}

function hostless(scope) {
  return (
    scope === undefined ||
    (scope !== null &&
      typeof scope === 'object' &&
      !Array.isArray(scope) &&
      !Object.keys(scope).length)
  );
}

// A complete list can account for a worktree without establishing which
// checkout is current. Compare claims across hosts before discarding remote
// rows. Missing instance IDs must never join unrelated worktrees.
function conflicts(rows) {
  const claims = new Map();
  const keys = (row) => {
    const ids = [row.id];
    const instance = row.identity?.instanceId ?? row.instanceId;
    if (typeof instance === 'string' && instance) ids.push('instance:' + instance);
    return ids;
  };
  for (const row of rows) {
    const [repo] = row.id.split('::');
    const claim = JSON.stringify([row.branch, row.path, repo, row.repoId ?? repo, row.hostId]);
    for (const id of keys(row)) {
      if (!claims.has(id)) claims.set(id, claim);
      else if (claims.get(id) !== claim) claims.set(id, null);
    }
  }
  return (row) => keys(row).some((id) => claims.get(id) === null);
}

// Partition once, before consulting registrations or repository IDs.
// No prefix of an invalid page may supply placement authority.
function partition(reply, legacy, blocked) {
  if (reply == null) return [];
  const result = reply.result;
  const rows = result?.worktrees;
  if (reply.ok !== true || !Array.isArray(rows) || rows.length > worktreeLimit) return null;

  const scope = result.hostScope;
  const hosts = coveredHosts(scope);
  if (!legacy && !hosts) return null;
  const local = [],
    mismatched = new Set();
  for (const row of rows) {
    if (!validRow(row, mismatched)) return null;
    const owner = ownership(row, hosts, legacy);
    if (owner === 'ambiguous') return null;
    if (owner === 'local') local.push(row);
  }
  const disputed = conflicts(rows);
  for (const row of mismatched) if (!disputed(row)) return null;
  // A conflicting child must shadow an otherwise eligible parent.
  for (const row of local) {
    if (!disputed(row)) continue;
    const [form] = readings(row.path);
    if (form) blocked.set(display(form), { raw: row.path, form, blocked: true });
  }
  return local.filter((row) => !disputed(row));
}

function worktrees(local, registered, reject) {
  const seeds = new Set(),
    validated = [];
  for (const row of local) {
    const [id, embedded] = row.id.split('::');
    const raw = row.path;
    const [form] = readings(raw);
    if (!form || raw.length > 500) {
      reject();
      return [];
    }
    const text = display(form);
    if (registered.has(text)) seeds.add(id);
    validated.push({ id, token: { raw, form, text, embedded }, branch: row.branch });
  }
  return validated.flatMap(({ id, token, branch }) => {
    if (!seeds.has(id)) return [];
    const ticket = item.exec(token.form.parts.at(-1))?.at(1)?.toUpperCase();
    if (!ticket) return [];
    if (branch) {
      const name = branch.replace(/^refs\/heads\//, '');
      if (
        item
          .exec(name.slice(name.indexOf('/') + 1))
          ?.at(1)
          ?.toUpperCase() !== ticket
      )
        return [];
    }
    return [token];
  });
}

export function registry(rows, { reply, log } = {}) {
  const registered = new Map(),
    basis = new Set();
  // A partial page must never restore authority absent on a full page.
  const result = reply?.result;
  const legacy = result != null && hostless(result.hostScope);
  const partial =
    result != null &&
    (result.truncated !== false ||
      (Object.hasOwn(result, 'totalCount') && result.totalCount !== result.worktrees?.length));
  const blocked = new Map();
  const page = partition(reply, legacy, blocked);
  for (const path of blocked.keys()) basis.add('blocked:' + path);
  const exact = new Set();
  if (partial)
    for (const row of page ?? []) {
      const [form] = readings(row.path);
      if (form) exact.add(display(form));
    }
  let ambiguous = partial || page === null;
  const reject = () => {
    ambiguous = true;
  };
  for (const row of rows) {
    const [form] = readings(row);
    if (!form) {
      // No reading can authorize a local cwd. Its usage stays anonymous.
      basis.add('invalid');
      continue;
    }
    const text = display(form);
    basis.add(text);
    if (!legacy && !blocked.has(text) && (!partial || exact.has(text)))
      registered.set(text, { raw: row, form, text });
  }
  const extra = partial ? [] : worktrees(page ?? [], registered, reject);
  for (const token of extra)
    if (!blocked.has(token.text) && !registered.has(token.text)) registered.set(token.text, token);
  if (ambiguous) log?.('usage_registration_ambiguous', {});
  // Only the locked module decides containment. Ordering selects the
  // deepest successful candidate, never a fallback interpretation.
  const candidates = [...blocked.values(), ...registered.values()].sort(
    (a, b) => b.form.parts.length - a.form.parts.length,
  );
  const codes = new Map([...registered].map(([text, token]) => [digest(text), token]));
  // Restoring an opaque code may locate a previously checked session.
  // Only a successful containment check mints a renderable proof.
  const authorized = new WeakMap();
  const hints = new Map([...codes.keys()].map((key) => [key, Object.freeze({})]));
  const hintCodes = new WeakMap([...hints].map(([key, hint]) => [hint, key]));
  const proofs = new Set(codes.values());
  const registeredToken = (t) => authorized.get(t) ?? t;
  const code = (t) =>
    hintCodes.get(t) ?? (proofs.has(registeredToken(t)) ? digest(registeredToken(t).text) : null);
  // A rejected inventory may hide a deeper registration. Only exact
  // registered matches survive. Legacy pages have no placement authority.
  const generation = digest([
    [...basis].sort(),
    [...codes.keys()].sort(),
    ambiguous ? 'incomplete-v2' : false,
  ]);
  return {
    generation,
    inventory: (reader, orca) => digest([reader, generation, orca === true]),
    ambiguous,
    worktrees: extra.map((t) => t.text),
    set: { has: (t) => !!code(t), size: codes.size },
    hashes: new Set([...codes.keys()].map((c) => c.slice(0, 16))),
    restore: (c) => hints.get(c),
    code,
    render(t) {
      const root = authorized.get(t);
      if (!root) throw Error('missing_placement');
      return root.text;
    },
    admit(first, second) {
      const cwd = first === undefined ? second : first;
      const current = canonicalize(cwd, 'win32');
      if (!current) return { invalid: !canonicalize(cwd, 'posix') };
      if (first !== undefined && second !== undefined) {
        const other = canonicalize(second, 'win32');
        if (!other || compare(current, other)) return { invalid: true };
      }
      const registration = candidates.find((row) =>
        'embedded' in row
          ? isWithin(cwd, row.raw, undefined, row.embedded)
          : isWithin(cwd, row.raw),
      );
      if (
        registration &&
        !registration.blocked &&
        (!ambiguous || !compare(current, registration.form))
      ) {
        const proof = Object.freeze({});
        authorized.set(proof, registration);
        return { proof };
      }
      // Digests schedule a fresh read on registration. They cannot place.
      const ancestors = [];
      for (let n = current.parts.length; n >= 0 && ancestors.length < 24; n--) {
        const parent = display({ root: current.root, parts: current.parts.slice(0, n) });
        ancestors.push(digest(parent).slice(0, 16));
      }
      return { ancestors };
    },
  };
}

const fields = ['fresh_input', 'cached_input', 'cache_write', 'output'];
const quarter = 900_000;
export function attempt(state, settings, time) {
  const prior = state?.inventory;
  const reader = prior?.reader ?? hash(randomUUID());
  const generation = registry(settings.workspaces).inventory(reader, settings.orca_worktrees);
  return {
    scope: 'inventory',
    reader,
    generation,
    attempt: Math.max(prior?.attempt ?? 0, settings.inventory?.floor ?? 0) + 1,
    time,
    outcome: 'unresolved',
  };
}

// A file generation is the only owner of its contribution facts. Current
// membership is selected by generation, never by mutating a global response map.
const seal = ({ source, inode, offset, anchor, interpretation, members }) =>
  hash([source, inode, offset, anchor, interpretation, members]);

export function collectOutside(interpretation) {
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
    if (entry.ws) entry.workspaceCode = known.code(entry.ws);
    if (!known.code(entry.ws)) {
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
// Only the registry can issue a proof for this inventory. Raw fields
// stop here. A missing field differs from a present but invalid one.
function placement(line, entry, known, codex) {
  const first = line.cwd,
    second = codex ? line.payload?.cwd : undefined;
  if (first === undefined && second === undefined) return;
  const { proof, ancestors, invalid } = known.admit(first, second);
  if (invalid) known.ambiguous = true;
  if (!proof) {
    entry.placed = null;
    if (ancestors)
      entry.u = [...new Set([...(entry.u ?? []), ...ancestors])].slice(0, MAX_ANCESTORS);
  } else if (entry.placed) {
    const code = known.code(proof).slice(0, 16);
    if (!entry.placed.includes(code))
      entry.placed = entry.placed.length < MAX_ANCESTORS ? [...entry.placed, code] : null;
  }
  return proof ?? null;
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

function claudeLine(line, entry, known, records, workspace) {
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
  if (!workspace) {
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
  const proof = placement(line, entry, known, true);
  if (proof !== undefined) entry.ws = proof;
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
  const placed = !!entry.sid && !!known.code(entry.ws);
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
  if (file.client === 'codex') planLimits?.observe(line);
  if (file.client === 'codex') return codexLine(line, entry, known, records, lineOffset) === true;
  return claudeLine(line, entry, known, records, placement(line, entry, known, false)) === true;
}

export function sessionIndex(previous, known, settings) {
  // Session checks need a transient match to the requested ID, including
  // the earlier complete prefix. Keep the stored proof and pin untouched.
  const indexed = { ...previous.files };
  for (const [id, entry] of Object.entries(indexed)) {
    if (entry.pathVersion !== 4) {
      indexed[id] = { ...entry, ws: null, proof: null, pin: null, workspaceCode: undefined };
    } else indexed[id] = { ...entry, ws: known.restore(entry.workspaceCode) };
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
export const wasPlaced = (entry, known) => !!known.code(entry.ws);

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
export function reservationKey(inventory, basis) {
  const key = {};
  const { attempt, generation } = inventory;
  projections.set(key, { reservation: { attempt, generation, basis } });
  return key;
}
export const emptyRead = (state) => publish({ state }, { records: [] });
export function createLedger(known) {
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
    publish({ budget, now, acceptsExtras, basis }, result) {
      const records = [...admitted.values()].map((row) => ({
        ...row,
        workspace: known.render(row.workspace),
      }));
      result.max_collection_lag_ms = records.length
        ? records.reduce((lag, r) => Math.max(lag, now - Date.parse(r.at)), 0)
        : null;
      return publish(result, {
        records,
        provider_scan: Object.values(budget.providerScan),
        ...(acceptsExtras
          ? {
              plan_limits: budget.planLimits.readings(),
              ...(basis
                ? {
                    inventory: {
                      basis,
                      attempt: result.state.inventory.attempt,
                      generation: result.state.inventory.generation,
                    },
                  }
                : {}),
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
  confirm,
  error,
}) {
  const send = (body) => docket.post(source.name, body, { signal });
  const usage = source.name === 'usage';
  const result = usage ? projections.get(key) : key;
  if (error)
    return send({
      records: [],
      ...(usage && result?.reservation
        ? { inventory: result.reservation, outside_totals: [] }
        : {}),
      run: { ok: false, error, interval_ms: source.intervalMs },
    });
  if (usage && !result) throw Error('missing_projection');
  if (usage && result.reservation)
    return send({
      reservation: result.reservation,
      records: [],
      run: { ok: false, partial: true, interval_ms: source.intervalMs },
    });
  const records = usage
    ? result.records
    : Array.isArray(result?.records)
      ? result.records.map((record) => forServer(record, source.name, capabilities)).filter(Boolean)
      : [];

  const witness = usage && result.inventory;
  const metadata =
    usage && capabilities.usageRunMetadata
      ? {
          coverage_complete: result.coverage_complete === true,
          backlog_files: result.backlog_files ?? 0,
        }
      : {};
  if (confirm) {
    if (!witness) throw Error('missing_inventory');
    return send({
      records: [],
      inventory: witness,
      outside_totals: [],
      run: {
        ok: true,
        interval_ms: source.intervalMs,
        provider_scan: result.provider_scan ?? [],
        ...metadata,
      },
    });
  }
  const total = source.local === true ? 0 : Math.max(1, Math.ceil(records.length / size));
  for (let i = 0; i < total; i += 1) {
    const batch = records.slice(i * size, (i + 1) * size);
    const last = i === total - 1;
    // The settings reply is the additive capability signal. Old servers
    // omit session_check and must never receive any of these new fields.
    const usageExtras = source.name === 'usage' && last && Object.hasOwn(settings, 'session_check');
    await send({
      records: batch,
      ...(witness ? { inventory: witness, batch: { index: i, total }, outside_totals: [] } : {}),
      ...(usageExtras
        ? {
            plan_limits: result.plan_limits ?? [],
            outside_totals: result.outside_totals ?? [],
            ...(result.session_check ? { session_check: result.session_check } : {}),
          }
        : {}),
      // A modern batch proves only receipt. Success follows durable save.
      run: {
        ok: last && !witness,
        partial: !last || !!witness,
        interval_ms: source.intervalMs,
        ...(usageExtras && !witness ? { provider_scan: result.provider_scan ?? [] } : {}),
        ...(last && !witness ? metadata : {}),
      },
    });
  }

  return records.length;
}
