/**
 * The token-use source for the docket-sync runner (owner decision 48; B63;
 * BUILD_SPEC §5.34). Off by default. It reads the local Codex and Claude Code
 * session logs and reports how many tokens each model response used.
 *
 * Privacy is the point of how this file is written:
 * - With the source off it opens no log file: the runner doesn't call `collect`,
 *   and `collect` checks again before touching the disk.
 * - It keeps only numbers, model, session ID, time and working folder. A line is
 *   parsed, the allowed fields are copied out one by one and validated, and the
 *   parsed line is dropped. No message text is put in a record, the state or a
 *   log line. Parse errors are never logged, because they can quote the input.
 * - A response whose folder isn't known is not sent as a usage record. Only
 *   short hashes are kept, so it can be picked up if the folder becomes known.
 *   The outside totals carry only a one-way session code, provider, UTC
 *   quarter and counts. Raw session IDs never enter the saved cursor.
 *
 * Read-only and incremental by byte offset. A partial last line waits for the
 * next pass, a rotated file starts again (keys make a re-read harmless), and
 * each pass has a limit on bytes, time, records and line length.
 * Changed logs alternate recent-first and oldest-first passes. A new session
 * gets a recent-first pass within two cycles, while older eligible files keep
 * advancing even if new sessions continue to arrive.
 *
 * Counting:
 * - Codex: each `last_token_usage`, never the cumulative totals. A repeated
 *   token_count event has the same cumulative total, so the same key.
 * - Claude Code: one API response can span several log lines. Its `message.id`
 *   is the key, in any file, so subagent logs and resumed sessions count once.
 *   The largest value of each field wins, here and on the server.
 */
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { open, opendir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { orcaExecutable } from './orca-presence.mjs';
import { collectLimits } from './usage-limits.mjs';
import { attempt, collectOutside, sanitizeFiles, sessionCode } from './usage-outside.mjs';
import {
  collectSession,
  sessionRevision,
  extendAnchor,
  sealPlacement,
  validPlacement,
} from './usage-session.mjs';

export const name = 'usage';
export const intervalMs = 5 * 60_000;

/** On in Settings. `settings` is what `GET /api/sync/usage` returned. */
export function enabled(settings) {
  return settings?.enabled === true && Array.isArray(settings.workspaces);
}

export const DEFAULT_LIMITS = Object.freeze({
  /** Bytes read in one pass. */
  maxBytes: 64 * 1024 * 1024,
  /** Wall-clock time in one pass. */
  maxMs: 8_000,
  /** Records in one pass (the sync route's limit). */
  maxRecords: 1000,
  /** A longer line can't be a usage line worth keeping in memory, and is skipped. */
  maxLineBytes: 4 * 1024 * 1024,
  /** Log files looked at in one pass. */
  maxFiles: 20_000,
  /** A file not seen before and older than this is left alone. */
  maxAgeDays: 60,
  chunkBytes: 256 * 1024,
});

const MAX_DEPTH = 8;
const MAX_ANCESTORS = 24;
// One batch covers the measured 1,604-file backlog before the read-time reserve.
// The cursor still advances when a larger or slower scan needs several passes.
const STAT_BATCH = 2_048;

const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MESSAGE_ID = /^[A-Za-z0-9_-]{1,120}$/;
const MODEL = /^[A-Za-z0-9._:/[\]-]{1,100}$/;
const ITEM_FOLDER = /^([a-z][a-z0-9]*-\d+)(?:-|$)/i;
const REPO_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const shortHash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);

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

/** Only dedicated worktrees of a repository already known to Docket. */
export function registeredWorktrees(reply, workspaces) {
  const rows = reply?.result?.worktrees;
  if (
    reply?.ok !== true ||
    reply.result?.truncated !== false ||
    !Array.isArray(rows) ||
    rows.length > 5000 ||
    reply.result?.hostScope?.omittedHostIds?.length
  )
    return [];
  const known = new Set(workspaces.map(normalizeWorkspace));
  const repoIds = new Set(
    rows.flatMap((row) => {
      const parts = typeof row?.id === 'string' ? row.id.split('::') : [];
      return parts.length === 2 &&
        REPO_ID.test(parts[0]) &&
        typeof row.path === 'string' &&
        known.has(normalizeWorkspace(row.path))
        ? [parts[0]]
        : [];
    }),
  );
  return rows.flatMap((row) => {
    const parts = typeof row?.id === 'string' ? row.id.split('::') : [];
    if (
      parts.length !== 2 ||
      !repoIds.has(parts[0]) ||
      typeof row.path !== 'string' ||
      row.path.length > 500 ||
      !/^[A-Za-z]:[\\/](?![\\/])/.test(row.path)
    )
      return [];
    const path = normalizeWorkspace(row.path);
    if (path !== normalizeWorkspace(parts[1])) return [];
    const folder = path.slice(path.lastIndexOf('/') + 1);
    const item = ITEM_FOLDER.exec(folder)?.[1]?.toUpperCase();
    if (!item) return [];
    const branch = row.branch;
    if (branch !== null && typeof branch !== 'string') return [];
    if (branch) {
      const name = branch.replace(/^refs\/heads\//, '');
      const afterOwner = name.slice(name.indexOf('/') + 1);
      // The key is the first branch token. A slug such as producer-2 is not
      // another ticket key merely because it also ends in a number.
      if (ITEM_FOLDER.exec(afterOwner)?.[1]?.toUpperCase() !== item) return [];
    }
    return [path];
  });
}

async function listOrcaWorktrees() {
  const exe = orcaExecutable();
  if (!exe) return null;
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^ORCA_/i.test(key)),
  );
  return new Promise((resolve) => {
    execFile(
      exe,
      ['worktree', 'list', '--json'],
      {
        shell: false,
        windowsHide: true,
        timeout: 15_000,
        maxBuffer: 2 * 1024 * 1024,
        env,
      },
      (error, stdout) => {
        if (error) return resolve(null);
        try {
          resolve(JSON.parse(stdout));
        } catch {
          resolve(null);
        }
      },
    );
  });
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

function codexLine(line, entry, known, records, lineOffset) {
  const payload = line.payload;
  if (!payload || typeof payload !== 'object') return;
  if (line.type === 'session_meta') {
    const id = payload.session_id ?? payload.id;
    if (typeof id === 'string' && SESSION_ID.test(id)) {
      entry.sid = id;
      entry.code = sessionCode(id);
    }
    codexFolder(payload.cwd, entry, known);
    return;
  }
  if (line.type === 'turn_context') {
    entry.model = modelOf(payload.model);
    if (payload.cwd !== undefined) codexFolder(payload.cwd, entry, known);
    return;
  }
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
const CODEX_MARKS = [
  Buffer.from('"token_count"'),
  Buffer.from('"session_meta"'),
  Buffer.from('"turn_context"'),
];

/** Parse a line that may hold what we need. The parsed value never leaves this pass. */
function handleLine(bytes, file, entry, known, records, lineOffset, planLimits) {
  const marks = file.client === 'codex' ? CODEX_MARKS : CLAUDE_MARKS;
  if (!marks.some((mark) => bytes.includes(mark))) return;
  let line;
  try {
    line = JSON.parse(bytes.toString('utf8'));
  } catch {
    // Not logged: the error message can quote the line.
    return;
  }
  if (!line || typeof line !== 'object') return;
  // Track the whole file, including earlier workspaces and fragments that
  // have no usage. Old offsets without this history cannot certify a log.
  const cwd = file.client === 'codex' ? line.payload?.cwd : line.cwd;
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

/** Read complete lines from `entry.o`. Stops at the budget; `entry.o` is where to resume. */
async function readNew(file, entry, known, records, budget, io) {
  const handle = await io.open(file.path, 'r');
  try {
    // Placement is a fact of bytes read from this handle. A persisted
    // workspace digest, requested ID or model cannot authorize an append.
    if (file.client === 'codex') {
      delete entry.sid;
      delete entry.code;
      delete entry.ws;
      delete entry.workspaceCode;
      delete entry.model;
      if (entry.o) {
        const receipt = entry.receipt ?? { offset: entry.o, inode: entry.i };
        const context = {};
        const valid = await checkRange(handle, receipt, budget, budget.expired, (bytes) => {
          if (!bytes.includes(CODEX_MARKS[1]) && !bytes.includes(CODEX_MARKS[2])) return;
          let line;
          try {
            line = JSON.parse(bytes.toString('utf8'));
          } catch {
            return;
          }
          if (line?.type === 'session_meta' || line?.type === 'turn_context')
            codexLine(line, context, known);
        });
        budget.checked.set(file, valid);
        if (!valid) throw Error('unverified_context');
        Object.assign(entry, context);
      }
    }
    const chunk = Buffer.allocUnsafe(budget.limits.chunkBytes);
    let position = entry.o;
    let observedEnd = entry.o;
    let lineStart = entry.o;
    let parts = [];
    let held = 0;
    let skipping = entry.x === 1;
    while (!budget.spent(records)) {
      const { bytesRead } = await handle.read(
        chunk,
        0,
        Math.min(chunk.length, budget.byteEnd - budget.bytes),
        position,
      );
      if (bytesRead === 0) break;
      observedEnd = Math.max(observedEnd, position + bytesRead);
      budget.bytes += bytesRead;
      let from = 0;
      // The chunk is already charged. Its final line still belongs to this pass.
      while (from < bytesRead && !budget.spent(records, true)) {
        // The buffer is reused, so a newline past `bytesRead` is left over from an earlier read.
        const newline = chunk.indexOf(0x0a, from);
        const complete = newline !== -1 && newline < bytesRead;
        const end = complete ? newline : bytesRead;
        if (!skipping) {
          held += end - from;
          if (held > budget.limits.maxLineBytes) {
            entry.placed = null;
            skipping = true;
            parts = [];
            held = 0;
            known.outside?.line(null);
            budget.longLines += 1;
          } else if (end > from) {
            parts.push(Buffer.from(chunk.subarray(from, end)));
          }
        }
        if (!complete) {
          from = bytesRead;
          break;
        }
        if (!skipping) {
          const bytes = Buffer.concat(parts, held);
          known.outside?.line(bytes);
          if (entry.placed && typeof entry.anchor === 'string') {
            entry.anchor = extendAnchor(entry.anchor, bytes);
          }
          const readable = handleLine(
            bytes,
            file,
            entry,
            known,
            records,
            lineStart,
            budget.planLimits,
          );
          // A chunk can contain lines deferred by the record limit. Only
          // suppress lines already processed before an attribution replay.
          if (readable && lineStart >= (entry.replayUntil ?? 0)) {
            budget.providerScan[file.client].usage_lines += 1;
          }
        }
        parts = [];
        held = 0;
        skipping = false;
        from = end + 1;
        lineStart = position + from;
      }
      // Out of budget partway through this chunk: resume from `lineStart`.
      if (from < bytesRead) break;
      position += bytesRead;
      await new Promise((resolve) => setImmediate(resolve));
    }
    if (skipping) {
      // Inside a line too long to keep: carry on from here, still skipping.
      entry.o = position;
      entry.x = 1;
    } else {
      // A partial last line waits for its newline.
      entry.o = lineStart;
      delete entry.x;
    }
    if (entry.replayUntil !== undefined && entry.o >= entry.replayUntil) delete entry.replayUntil;
    if (file.client === 'codex' && sessionRevision(await handle.stat()) !== file.revision)
      throw Error('changed_context');
    return observedEnd;
  } finally {
    await handle.close();
  }
}

// Spend only spare bytes after normal work. An incomplete check never
// certifies the prefix, and a mismatch retires its contribution references.
async function verifyPrefix(file, receipt, budget, io, expired) {
  const handle = await io.open(file.path, 'r');
  try {
    return await checkRange(handle, receipt, budget, expired);
  } finally {
    await handle.close();
  }
}

async function checkRange(handle, receipt, budget, expired, observe) {
  const { offset, anchor } = receipt;
  if ((!anchor && !observe) || offset > budget.byteEnd - budget.bytes || expired()) return null;
  const chunk = Buffer.allocUnsafe(Math.min(offset, budget.limits.chunkBytes));
  let position = 0,
    hash = '',
    held = 0,
    parts = [];
  while (position < offset) {
    if (expired()) return null;
    const { bytesRead } = await handle.read(
      chunk,
      0,
      Math.min(offset - position, chunk.length),
      position,
    );
    if (!bytesRead) return false;
    budget.bytes += bytesRead;
    position += bytesRead;
    let from = 0;
    while (from < bytesRead) {
      const lf = chunk.subarray(0, bytesRead).indexOf(10, from);
      const end = lf < 0 ? bytesRead : lf;
      held += end - from;
      if (held > budget.limits.maxLineBytes) return false;
      parts.push(Buffer.from(chunk.subarray(from, end)));
      if (lf < 0) break;
      const bytes = Buffer.concat(parts, held);
      observe?.(bytes);
      hash = extendAnchor(hash, bytes);
      held = 0;
      parts = [];
      from = lf + 1;
    }
  }
  const after = await handle.stat();
  return (
    String(after.ino) === receipt.inode &&
    after.size >= offset &&
    !held &&
    (anchor === undefined || hash === anchor)
  );
}

/** The `.jsonl` files under `root`, without following links. */
async function findLogs(root, client, limits, out, io) {
  const stack = [{ dir: root, depth: 0 }];
  let complete = true;
  while (stack.length > 0) {
    const { dir, depth } = stack.pop();
    let entries;
    try {
      entries = await io.opendir(dir);
    } catch (error) {
      if (error?.code !== 'ENOENT') complete = false;
      continue;
    }
    try {
      for await (const item of entries) {
        if (item.isDirectory()) {
          if (depth < MAX_DEPTH) stack.push({ dir: join(dir, item.name), depth: depth + 1 });
        } else if (item.isFile() && item.name.endsWith('.jsonl')) {
          if (out.length >= limits.maxFiles) {
            complete = false;
            break;
          }
          out.push({ path: join(dir, item.name), client });
        }
      }
    } catch {
      complete = false;
    }
    if (out.length >= limits.maxFiles) break;
  }
  return complete;
}

export function defaultRoots(env = process.env) {
  const home = homedir();
  return {
    codex: join(env.CODEX_HOME || join(home, '.codex'), 'sessions'),
    claude: join(env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'projects'),
  };
}

/** A file whose unknown folder has since become a known workspace is read again. */
function becameKnown(entry, known) {
  return Array.isArray(entry.u) && entry.u.some((hash) => known.hashes.has(hash));
}

/**
 * One pass. `options` is for tests: `roots`, `limits`, `now` and `io` (the file calls).
 * Returns `{ records, state }`. The runner saves `state` only after it has
 * posted the records, so a failed post just reads the same lines again.
 */
export async function collect(ctx, options = {}) {
  const { state, log, signal, settings } = ctx;
  const previous = state && state.v === 1 && state.files ? state : { v: 1, files: {} };

  // Checked before anything touches the disk. Off, no log file is opened or even listed.
  if (!enabled(settings)) return { records: [], state: previous };

  const workspaces = settings.workspaces.map(normalizeWorkspace);
  const orca =
    settings.orca_worktrees === true && workspaces.length > 0
      ? registeredWorktrees(options.orcaReply ?? (await listOrcaWorktrees()), workspaces)
      : [];
  const acceptsExtras = Object.hasOwn(settings, 'session_check');
  const outside = acceptsExtras ? collectOutside(new Set([...workspaces, ...orca])) : null;
  const inventory = ctx.inventory ?? attempt(previous, settings, options.now ?? Date.now());
  const known = {
    outside,
    set: new Set([...workspaces, ...orca]),
    hashes: new Set([...workspaces, ...orca].map(shortHash)),
  };
  if (!acceptsExtras && known.set.size === 0)
    return { records: [], state: { ...previous, files: sanitizeFiles(previous.files, known.set) } };

  const io = options.io ?? { open, opendir, stat };
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  const roots = options.roots ?? defaultRoots();
  const now = options.now ?? Date.now();
  const started = Date.now();
  // Pending facts are local to one open handle. Only a completed read
  // admits them to the transient ledger used for the wire projection.
  const ledger = new Map();
  const records = new Set();
  const verifiedFiles = {};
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
  const files = { ...indexed };
  const budget = {
    checked: new Map(),
    expired: () => signal?.aborted || Date.now() - started >= limits.maxMs,
    planLimits: Object.hasOwn(settings, 'session_check') ? collectLimits(now) : null,
    limits,
    bytes: 0,
    longLines: 0,
    providerScan: {
      'claude-code': { client: 'claude-code', logs_grew: 0, usage_lines: 0 },
      codex: { client: 'codex', logs_grew: 0, usage_lines: 0 },
    },
    byteEnd: limits.maxBytes,
    recordEnd: limits.maxRecords,
    used() {
      return records.size + (outside?.size() ?? 0);
    },
    spent(held, processingChunk = false) {
      return (
        (!processingChunk && this.bytes >= this.byteEnd) ||
        (held === records ? 0 : held.size) + this.used() >= this.recordEnd ||
        outside?.full() ||
        Date.now() - started >= limits.maxMs ||
        signal?.aborted === true
      );
    },
  };

  const logs = [];
  const completeCodex = await findLogs(roots.codex, 'codex', limits, logs, io);
  const completeClaude = await findLogs(roots.claude, 'claude-code', limits, logs, io);

  // A bounded metadata scan must resume beyond the same prefix on the next
  // pass. File hashes give a stable circular order without storing paths.
  const candidates = logs.map((file) => ({ file, id: shortHash(file.path) }));
  candidates.sort((a, b) => a.id.localeCompare(b.id));
  const seen = new Set(candidates.map(({ id }) => id));
  const work = [];
  const waitingDone = new Set();
  const prefixes = [];
  const listed = completeCodex && completeClaude;
  // Listing is much cheaper than metadata lookup. Remember only path hashes so
  // a newly listed log is reachable even when old metadata spans many passes.
  // An unfinished new file remains urgent until its offset catches up.
  const previouslyListed = Array.isArray(previous.listed_ids) ? new Set(previous.listed_ids) : null;
  const pending = new Set(Array.isArray(previous.pending_new) ? previous.pending_new : []);
  if (listed && previouslyListed) {
    for (const { id } of candidates) if (!previouslyListed.has(id)) pending.add(id);
  }
  for (const id of pending) if (!seen.has(id)) pending.delete(id);
  const urgent = candidates.filter(({ id }) => pending.has(id));
  const regular = candidates.filter(({ id }) => !pending.has(id));
  const urgentFirst = previous.urgent_after
    ? urgent.findIndex(({ id }) => id > previous.urgent_after)
    : 0;
  const urgentStart = urgentFirst < 0 ? 0 : urgentFirst;
  const after = previous.scan_after;
  const first = after ? regular.findIndex(({ id }) => id > after) : 0;
  const startAt = first < 0 ? 0 : first;
  let scanned = 0;
  let scanAfter = after;
  const inspect = (results) => {
    for (const { file, id, info } of results) {
      if (!info) continue;
      let entry = files[id];
      if (!entry && now - info.mtimeMs > limits.maxAgeDays * 86_400_000) {
        pending.delete(id);
        continue;
      }
      const inode = String(info.ino);
      if (!entry || entry.i !== inode || info.size < Math.max(entry.o, entry.s ?? 0)) {
        entry = { o: 0, i: inode };
      } else if (
        becameKnown(entry, known) ||
        (outside && entry.o > 0 && !outside.bound(entry, id))
      ) {
        entry = {
          o: 0,
          i: inode,
          s: entry.s ?? entry.o,
          replayUntil: Math.max(entry.o, entry.replayUntil ?? 0),
        };
      }
      // A shrink can reset the checked snapshot even when the ordinary
      // reader had not yet reached the previously observed end.
      if (entry.pin && info.size !== entry.pin.observedSize) {
        const pin =
          info.size < entry.pin.observedSize ? null : { ...entry.pin, observedSize: info.size };
        entry = { ...entry, pin };
      }
      if (outside && entry.o) prefixes.push({ file, id, receipt: entry.receipt });
      file.size = info.size;
      file.revision = sessionRevision(info);
      // Never bless an in-place rewrite with the placement of its predecessor,
      // even if a later append advances the normal cursor.
      if (entry.s === file.size && entry.revision !== file.revision && entry.proof) {
        entry = { ...entry, proof: null, pin: null };
      }
      files[id] = entry;
      if (info.size > entry.o) work.push({ file, id, mtime: info.mtimeMs, size: info.size });
      else {
        pending.delete(id);
        waitingDone.add(id);
      }
    }
  };
  let statComplete = true;
  const statBatch = async (batch) =>
    Promise.all(
      batch.map(async ({ file, id }) => {
        try {
          return { file, id, info: await io.stat(file.path) };
        } catch {
          statComplete = false;
          return { file, id, info: null };
        }
      }),
    );
  // Give newly listed files and historical backfill slots in the same bounded
  // metadata batch. A slow unfinished new file must not monopolize the scan.
  let urgentBatch = Array.from(
    { length: Math.min(STAT_BATCH / 2, urgent.length) },
    (_, index) => urgent[(urgentStart + index) % urgent.length],
  );
  let urgentAfter = previous.urgent_after;
  // Leave time to read and post after metadata discovery. One batch may cross
  // this deadline, but the next pass resumes after every attempted member.
  const scanUntil = started + limits.maxMs * 0.5;
  while (
    (urgentBatch.length || scanned < regular.length) &&
    !signal?.aborted &&
    Date.now() < (urgentBatch.length ? started + limits.maxMs : scanUntil)
  ) {
    const batch = Array.from(
      { length: Math.min(STAT_BATCH - urgentBatch.length, regular.length - scanned) },
      (_, index) => regular[(startAt + scanned + index) % regular.length],
    );
    const [urgentResults, regularResults] = await Promise.all([
      statBatch(urgentBatch),
      statBatch(batch),
    ]);
    inspect(urgentResults);
    inspect(regularResults);
    scanned += batch.length;
    if (batch.length) scanAfter = batch.at(-1).id;
    if (urgentBatch.length) urgentAfter = urgentBatch.at(-1).id;
    urgentBatch = [];
  }
  // Carry unfinished files ahead of new arrivals. Rotate only the first
  // attempted file, even after a failed open. Rotating every attempted file
  // can leave the same log last forever with too few bytes for its next line.
  const waiting = new Map((previous.waiting ?? []).map((id, i) => [id, i]));
  const rank = (id) => waiting.get(id) ?? waiting.size;
  const priority = ({ id, size }) => {
    const entry = files[id];
    if (entry.u?.length) return 3;
    if (entry.ws && known.set.has(entry.ws)) return 0;
    return size - entry.o > Math.min(limits.chunkBytes, limits.maxBytes) ? 2 : 1;
  };
  const oldestFirst = previous.next === 'old';
  work.sort(
    (a, b) =>
      (outside && rank(a.id) - rank(b.id)) ||
      (outside && priority(a) - priority(b)) ||
      (oldestFirst ? a.mtime - b.mtime : b.mtime - a.mtime) ||
      a.id.localeCompare(b.id),
  );

  let read = 0;
  const deferred = new Set((previous.waiting ?? []).filter((id) => !waitingDone.has(id)));
  for (const { id } of work) deferred.add(id);
  for (const [index, { file, id, size }] of work.entries()) {
    budget.byteEnd = limits.maxBytes;
    budget.recordEnd = limits.maxRecords;
    if (budget.spent(records)) break;
    if (outside) {
      if (index === 0) {
        deferred.delete(id);
        deferred.add(id);
      }
      // Divide the remaining allowance among up to eight contenders. A
      // stalled first line gets an entire byte budget on its next turn.
      const shares = Math.min(8, work.length - index);
      budget.recordEnd = budget.used() + Math.ceil((limits.maxRecords - budget.used()) / shares);
      if (!files[id].needsBytes)
        budget.byteEnd = budget.bytes + Math.ceil((limits.maxBytes - budget.bytes) / shares);
    }
    const entry = { ...files[id] };
    if (entry.o === 0) {
      delete entry.pin;
      entry.placed = [];
      entry.anchor = '';
    } else if (
      validPlacement(entry.proof, entry.i, entry.o, known.hashes) &&
      entry.proof.size === entry.o
    ) {
      entry.placed = entry.proof.placed;
      entry.anchor = entry.proof.anchor;
    } else {
      entry.placed = null;
      entry.anchor = null;
    }
    try {
      const before = budget.bytes;
      outside?.begin(entry);
      const turns = new Map();
      const observedEnd = await readNew(file, entry, known, turns, budget, io);
      ledger.set(id, turns);
      for (const key of turns.keys()) records.add(key);
      if (!files[id].o) verifiedFiles[id] = entry;
      // The offset may remain at an incomplete line. Keep a separate byte
      // high-water mark so rereading the same tail is not new log growth.
      if (budget.bytes > before) {
        if (observedEnd > (entry.s ?? 0)) budget.providerScan[file.client].logs_grew += 1;
        entry.s = Math.max(entry.s ?? 0, observedEnd);
        entry.revision = file.revision;
      }
      // Only the transient line reader builds individual fields. Persist and
      // hand off one proof, never independent pieces from different passes.
      entry.proof =
        entry.placed?.length && entry.anchor && !entry.u?.length
          ? sealPlacement({
              inode: entry.i,
              size: entry.o,
              anchor: entry.anchor,
              placed: entry.placed,
            })
          : null;
      if (outside && entry.o === files[id].o && entry.o < size) entry.needsBytes = true;
      else delete entry.needsBytes;
      if (outside) entry.receipt = outside.receipt(entry, id);
      else delete entry.receipt;
      delete entry.placed;
      delete entry.anchor;
      files[id] = entry;
      if (entry.o >= size) {
        pending.delete(id);
        deferred.delete(id);
      }
      read += 1;
    } catch {
      // A file that vanished or can't be read is tried again next pass.
    }
  }

  // Forget files that are gone, but only when the listing was complete.
  if (listed) {
    for (const id of Object.keys(files)) if (!seen.has(id)) delete files[id];
  }

  const session = (options.collectSession ?? collectSession)(
    acceptsExtras ? settings.session_check : null,
    { previous: previous.session, indexed, candidates, files, known, now },
  );
  // The independently checked, pinned session answer describes the earlier
  // prefix. Deliver it before retiring any invalid current cursor.
  let verified = true;
  budget.byteEnd = limits.maxBytes;
  for (const { file, id, receipt } of prefixes) {
    const misses = receipt.misses ?? 0;
    const valid = budget.checked.has(file)
      ? budget.checked.get(file)
      : misses >= 2 && files[id].o === receipt.offset
        ? null
        : await verifyPrefix(file, receipt, budget, io, budget.expired).catch(() => null);
    if (valid) verifiedFiles[id] = files[id];
    if (valid === false) {
      files[id] = { o: 0, i: receipt.inode, replayUntil: files[id].o };
    } else {
      const current = files[id].receipt;
      const advanced = current.offset > receipt.offset && !!current.anchor;
      const next = valid || advanced ? 0 : Math.min(2, misses + 1);
      files[id] = { ...files[id], receipt: { ...current, misses: next } };
    }
    if (!valid) verified = false;
  }

  // Claude lines contain their own identity and placement. Codex facts
  // require verified context from this same read before admission above.
  const projection = new Map();
  for (const turns of ledger.values())
    for (const turn of turns.values()) addRecord(projection, turn);
  const out = [...projection.values()];
  const anonymous = outside?.readings(verifiedFiles);
  // Only the post-success cursor acknowledges these groups. A bounded
  // verification miss leaves the keys due on the next verified projection.
  for (const [id, due] of anonymous?.remaining ?? []) {
    files[id] = { ...files[id], receipt: { ...files[id].receipt, due } };
  }
  const complete =
    anonymous?.complete !== false &&
    ctx.attemptFailed !== true &&
    listed &&
    verified &&
    (!outside || work.every(({ id }) => !files[id]?.o || files[id].receipt?.anchor)) &&
    statComplete &&
    !signal?.aborted &&
    scanned >= regular.length &&
    pending.size === 0 &&
    work.every(({ id, size }) => files[id]?.o >= size);
  // Counts only: no path, session or line ever reaches the log.
  log?.('usage_read', {
    files: read,
    changed: work.length,
    turns: out.length,
    long_lines: budget.longLines,
  });
  return {
    records: out,
    ...(session.afterUsageSave ? { afterUsageSave: session.afterUsageSave } : {}),
    provider_scan: Object.values(budget.providerScan),
    ...(acceptsExtras
      ? {
          plan_limits: budget.planLimits.readings(),
          outside_totals: anonymous.rows,
          session_check: session.check ?? null,
        }
      : {}),
    // Diagnostic for a bounded pass, computed from the same count-only rows.
    // The runner does not send this to Docket; the server measures persisted
    // per-turn lag from `at` and `received_at` for task observations.
    sampled_at: new Date(now).toISOString(),
    max_collection_lag_ms: out.length
      ? out.reduce((lag, record) => Math.max(lag, Math.max(0, now - Date.parse(record.at))), 0)
      : null,
    backlog_files:
      Math.max(0, regular.length - scanned) +
      pending.size +
      work.filter(({ id, size }) => (files[id]?.o ?? 0) < size).length,
    coverage_complete: complete,
    state: {
      v: 1,
      files: sanitizeFiles(files, known.set),
      ...(outside && deferred.size
        ? { waiting: [...deferred].filter((id) => files[id] && (!listed || seen.has(id))) }
        : {}),
      ...(outside
        ? { inventory: { ...inventory, outcome: complete ? 'resolved' : 'unresolved' } }
        : {}),
      ...(session.state ? { session: session.state } : {}),
      next: oldestFirst ? 'recent' : 'old',
      ...(scanned < regular.length && scanAfter ? { scan_after: scanAfter } : {}),
      ...(pending.size && urgentAfter ? { urgent_after: urgentAfter } : {}),
      ...(listed
        ? { listed_ids: [...seen] }
        : previous.listed_ids
          ? { listed_ids: previous.listed_ids }
          : {}),
      ...(pending.size ? { pending_new: [...pending] } : {}),
    },
  };
}

export { attempt };
export default { name, intervalMs, enabled, collect, attempt };
