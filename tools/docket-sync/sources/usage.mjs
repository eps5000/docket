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
import { forwardPass, recoverContext } from '../lib/usage-forward.mjs';
import { canonicalize } from '../lib/usage-paths.mjs';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { open, opendir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { orcaExecutable } from './orca-presence.mjs';
import { collectLimits } from './usage-limits.mjs';
import {
  registry,
  worktreeLimit,
  reservationKey,
  attempt,
  collectOutside,
  sanitizeFiles,
  sessionIndex,
  wasPlaced,
  createLedger,
  emptyRead,
} from './usage-outside.mjs';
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
// One batch covers the measured 1,604-file backlog before the read-time reserve.
// The cursor still advances when a larger or slower scan needs several passes.
const STAT_BATCH = 2_048;

const shortHash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);

// Display compatibility only. Never pass this spelling to admission.
function normalizeWorkspace(value) {
  const raw = value.trim();
  const form = canonicalize(raw, 'win32') ?? canonicalize(raw, 'posix');
  if (!form) return null;
  return form.root === '/' ? '/' + form.parts.join('/') : [form.root, ...form.parts].join('/');
}
export const registeredWorktrees = (reply, rows) => registry(rows, { reply }).worktrees;

async function listOrcaWorktrees() {
  const exe = orcaExecutable();
  if (!exe) return null;
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^ORCA_/i.test(key)),
  );
  return new Promise((resolve) => {
    execFile(
      exe,
      ['worktree', 'list', '--json', '--limit', String(worktreeLimit)],
      {
        shell: false,
        windowsHide: true,
        timeout: 15_000,
        maxBuffer: 16 * 1024 * 1024,
        env,
      },
      (error, stdout) => {
        if (error) return resolve({ ok: false });
        try {
          resolve(JSON.parse(stdout) ?? { ok: false });
        } catch {
          resolve({ ok: false });
        }
      },
    );
  });
}

/** Read complete lines from `entry.o`. Stops at the budget; `entry.o` is where to resume. */
async function readNew(file, entry, known, records, budget, io) {
  const handle = await io.open(file.path, 'r');
  try {
    if (file.forward) {
      const info = await handle.stat({ bigint: true });
      if (
        typeof file.device !== 'bigint' ||
        info.dev !== file.device ||
        String(info.ino) !== entry.i ||
        info.size < file.size
      )
        throw Error('changed_file');
    }
    if (file.client === 'codex') {
      budget.ledger.reset(entry);
      if (entry.o && file.forward) {
        await recoverContext(handle, entry, known, budget);
      } else if (entry.o && !entry.ambiguous) {
        const receipt = entry.receipt ?? { offset: entry.o, inode: entry.i };
        const context = budget.ledger.context(known);
        // Leave room for the append. A second missed opportunity ends
        // context authority. Subsequent bytes can advance only as unknown.
        const room = budget.byteEnd - budget.bytes;
        // A chunk is not a line. Reserve enough for one complete allowed
        // line, including its delimiter, or the whole remaining suffix.
        const needed = Math.min(file.size - entry.o, budget.limits.maxLineBytes + 1);
        const valid =
          entry.o + needed > room
            ? null
            : await checkRange(handle, receipt, budget, budget.expired, context.observe);
        budget.checked.set(file, valid);
        if (valid) context.apply(entry);
        else if (valid === false || (entry.attempts ?? 0) < 1) throw Error('unverified_context');
        else budget.ledger.invalidate(entry);
      }
    }
    const chunk = Buffer.allocUnsafe(budget.limits.chunkBytes);
    let position = entry.o;
    let observedEnd = entry.o;
    let lineStart = entry.o;
    let parts = [];
    let held = 0;
    let skipping = entry.x === 1;
    while (!budget.spent(records) && (!file.forward || position < file.size)) {
      const { bytesRead } = await handle.read(
        chunk,
        0,
        Math.min(
          chunk.length,
          budget.byteEnd - budget.bytes,
          file.forward ? file.size - position : Infinity,
        ),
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
            if (file.client === 'codex') budget.ledger.invalidate(entry);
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
          const readable = budget.ledger.line(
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
    if (entry.ambiguous) {
      // No context may be inferred across this gap, even after restart.
      // Consume only charged bytes so an unclassifiable line cannot stall
      // unrelated readers or restart the same verification forever.
      entry.o = observedEnd;
      known.outside?.line(null);
    } else if (skipping) {
      // Inside a line too long to keep: carry on from here, still skipping.
      entry.o = position;
      entry.x = 1;
    } else {
      // A partial last line waits for its newline.
      entry.o = lineStart;
      delete entry.x;
    }
    if (entry.replayUntil !== undefined && entry.o >= entry.replayUntil) delete entry.replayUntil;
    if (
      !file.forward &&
      file.client === 'codex' &&
      sessionRevision(await handle.stat()) !== file.revision
    )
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
      entries = await io.opendir(dir, { encoding: 'buffer' });
    } catch (error) {
      if (error?.code !== 'ENOENT') complete = false;
      continue;
    }
    try {
      for await (const item of entries) {
        // Decoding arbitrary POSIX bytes can alias two different entries.
        // Never open a guessed path or claim a complete traversal.
        const name = item.name.toString();
        if (
          Buffer.isBuffer(item.name)
            ? !item.name.equals(Buffer.from(name))
            : name.includes('\uFFFD')
        ) {
          complete = false;
          continue;
        }
        if (item.isDirectory()) {
          if (depth < MAX_DEPTH) stack.push({ dir: join(dir, name), depth: depth + 1 });
        } else if (item.isFile() && /\.jsonl$/.test(name)) {
          if (out.length >= limits.maxFiles) {
            complete = false;
            break;
          }
          out.push({ path: join(dir, name), client });
        }
      }
    } catch {
      complete = false;
    }
    if (out.length >= limits.maxFiles && stack.length) {
      complete = false;
      break;
    }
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
  let previous = state && state.v === 1 && state.files ? state : { v: 1, files: {} };

  // Checked before anything touches the disk. Off, no log file is opened or even listed.
  if (!enabled(settings)) return emptyRead(previous);

  const reply =
    settings.orca_worktrees === true && settings.workspaces.length
      ? (options.orcaReply ?? (await listOrcaWorktrees()))
      : null;
  const known = registry(settings.workspaces, { reply, log });
  const acceptsExtras = Object.hasOwn(settings, 'session_check');
  const outside = acceptsExtras ? collectOutside(known.generation) : null;
  known.outside = outside;
  const reserved = ctx.inventory ?? attempt(previous, settings, options.now ?? Date.now());
  const inventory = {
    ...reserved,
    generation: known.inventory(reserved.reader, settings.orca_worktrees),
  };
  const basis = ctx.reserve ? settings.inventory?.basis : undefined;
  const forward = basis && outside && Object.hasOwn(settings, 'coverage_start_at');
  // Resolve a pending reservation before indexing cursors. The normal
  // forward seal and handle checks still apply to the selected snapshot.
  if (
    forward &&
    previous.forward?.attempt === settings.inventory.floor + 1 &&
    previous.retry?.forward?.attempt === settings.inventory.floor
  )
    previous = {
      ...previous.retry,
      files: { ...previous.files, ...previous.retry.files },
      // Retrying file reads must not repeat a session check already launched.
      session: previous.session,
    };
  if (!forward && previous.forward) previous = { v: 1, files: {} };
  if (basis && !forward) await ctx.reserve(reservationKey(inventory, basis));
  if (!acceptsExtras && known.set.size === 0)
    return emptyRead({ ...previous, files: sanitizeFiles(previous.files, known) });

  const io = options.io ?? { open, opendir, stat };
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  const roots = options.roots ?? defaultRoots();
  const now = options.now ?? Date.now();
  const started = Date.now();
  // Pending facts are local to one open handle. Only a completed read
  // admits them to the transient ledger used for the wire projection.
  const ledger = createLedger(known);
  const records = ledger.keys;
  const verifiedFiles = {};
  const indexed = sessionIndex(previous, known, settings);
  const files = { ...indexed };
  const budget = {
    ledger,
    started,
    checked: new Map(),
    expired: () => signal?.aborted || Date.now() - started >= limits.maxMs,
    planLimits: Object.hasOwn(settings, 'session_check') ? collectLimits(now) : null,
    limits,
    bytes: 0,
    longLines: 0,
    providerScan: {
      'claude-code': { client: 'claude-code', logs_grew: 0, usage_lines: 0 },
      codex: {
        client: 'codex',
        logs_grew: 0,
        usage_lines: 0,
        // Only the forward reader distinguishes malformed appends from
        // ordinary non-usage growth. Older servers reject extra scan fields.
        ...(forward && settings.codex_parse_status === true ? { malformed: false } : {}),
      },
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
  const listed = completeCodex && completeClaude && seen.size === candidates.length;
  if (forward)
    return forwardPass({
      ctx,
      inventory,
      previous,
      known,
      candidates,
      indexed,
      budget,
      now,
      io,
      readNew,
      listed,
      collector: options.collectSession ?? collectSession,
    });
  const work = [];
  const waitingDone = new Set();
  const prefixes = [];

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
        entry.pathVersion !== 4 ||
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
    if (wasPlaced(entry, known)) return 0;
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
      const turns = ledger.begin();
      const observedEnd = await readNew(file, entry, known, turns, budget, io);
      if (!entry.ambiguous) ledger.admit(turns);
      delete entry.attempts;
      if (!files[id].o && !entry.ambiguous) verifiedFiles[id] = entry;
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
      entry.pathVersion = 4;
      files[id] = entry;
      if (entry.o >= size) {
        pending.delete(id);
        deferred.delete(id);
      }
      read += 1;
    } catch {
      if (budget.checked.get(file) === null) {
        files[id] = { ...files[id], needsBytes: true, attempts: 1 };
      }
      // A file that vanished or can't be read is tried again next pass.
    }
  }

  // Forget files that are gone, but only when the listing was complete.
  if (listed) {
    for (const id of Object.keys(files)) if (!seen.has(id)) delete files[id];
  }

  const session = ledger.check(
    options.collectSession ?? collectSession,
    acceptsExtras ? settings.session_check : null,
    { previous: previous.session, indexed, candidates, files, known, now },
  );
  // The independently checked, pinned session answer describes the earlier
  // prefix. Deliver it before retiring any invalid current cursor.
  let verified = true;
  budget.byteEnd = limits.maxBytes;
  for (const { file, id, receipt } of prefixes) {
    const misses = receipt.misses ?? 0;
    const valid = files[id].ambiguous
      ? null
      : budget.checked.has(file)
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

  const anonymous = ledger.project(outside, verifiedFiles, files);
  // Only the post-success cursor acknowledges these groups. A bounded
  // verification miss leaves the keys due on the next verified projection.
  const inventoryKnown = listed && statComplete && scanned >= regular.length;
  for (const [id, due] of anonymous?.remaining ?? []) {
    if (!inventoryKnown) continue;
    files[id] = { ...files[id], receipt: { ...files[id].receipt, due } };
  }
  const complete =
    !known.ambiguous &&
    anonymous?.complete !== false &&
    !Object.values(files).some((entry) => entry.ambiguous) &&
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
    turns: records.size,
    long_lines: budget.longLines,
  });
  return ledger.publish(
    {
      budget,
      now,
      acceptsExtras,
      basis,
    },
    {
      ...(session.afterUsageSave ? { afterUsageSave: session.afterUsageSave } : {}),
      sampled_at: new Date(now).toISOString(),
      backlog_files:
        Math.max(0, regular.length - scanned) +
        pending.size +
        work.filter(({ id, size }) => (files[id]?.o ?? 0) < size).length,
      coverage_complete: complete,
      state: {
        v: 1,
        files: sanitizeFiles(files, known),
        ...(outside && deferred.size
          ? { waiting: [...deferred].filter((id) => files[id] && (!listed || seen.has(id))) }
          : {}),
        ...(outside
          ? {
              inventory: {
                ...inventory,
                outcome: complete ? 'resolved' : 'unresolved',
              },
            }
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
    },
  );
}

export { attempt, normalizeWorkspace };
export default { name, intervalMs, enabled, collect, attempt };
