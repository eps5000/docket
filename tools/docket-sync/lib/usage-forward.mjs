// The inventory and receipts remain local. The existing reservation digest
// commits to the GET and the last successfully saved generation, or null.
import { createHash, randomUUID } from 'node:crypto';
import { reservationKey, sanitizeFiles } from '../sources/usage-outside.mjs';
import { sessionRevision, sealPlacement, validPlacement } from '../sources/usage-session.mjs';

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function checkpoint(files, { generation, attempt, preparing, replay, cold, identities }) {
  const rows = Object.entries(files)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, e]) => [
      id,
      e.i,
      e.s,
      e.o,
      e.split,
      e.history,
      e.skipHistory,
      e.x,
      e.boundary,
      e.receipt?.generation,
      // Recognize the pre-split seal for migration only. It cannot
      // authorize a stat shortcut or prove replacement.
      ...(e.stableId ? ['stable', e.stableId, e.stamp] : e.fileId ? [e.fileId, e.stamp] : []),
    ]);
  if (preparing) rows.push(['preparing']);
  if (replay?.length) rows.push(['replay', replay]);
  if (cold?.length) rows.push(['cold', cold]);
  if (identities) rows.push(['identities', Object.entries(identities).sort()]);
  return { generation, attempt, seal: digest([generation, attempt, rows]) };
}

// Keep native-width device and file IDs separate from change evidence.
// Some POSIX builds of libuv report ctime as birth time. A timestamp
// difference requires a byte check and cannot alone establish replacement.
function evidence(info) {
  const { dev, ino, birthtimeNs, mtimeNs, ctimeNs, size } = info;
  if (
    typeof dev !== 'bigint' ||
    dev <= 0n ||
    typeof ino !== 'bigint' ||
    ino <= 0n ||
    typeof mtimeNs !== 'bigint' ||
    typeof ctimeNs !== 'bigint' ||
    typeof size !== 'bigint' ||
    !info.isFile?.()
  )
    return {};
  const stableId = digest([String(dev), String(ino)]);
  const birth = typeof birthtimeNs === 'bigint' && birthtimeNs > 0n ? String(birthtimeNs) : null;
  return {
    stableId,
    birthAvailable: birth !== null,
    stamp: digest([stableId, birth, String(size), String(mtimeNs), String(ctimeNs)]),
  };
}

async function unchangedStat(io, file, entry) {
  if (!entry?.stamp || !entry.stableId || !entry.boundary) return false;
  try {
    const info = await io.stat(file.path, { bigint: true });
    const proof = evidence(info);
    if (
      !proof.birthAvailable ||
      String(info.ino) !== entry.i ||
      proof.stableId !== entry.stableId ||
      proof.stamp !== entry.stamp ||
      info.size !== BigInt(entry.s) ||
      entry.s < entry.o
    )
      return false;
    return info;
  } catch {
    return false;
  }
}

function describe(file, info) {
  const size = Number(info.size);
  if (!Number.isSafeInteger(size)) throw Error('file_size');
  const times = { mtimeMs: Number(info.mtimeMs), ctimeMs: Number(info.ctimeMs) };
  Object.assign(file, {
    size,
    device: info.dev,
    mtime: times.mtimeMs,
    revision: sessionRevision(times),
    forward: true,
  });
}

async function bytes(handle, offset, length, budget) {
  if (budget.expired() || budget.bytes + length > budget.byteEnd) throw Error('budget');
  budget.bytes += length;
  const data = Buffer.allocUnsafe(length);
  if ((await handle.read(data, 0, length, offset)).bytesRead !== length) throw Error('short');
  return data;
}

// Only complete lines ending at the cursor are context evidence. Never
// restore a raw identity or workspace from the persisted checkpoint.
export async function recoverContext(handle, entry, known, budget) {
  if (entry.x) return;
  const length = Math.min(entry.o, 512 * 1024, Math.floor((budget.byteEnd - budget.bytes) / 3));
  if (!length) return;
  const data = await bytes(handle, entry.o - length, length, budget);
  const context = budget.ledger.context(known);
  let from = entry.o === length ? 0 : data.indexOf(10) + 1;
  if (!from && length < entry.o) return;
  while (from < length) {
    const end = data.indexOf(10, from);
    if (end < 0) break;
    context.observe(data.subarray(from, end));
    from = end + 1;
  }
  // A malformed lookback cannot authorize placement. Its ambiguity belongs
  // to the historical bytes, not the append whose cursor must still advance.
  const recovered = {};
  context.apply(recovered);
  if (!recovered.ambiguous) Object.assign(entry, recovered);
}

async function splitAt(handle, size, budget) {
  let end = size;
  while (end) {
    const chunk = Math.min(65536, Math.max(128, budget.limits.maxBytes >> 3));
    const start = Math.max(0, end - (end === size ? 128 : chunk));
    const data = await bytes(handle, start, end - start, budget);
    for (let i = data.length - 1; i >= 0; i--) if (data.at(i) === 10) return start + i + 1;
    end = start;
    // The split line already exceeds the maximum accepted length. Keep
    // its unclassifiable suffix out of the blocking historical prefix.
    if (size - end > budget.limits.maxLineBytes) return -1;
  }
  return 0;
}

// At most five samples per file, including the prefix for same-inode
// truncate-and-regrow. Unsampled interiors still assume append-only writers.
const sampleBytes = 128;
const boundaryBytes = 5 * sampleBytes;
async function boundary(handle, entry, budget, prefix = true) {
  const hash = createHash('sha256');
  for (const end of new Set([
    prefix ? Math.min(entry.s, sampleBytes) : 0,
    entry.split,
    entry.o,
    entry.s,
    entry.history,
  ])) {
    if (!end) continue;
    const n = Math.min(sampleBytes, end);
    hash.update(await bytes(handle, end - n, n, budget));
  }
  return hash.digest('hex');
}

async function visit(items, budget, action) {
  let done = 0;
  for (let i = 0; i < items.length && !budget.expired(); i += 32) {
    await Promise.all(
      items.slice(i, i + 32).map(async (item) => {
        try {
          await action(item);
          done++;
        } catch {
          /* An incomplete scan cannot certify. */
        }
      }),
    );
  }
  return done === items.length && !budget.expired();
}

export async function forwardPass({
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
  collector,
}) {
  const { settings, log } = ctx;
  const { ledger, limits } = budget;
  const { outside } = known;
  const { floor, basis: base } = settings.inventory;
  const start = settings.coverage_start_at;
  inventory.attempt = floor + 1;
  const prior = previous.forward;
  const observationId = (stable, size) => digest(['listing', stable, size]).slice(0, 16);
  // An interrupted attempt has a wire generation but no new file seal.
  const listingGeneration = (attempt) =>
    digest(['listing', inventory.reader, prior?.generation, attempt]);
  // scan_after records only the last interrupted reservation. A skipped
  // floor cannot extend a series of locally observed interruptions.
  const followsListing =
    previous.pending_new !== undefined &&
    (previous.scan_after === listingGeneration(floor).slice(0, 16) ||
      // An unaccepted listing left the previous server floor in force.
      (prior?.attempt < floor &&
        previous.scan_after === listingGeneration(floor + 1).slice(0, 16)));
  const contiguous = prior?.attempt === floor || followsListing;
  if (!listed) {
    // 322396. The last complete traversal owns all cursors and its seal.
    // Append only observations, including distinct sizes or identities seen
    // at the same name across retries. No incomplete pass creates a cursor.
    const observations = new Set(previous.pending_new ?? []);
    const identities = new Map(Object.entries(prior?.identities ?? {}));
    const names = new Set(previous.listed_ids ?? []);
    const unobserved = new Set(candidates.map(({ id }) => id));
    await visit(candidates, budget, async ({ file, id }) => {
      let info;
      try {
        const handle = await io.open(file.path, 'r');
        try {
          info = await handle.stat({ bigint: true });
        } finally {
          await handle.close();
        }
      } catch {
        if (!info && !budget.expired()) info = await io.stat(file.path, { bigint: true });
      }
      const stable = info && evidence(info).stableId;
      if (!stable) return;
      const key = observationId(stable, Number(info.size));
      observations.add(key);
      identities.set(key, stable);
      unobserved.delete(id);
    });
    for (const id of unobserved) names.add(id);
    const generation =
      start && contiguous ? (followsListing ? listingGeneration(floor) : prior.generation) : null;
    const basis = digest(['forward', base, floor, start, generation]);
    inventory.generation = listingGeneration(inventory.attempt);
    const state = {
      ...previous,
      retry: undefined,
      inventory: { ...inventory, outcome: 'unresolved' },
      scan_after: contiguous ? inventory.generation.slice(0, 16) : undefined,
      listed_ids: [...names],
      pending_new: [...observations],
      forward: { ...prior, identities: Object.fromEntries(identities) },
    };
    await ctx.reserve(reservationKey(inventory, basis), state);
    log?.('usage_listing_incomplete', { files: candidates.length });
    // A partial directory cannot determine whether a session is missing.
    ledger.check(() => ({}), null, {});
    ledger.project(outside, {}, {});
    return ledger.publish(
      { budget, now, acceptsExtras: true, basis },
      {
        sampled_at: new Date(now).toISOString(),
        coverage_complete: false,
        backlog_files: candidates.length + 1,
        catchUp: true,
        state,
      },
    );
  }
  // Pending observations share the store's opaque identity map but are
  // outside the old seal. A stale seal never authorizes an offset.
  const observations = new Set(previous.pending_new ?? []);
  const committed = Object.entries(prior?.identities ?? {}).filter(([id]) => !observations.has(id));
  const baseline =
    previous.pending_new && prior
      ? { ...prior, identities: committed.length ? Object.fromEntries(committed) : undefined }
      : prior;
  const sealed = baseline && checkpoint(previous.files, baseline).seal === baseline.seal;
  const intact = sealed && prior.attempt === floor;
  const interrupted = sealed && followsListing && prior.attempt < floor;
  // A combined device/inode/birth digest never carries an interval across
  // upgrade, even if all old files still match or have since disappeared.
  const migrating = Object.values(previous.files).some((entry) => entry.fileId);
  let gap = migrating || (!!start && !intact && !interrupted);
  const files = {};
  const seen = new Set(candidates.map((c) => c.id));
  // A legacy full reader has no forward interval to extend. Snapshot it
  // like a cold source, but never turn an interrupted or damaged forward
  // checkpoint into history just because the server lost its start.
  const initial =
    Object.keys(ctx.state ?? {}).every((key) => key === 'inventory') ||
    (start === null &&
      previous === ctx.state &&
      !Object.hasOwn(previous, 'forward') &&
      !Object.values(previous.files).some(
        (row) =>
          row.split !== undefined ||
          row.history !== undefined ||
          row.boundary ||
          row.stableId ||
          row.fileId,
      ));
  // The identity map also records replay membership. If an ID in the
  // array was damaged, use the redundant list only when it reproduces
  // the saved seal. This never restores offset or interval authority.
  const priorIdentities = new Map(Object.entries(prior?.identities ?? {}));
  const identityIds = [...priorIdentities.keys()];
  const priorRows = new Map(Object.entries(previous.files));
  const replayIds =
    !intact &&
    identityIds.length &&
    checkpoint(previous.files, { ...prior, replay: identityIds }).seal === prior.seal
      ? identityIds
      : [...(prior?.replay ?? []), ...identityIds];
  // A verified historical prefix may need another handle check after
  // interruption. Only a newly observed change makes its loss a gap.
  const historyOnly = (row) =>
    (intact || interrupted) &&
    row?.stableId &&
    row.boundary &&
    row.o === row.s &&
    row.split === row.s;
  const recheck = new Set(
    replayIds.filter((id) => historyOnly(priorRows.get(id)) && !priorIdentities.has(id)),
  );
  const required = new Set([
    ...replayIds.filter((id) => !recheck.has(id)),
    ...(prior?.cold ?? []),
    ...(previous.listed_ids ?? []),
    ...(previous.pending_new ?? []),
    ...(previous.waiting ?? []),
  ]);
  for (const [id, row] of Object.entries(previous.files))
    if (historyOnly(row)) {
      // Equal-size observations of an already verified prefix are history.
      // A larger observation remains outstanding even if the name vanished.
      required.delete(observationId(row.stableId, row.s));
      if (interrupted && !priorIdentities.has(id)) required.delete(id);
    } else if (!intact || row.o !== row.s) required.add(id);
  const restart = new Set([...seen, ...required]);
  const positions = new Map();
  if (intact)
    for (const id of required) {
      const row = priorRows.get(id);
      if (row?.stableId) positions.set(row.stableId, id);
    }
  function moveRow(row, from, to) {
    if (!row.receipt || !outside.bound(row, from)) return { ...row };
    outside.begin(row);
    return { ...row, receipt: outside.receipt(row, to) };
  }
  const scanned = await visit(candidates, budget, async ({ file, id }) => {
    // Only a previously sealed historical prefix can survive interruption.
    // Reopen it and verify the boundary here, even on a matching stat.
    const history = interrupted && historyOnly(priorRows.get(id)) && !required.has(id);
    let entry = intact || history ? indexed[id] : null;
    const same = !history && !recheck.has(id) && (await unchangedStat(io, file, entry));
    if (same && (!entry.receipt || outside.bound(entry, id))) {
      restart.delete(id);
      describe(file, same);
      files[id] = entry;
      return;
    }
    if (budget.expired()) throw Error('budget');
    let handle;
    try {
      handle = await io.open(file.path, 'r');
      const raw = await handle.stat({ bigint: true });
      describe(file, raw);
      const proof = evidence(raw);
      file.identity = proof.stableId;
      // A path is a lookup hint. Verify the prior boundary on this handle
      // before adopting an unread position from a different path.
      const from = positions.get(proof.stableId);
      if (from && from !== id) entry = moveRow(indexed[from], from, id);
      const info = { size: file.size };
      const i = String(raw.ino);
      if (entry?.fileId) {
        // Only reuse the read position when the entire original identity
        // matches. The old numeric inode alone may have lost high bits.
        // A mismatch, including uncertain birth time, needs one full replay.
        const combined = digest([
          String(raw.dev),
          i,
          raw.birthtimeNs > 0n ? String(raw.birthtimeNs) : null,
        ]);
        if (!proof.stableId || combined !== entry.fileId) entry = null;
        else entry = { ...entry, i };
      }
      // Split-identity checkpoints already have a native-width digest.
      // Rebind their old numeric cursor only after an exact digest match.
      if (entry?.stableId && entry.stableId === proof.stableId && entry.i !== i)
        entry = { ...entry, i, proof: null, pin: null };
      const replaced = entry?.stableId && proof.stableId && entry.stableId !== proof.stableId;
      let unchanged = entry?.s === info.size;
      if (
        entry &&
        (replaced ||
          entry.i !== i ||
          info.size < entry.s ||
          entry.boundary !== (await boundary(handle, entry, budget)))
      ) {
        gap = true;
        // The first forward reader had no prefix sample. Matching that
        // format can only recover a read position, never coverage or
        // placement. Keep the unread suffix blocking in the new interval.
        const legacy =
          !replaced &&
          entry.i === i &&
          info.size >= entry.s &&
          entry.boundary === (await boundary(handle, entry, budget, false));
        entry = legacy
          ? { i, o: entry.o, split: entry.o, history: 0, pathVersion: 4, x: entry.x }
          : null;
        unchanged = false;
      }
      const verifiedPosition = !!entry;
      if (!entry) {
        unchanged = false;
        const split = initial ? await splitAt(handle, info.size, budget) : 0;
        entry =
          split < 0
            ? { i, o: info.size, split: info.size, history: 0, pathVersion: 4, x: 1 }
            : { i, o: split, split, history: 0, pathVersion: 4 };
      }
      if (entry.fileId || (entry.receipt && !outside.bound(entry, id))) {
        unchanged = false;
        // Migration and registry changes both invalidate placement.
        // Revisit the old prefix as background work using today's registry.
        entry = { i, o: entry.o, split: entry.o, history: 0, pathVersion: 4, x: entry.x };
      }
      entry.s = info.size;
      entry.stableId = proof.stableId;
      entry.stamp = proof.stamp;
      if (!unchanged) entry.boundary = await boundary(handle, entry, budget);
      files[id] = entry;
      if (verifiedPosition || initial) restart.delete(id);
    } catch (error) {
      // Failed opens have no cursor. A path stat can bind work to a file
      // for later discovery, but can never authorize an offset.
      if (!file.identity && !budget.expired()) {
        try {
          const info = await io.stat(file.path, { bigint: true });
          file.identity = evidence(info).stableId;
          file.size = Number(info.size);
        } catch {
          // Keep the name pending even if metadata is also unavailable.
        }
      }
      throw error;
    } finally {
      await handle?.close();
    }
  });
  // A name first discovered on recovery was outside the partial inventory.
  // Read it from zero and require a subsequent complete sweep.
  if (
    interrupted &&
    candidates.some(({ id }) => {
      const row = files[id];
      return row && !priorRows.has(id) && !observations.has(observationId(row.stableId, row.s));
    })
  )
    gap = true;
  const ready = scanned;
  const missing = new Set();
  const pendingIds = new Map();
  const observed = new Set(
    Object.values(files)
      .map((entry) => entry.stableId)
      .filter(Boolean),
  );
  for (const { id, file } of candidates) {
    if (!files[id]) {
      const row = priorRows.get(id);
      if (
        historyOnly(row) &&
        !required.has(id) &&
        (!file.identity || file.identity === row.stableId) &&
        (file.size === undefined || file.size === row.s)
      ) {
        pendingIds.set(id, undefined);
        continue;
      }
      const stable = file.identity ?? row?.stableId ?? priorIdentities.get(id);
      if (!stable || !observed.has(stable)) pendingIds.set(id, stable);
    }
  }
  // Traversal is not atomic. A file can move into an already visited
  // directory and disappear from the listing without leaving the root.
  // Include its obligation in the same verification gate as listed rows.
  const outstanding = new Set(pendingIds.values());
  for (const id of required) {
    const row = priorRows.get(id);
    const stable = row?.stableId ?? priorIdentities.get(id);
    if (stable && (observed.has(stable) || outstanding.has(stable))) continue;
    if (stable) outstanding.add(stable);
    // The original name may already refer to a different file. Keep the
    // displaced row in a separate local slot until its identity returns.
    let slot = id;
    if (seen.has(id)) {
      if (!stable || pendingIds.get(id) === stable) continue;
      slot = digest(['unread', stable]).slice(0, 16);
      while (seen.has(slot) || required.has(slot)) slot = digest(slot).slice(0, 16);
    }
    seen.add(slot);
    gap = true;
    if (ready) missing.add(slot);
    pendingIds.set(slot, stable);
    if (intact && row) files[slot] = moveRow(row, id, slot);
  }
  // Keep the missing identities in the pre-reservation checkpoint. Only
  // a successful break can discharge them in the new interval.
  let replay = [...pendingIds.keys()];
  let identities = [...pendingIds.values()].some(Boolean)
    ? Object.fromEntries([...pendingIds].filter(([, stable]) => stable))
    : undefined;
  const scanMs = Date.now() - budget.started;
  // A single retry is allowed for a missed sweep. A held inventory only
  // gets another attempt when smaller or at least a quarter faster to scan.
  // Keep the original benchmark during the hold so jitter cannot reset it.
  const hold = prior?.hold;
  const held =
    !!hold && candidates.length >= hold.files && (hold.ms === 0 || scanMs > hold.ms * 0.75);
  const generation = intact && !prior.preparing && !gap && start ? prior.generation : null;
  const basis = digest([missing.size ? 'forward-gap' : 'forward', base, floor, start, generation]);
  inventory.generation = digest([inventory.generation, randomUUID()]);
  // When a listed row has no trustworthy cursor, persist only its
  // opaque ID. Never bless a floor-stale offset with a fresh seal.
  const saved = () => ({
    v: 1,
    files: sanitizeFiles(files, known),
    inventory,
    forward: {
      ...checkpoint(files, { ...inventory, preparing: !ready, replay, identities }),
      ...(identities ? { identities } : {}),
      ...(replay.length ? { replay } : {}),
      ...(!ready ? { preparing: true } : {}),
      ...(held ? { hold } : prior?.retryCheck ? { retryCheck: true } : {}),
    },
  });
  function snapshotState() {
    if (ready) return saved();
    // Retry from the last authenticated position on a transient failure.
    // These rows still need revalidation before they can supply coverage.
    if (intact)
      for (const [id, entry] of Object.entries(previous.files))
        if (
          seen.has(id) &&
          !files[id] &&
          (!entry.stableId || !pendingIds.get(id) || pendingIds.get(id) === entry.stableId)
        )
          files[id] = entry;
    return saved();
  }
  const snapshot = snapshotState();
  // A successful POST can still mean the server rejected a stale basis.
  // Keep the pre-read positions for the advertised floor until the next
  // GET distinguishes rejection from acceptance. Include newly observed
  // obligations, but never use an unaccepted generation for continuity.
  const retryForward = {
    ...snapshot.forward,
    attempt: floor,
    generation: generation ?? inventory.generation,
    ...(!generation ? { preparing: true } : {}),
  };
  retryForward.seal = checkpoint(snapshot.files, retryForward).seal;
  if (ready || Object.keys(snapshot.files).length)
    snapshot.retry = { v: 1, files: {}, forward: retryForward };
  await ctx.reserve(reservationKey(inventory, basis), snapshot);

  if (missing.size) {
    for (const id of missing) {
      delete files[id];
    }
    replay = [];
    identities = undefined;
    log?.('usage_source_gap', { files: missing.size });
  }
  const verifiedFiles = {};
  const pending = [];
  const originals = new Map();
  let pendingTurns = 0;
  async function read({ file, id }, history) {
    const current = files[id];
    const end = history ? current.split : file.size;
    const offset = history ? current.history : current.o;
    const entry = { ...current, o: offset, x: history ? current.skipHistory : current.x };
    if (!offset) {
      entry.placed = [];
      entry.anchor = '';
    } else if (
      validPlacement(entry.proof, entry.i, offset, known.hashes) &&
      entry.proof.size === offset
    ) {
      entry.placed = entry.proof.placed;
      entry.anchor = entry.proof.anchor;
    } else {
      entry.placed = null;
      entry.anchor = null;
    }
    outside.begin(current);
    const turns = ledger.begin();
    // Keep room to bind a checkpoint even when a read fills the pass.
    const ceiling = budget.byteEnd;
    budget.byteEnd -= 2 * boundaryBytes;
    try {
      await readNew({ ...file, size: end }, entry, known, turns, budget, io);
    } finally {
      budget.byteEnd = ceiling;
    }
    if (entry.ambiguous) {
      // Unclassifiable historical bytes have no authority over a later
      // interval. Never admit their turns or advance a forward cursor.
      if (!history) {
        gap = true;
        const scan = budget.providerScan[file.client];
        if (Object.hasOwn(scan, 'malformed')) scan.malformed = true;
      }
      return;
    }
    if (entry.o === offset) return;
    const next = history
      ? { ...entry, history: entry.o, skipHistory: entry.x, x: current.x, o: current.o }
      : entry;
    if (entry.placed?.length && entry.anchor && !entry.u?.length)
      next.proof = sealPlacement({
        inode: entry.i,
        size: entry.o,
        anchor: entry.anchor,
        placed: entry.placed,
      });
    else next.proof = null;
    delete next.anchor;
    delete next.placed;
    next.receipt = outside.receipt(next, id);
    const handle = await io.open(file.path, 'r');
    try {
      if ((await boundary(handle, current, budget)) !== current.boundary) {
        gap = true;
        return;
      }
      next.boundary = await boundary(handle, next, budget);
    } finally {
      await handle.close();
    }
    if (!originals.has(id)) originals.set(id, current);
    files[id] = next;
    pendingTurns += turns.size;
    pending.push({ id, turns });
    if (!history && next.o > offset) budget.providerScan[file.client].logs_grew++;
  }
  const recent = candidates.sort((a, b) => b.file.mtime - a.file.mtime);
  // Give the newest turns the first share of the pass budget. Prefer
  // shorter appends only when the modification times are identical.
  const forward = ready
    ? [...recent].sort(
        (a, b) =>
          b.file.mtime - a.file.mtime ||
          a.file.size - files[a.id].o - (b.file.size - files[b.id].o),
      )
    : [];
  // Leave the final verification its own time and byte allowance.
  const expired = budget.expired;
  const until = budget.started + limits.maxMs * 0.7;
  // Budget history against the observed cost of sweeping this inventory.
  // The margin covers per-file work already in progress at the deadline.
  const historyUntil = Math.min(until, budget.started + limits.maxMs - scanMs * 1.1);
  let readUntil = until;
  const spent = budget.spent.bind(budget);
  budget.spent = (...args) =>
    Date.now() >= readUntil || pendingTurns + outside.size() >= limits.maxRecords || spent(...args);
  const spare = Math.min(limits.maxBytes / 2, boundaryBytes * (candidates.length + 1));
  budget.byteEnd = limits.maxBytes - spare;
  if (ready)
    for (const history of [false, true]) {
      // One missed sweep buys a pass without optional backfill. Only the
      // scheduling hint survives. Every file is verified from scratch.
      if (history && (prior?.retryCheck || held)) break;
      if (history) readUntil = historyUntil;
      for (const candidate of history ? recent : forward) {
        const e = files[candidate.id];
        if (history ? e.history >= e.split : e.o >= e.s) continue;
        if (budget.spent(ledger.keys) || budget.byteEnd - budget.bytes <= 2 * boundaryBytes) break;
        budget.recordEnd = limits.maxRecords - pendingTurns;
        try {
          await read(candidate, history);
        } catch {
          /* Retry from the last verified offset. */
        }
      }
      if (Object.values(files).some((e) => e.o < e.s)) break;
    }
  budget.byteEnd = limits.maxBytes;
  const before = budget.bytes;
  const began = Date.now();
  // Even while held, verify newly read files so live turns can be sent.
  // This subset is never a coverage witness.
  const targets = held ? candidates.filter(({ id }) => originals.has(id)) : candidates;
  let statFiles = 0;
  const verified =
    ready &&
    (await visit(targets, budget, async ({ file, id }) => {
      const e = files[id];
      if (await unchangedStat(io, file, e)) {
        statFiles++;
        verifiedFiles[id] = e;
        return;
      }
      const handle = await io.open(file.path, 'r');
      try {
        const info = await handle.stat({ bigint: true });
        const proof = evidence(info);
        if (
          (proof.stableId && e.stableId && proof.stableId !== e.stableId) ||
          String(info.ino) !== e.i ||
          Number(info.size) < e.s ||
          (await boundary(handle, e, budget)) !== e.boundary
        ) {
          gap = true;
          return;
        }
        // A later append belongs to the next pass. Never pin its size
        // to a fingerprint of the shorter snapshot.
        if (Number(info.size) === e.s) {
          e.stableId = proof.stableId;
          e.stamp = proof.stamp;
        }
        verifiedFiles[id] = e;
      } finally {
        await handle.close();
      }
    }));
  const checked = !held && verified;
  const exhausted = held || (ready && !checked && prior?.retryCheck === true);
  log?.('usage_recheck', {
    held: Number(exhausted),
    stat_files: statFiles,
    files: Object.keys(verifiedFiles).length,
    bytes: budget.bytes - before,
    ms: Date.now() - began,
  });
  for (const { id, turns } of pending) if (verifiedFiles[id]) ledger.admit(turns);
  for (const [id, original] of originals) if (!verifiedFiles[id]) files[id] = original;
  const session = ledger.check(collector, settings.session_check, {
    previous: previous.session,
    indexed,
    candidates,
    files: verifiedFiles,
    known,
    now,
  });
  Object.assign(files, verifiedFiles);
  const anonymous = ledger.project(outside, verifiedFiles, files);
  for (const [id, due] of anonymous.remaining) if (checked) files[id].receipt.due = due;
  // Certification gate: every listed file must have a verified cursor
  // through the snapshot end. A forced replay must also have no prefix
  // delegated to nonblocking history.
  let backlog = 0;
  for (const id of seen) {
    const entry = verifiedFiles[id];
    if (!entry || entry.o !== entry.s || (restart.has(id) && entry.split !== 0)) backlog++;
  }
  const complete =
    checked && !gap && !expired() && !known.ambiguous && anonymous.complete && !backlog;
  log?.('usage_read', {
    files: pending.length,
    turns: ledger.keys.size,
    long_lines: budget.longLines,
    bytes: budget.bytes,
    backlog_files: backlog,
    history_files: Object.values(files).filter((e) => e.history < e.split).length,
  });
  const state = ready ? saved() : snapshot;
  if (ready) {
    // Store only rows changed or removed after reservation. The retry
    // seal covers the entire reconstructed map, including unchanged rows.
    const beforeRead = Object.entries(snapshot.files).filter(
      ([id, row]) =>
        originals.has(id) ||
        missing.has(id) ||
        row.stamp !== files[id]?.stamp ||
        row.stableId !== files[id]?.stableId,
    );
    state.retry = { ...snapshot.retry, files: Object.fromEntries(beforeRead) };
    delete state.forward.retryCheck;
    if (exhausted) state.forward.hold = held ? hold : { files: candidates.length, ms: scanMs };
    else if (!checked) state.forward.retryCheck = true;
  }
  state.inventory = { ...inventory, outcome: complete ? 'resolved' : 'unresolved' };
  if (session.state) state.session = session.state;
  return ledger.publish(
    { budget, now, acceptsExtras: true, basis },
    {
      ...(session.afterUsageSave ? { afterUsageSave: session.afterUsageSave } : {}),
      sampled_at: new Date(now).toISOString(),
      coverage_complete: complete,
      backlog_files: backlog + (checked ? 0 : 1),
      catchUp: !complete && !exhausted,
      state,
    },
  );
}
