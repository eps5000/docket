/** Prospective Orca audit detail lifecycle. The marker is a durable sequence boundary. */
import { createHash, randomUUID } from 'node:crypto';
import { ToolError, type OrcaAuditRecord } from '@docket/shared';
import type Database from 'better-sqlite3';
import { dataChecksums, type DataChecksums } from '../jobs/backup.js';
import type { WriteContext } from './write.js';

export const AUDIT_LIFECYCLE_KEY = 'orca_audit_lifecycle_v1';
export const AUDIT_DETAIL_DAYS = 14;
const cutoverBlocked = new WeakSet<Database.Database>();
const cutoverSeen = new WeakMap<Database.Database, 'none' | 'possible' | 'orphan'>();
const recoveredBounds = new WeakMap<
  Database.Database,
  { cutoverSeq: number; prunedThroughSeq: number }
>();

class AuditMarkerError extends Error {}

/** A failed startup proof leaves subsequent observations in the preserved pre-cutover era. */
export function setAuditCutoverBlocked(sqlite: Database.Database, blocked: boolean): void {
  if (blocked) cutoverBlocked.add(sqlite);
  else cutoverBlocked.delete(sqlite);
}

export function isAuditCutoverBlocked(sqlite: Database.Database): boolean {
  return cutoverBlocked.has(sqlite);
}

export interface AuditMarker {
  cutover_seq: number;
  cutover_at: string;
  pruned_through_seq: number;
  last_compacted_at: string | null;
}

const validMarker = (value: unknown): value is AuditMarker => {
  if (!value || typeof value !== 'object') return false;
  const m = value as Partial<AuditMarker>;
  return (
    Number.isSafeInteger(m.cutover_seq) &&
    m.cutover_seq! > 0 &&
    !Number.isNaN(Date.parse(m.cutover_at ?? '')) &&
    Number.isSafeInteger(m.pruned_through_seq) &&
    m.pruned_through_seq! >= 0 &&
    (m.last_compacted_at === null ||
      (typeof m.last_compacted_at === 'string' && !Number.isNaN(Date.parse(m.last_compacted_at))))
  );
};

export function readAuditMarker(sqlite: Database.Database): AuditMarker | null {
  const row = sqlite
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get(AUDIT_LIFECYCLE_KEY) as { value: string } | undefined;
  if (!row) {
    let state = cutoverSeen.get(sqlite);
    if (!state || state === 'possible') {
      state =
        sqlite
          .prepare(
            `SELECT 1 FROM events WHERE type = 'sync.ingested'
             AND json_valid(data) AND json_extract(data, '$.source') = 'orca-audit'
             AND json_extract(data, '$.action') = 'cutover' LIMIT 1`,
          )
          .get() !== undefined
          ? 'orphan'
          : 'none';
      cutoverSeen.set(sqlite, state);
    }
    if (state === 'orphan')
      throw new AuditMarkerError(
        'Orca audit cutover event has no lifecycle marker; compaction is disabled.',
      );
    return null;
  }
  cutoverSeen.set(sqlite, 'possible');
  let value: unknown;
  try {
    value = JSON.parse(row.value);
  } catch {
    throw new AuditMarkerError('Orca audit lifecycle marker is invalid; compaction is disabled.');
  }
  if (!validMarker(value))
    throw new AuditMarkerError('Orca audit lifecycle marker is invalid; compaction is disabled.');
  const marker = value as AuditMarker;
  const anchor = sqlite
    .prepare(
      `SELECT 1 FROM events WHERE seq = ? AND type = 'sync.ingested'
     AND json_valid(data) AND json_extract(data, '$.source') = 'orca-audit'
     AND json_extract(data, '$.action') = 'cutover'`,
    )
    .get(marker.cutover_seq);
  if (
    !anchor ||
    (marker.pruned_through_seq !== 0 && marker.pruned_through_seq <= marker.cutover_seq)
  )
    throw new AuditMarkerError(
      'Orca audit lifecycle marker has no valid cutover event; compaction is disabled.',
    );
  return marker;
}

export function ensureAuditMarker(w: WriteContext): AuditMarker | null {
  let existing: AuditMarker | null;
  try {
    existing = readAuditMarker(w.db.sqlite);
  } catch {
    // Collector freshness continues; only retention is disabled by a bad marker.
    w.warn('Orca audit lifecycle marker is invalid; compaction is disabled.');
    return null;
  }
  if (existing) return existing;
  if (cutoverBlocked.has(w.db.sqlite)) return null;
  const cutover_seq = w.event({
    type: 'sync.ingested',
    summary: 'Orca audit detail cutover recorded',
    data: { source: 'orca-audit', action: 'cutover' },
  });
  const marker: AuditMarker = {
    cutover_seq,
    cutover_at: w.now,
    pruned_through_seq: 0,
    last_compacted_at: null,
  };
  w.insert('settings', { key: AUDIT_LIFECYCLE_KEY, value: marker });
  cutoverSeen.set(w.db.sqlite, 'possible');
  return marker;
}

const CATEGORY_KEYS = [
  'outcome',
  'liveness',
  'terminal_state',
  'protected_hold',
  'agent_state',
  'worktree_status',
  'live_terminals',
  'suspected_processes',
  'process_read',
  'artifacts',
] as const;
export type AuditCategories = Pick<OrcaAuditRecord, (typeof CATEGORY_KEYS)[number]>;
export function auditCategories(record: OrcaAuditRecord): AuditCategories {
  return Object.fromEntries(CATEGORY_KEYS.map((key) => [key, record[key]])) as AuditCategories;
}
export const sameAuditCategories = (a: OrcaAuditRecord, b: OrcaAuditRecord): boolean =>
  CATEGORY_KEYS.every((key) => a[key] === b[key]);

function observationHash(sqlite: Database.Database): string {
  const hash = createHash('sha256');
  for (const row of sqlite
    .prepare(
      'SELECT id, resource_observation FROM runs WHERE resource_observation IS NOT NULL ORDER BY id',
    )
    .iterate())
    hash.update(JSON.stringify(row));
  return hash.digest('hex');
}

function recoveredAuditBounds(sqlite: Database.Database): {
  cutoverSeq: number;
  prunedThroughSeq: number;
} {
  const cached = recoveredBounds.get(sqlite);
  if (cached) return cached;
  const bounds = { cutoverSeq: 0, prunedThroughSeq: 0 };
  for (const row of sqlite
    .prepare("SELECT seq, data FROM events WHERE type = 'sync.ingested' ORDER BY seq")
    .iterate() as Iterable<{ seq: number; data: string | null }>) {
    if (!row.data) continue;
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(row.data) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (!data || typeof data !== 'object') continue;
    if (data.source !== 'orca-audit') continue;
    if (data.action === 'cutover') bounds.cutoverSeq = row.seq;
    if (
      data.action === 'compacted' &&
      Number.isSafeInteger(data.pruned_through_seq) &&
      (data.pruned_through_seq as number) > bounds.prunedThroughSeq
    )
      bounds.prunedThroughSeq = data.pruned_through_seq as number;
  }
  recoveredBounds.set(sqlite, bounds);
  return bounds;
}

export function assertAuditCursor(sqlite: Database.Database, cursor: number, latest: number): void {
  let cutoverSeq: number;
  let prunedThroughSeq: number;
  try {
    const marker = readAuditMarker(sqlite);
    if (!marker) return;
    cutoverSeq = marker.cutover_seq;
    prunedThroughSeq = marker.pruned_through_seq;
  } catch (error) {
    if (!(error instanceof AuditMarkerError)) throw error;
    const recovered = recoveredAuditBounds(sqlite);
    cutoverSeq = recovered.cutoverSeq;
    prunedThroughSeq = recovered.prunedThroughSeq;
  }
  if (prunedThroughSeq > 0 && cursor <= prunedThroughSeq) {
    throw new ToolError(
      'validation',
      'Orca audit detail after this cursor was compacted; a complete replay is impossible. Reread current item and run state, then begin again without a cursor.',
      {
        details: {
          kind: 'cursor_gap',
          cursor: String(cursor),
          pruned_through_seq: String(prunedThroughSeq),
          cutover_seq: String(cutoverSeq),
          latest_cursor: String(latest),
        },
      },
    );
  }
}

interface AuditEvent {
  seq: number;
  at: string;
  item_id: string;
  data: string;
}
interface SummaryData {
  source: 'orca-audit';
  audit_summary: true;
  item_id: string;
  run_id: string;
  dispatch_id: string;
  first_change_at: string;
  last_change_at: string;
  first_change_seq: number;
  last_change_seq: number;
  category_change_count: number;
  first_categories: AuditCategories;
  last_categories: AuditCategories;
  latest_observed_at: string;
  compacted_through_seq: number;
  objects: [{ kind: 'run'; id: string }];
}

/** The caller must have verified a fresh backup and isolated restore first. */
export function compactAuditDetail(
  sqlite: Database.Database,
  now: Date,
  verified: { archiveChecksums: DataChecksums; fileSha: (path: string) => string | null },
): {
  deleted: number;
  anchors: number;
  pruned_through_seq: number;
  candidate_first_seq: number | null;
  candidate_last_seq: number | null;
} {
  return sqlite
    .transaction(() => {
      const marker = readAuditMarker(sqlite);
      if (!marker)
        throw new Error('Orca audit lifecycle marker is missing; compaction is disabled.');
      const archiveMaxSeq = verified.archiveChecksums.events.max_seq;
      const before = dataChecksums(sqlite, verified.fileSha);
      const archivedEvents = dataChecksums(sqlite, verified.fileSha, {
        throughSeq: archiveMaxSeq,
      }).events;
      if (
        archivedEvents.count !== verified.archiveChecksums.events.count ||
        archivedEvents.max_seq !== archiveMaxSeq ||
        archivedEvents.sha256 !== verified.archiveChecksums.events.sha256
      )
        throw new Error(
          'Live archived event prefix differs from the verified pre-pass restore; compaction is disabled.',
        );
      const prefix = dataChecksums(sqlite, verified.fileSha, {
        throughSeq: marker.cutover_seq,
      }).events;
      const observations = observationHash(sqlite);
      const cutoff = new Date(now.getTime() - AUDIT_DETAIL_DAYS * 86_400_000).toISOString();
      type Entry = { row: AuditEvent; data: Record<string, unknown> };
      type Group = {
        anchor: Entry;
        prior: SummaryData | null;
        first: Entry | null;
        last: Entry | null;
        fresh: number;
        remove: number[];
      };
      const groups = new Map<string, Group>();
      let candidate_first_seq: number | null = null;
      let candidate_last_seq: number | null = null;
      const countCandidate = (seq: number) => {
        candidate_first_seq =
          candidate_first_seq === null ? seq : Math.min(candidate_first_seq, seq);
        candidate_last_seq = candidate_last_seq === null ? seq : Math.max(candidate_last_seq, seq);
      };
      const categoryRows = sqlite.prepare(
        `SELECT seq, at, item_id, data FROM events
       WHERE seq > ? AND seq <= ? AND at < ? AND type = 'run.status_updated'
         AND json_valid(data) AND json_extract(data, '$.source') = 'orca-audit'
       ORDER BY seq`,
      );
      for (const row of categoryRows.iterate(
        marker.cutover_seq,
        archiveMaxSeq,
        cutoff,
      ) as Iterable<AuditEvent>) {
        countCandidate(row.seq);
        const data = JSON.parse(row.data) as Record<string, unknown>;
        if (typeof data.run_id !== 'string' || typeof data.dispatch_id !== 'string' || !row.item_id)
          throw new Error('Orca audit detail has no stable run identity; compaction is disabled.');
        const key = JSON.stringify([row.item_id, data.run_id, data.dispatch_id]);
        const entry = { row, data };
        const group = groups.get(key);
        if (!group) {
          const summary = data.audit_summary === true;
          groups.set(key, {
            anchor: entry,
            prior: summary ? (data as unknown as SummaryData) : null,
            first: summary ? null : entry,
            last: summary ? null : entry,
            fresh: summary ? 0 : 1,
            remove: [],
          });
        } else if (data.audit_summary === true) {
          if (group.prior)
            throw new Error('Duplicate Orca audit summary anchor; compaction is disabled.');
          group.remove.push(group.anchor.row.seq);
          group.anchor = entry;
          group.prior = data as unknown as SummaryData;
        } else {
          group.first ??= entry;
          group.last = entry;
          group.fresh += 1;
          group.remove.push(row.seq);
        }
      }
      let deleted = 0;
      let anchors = 0;
      let watermark = marker.pruned_through_seq;
      const update = sqlite.prepare(
        'UPDATE events SET summary = ?, data = ? WHERE seq = ? AND seq > ?',
      );
      const remove = sqlite.prepare('DELETE FROM events WHERE seq = ? AND seq > ?');
      for (const group of groups.values()) {
        if (group.fresh === 0) continue;
        const { anchor, prior } = group;
        const first = group.first!;
        const last = group.last!;
        const firstCategories = first.data.prior_categories ?? first.data.new_categories;
        const lastCategories = last.data.new_categories;
        if (!firstCategories || !lastCategories)
          throw new Error('Orca audit categories are missing; compaction is disabled.');
        const earliest = !prior || first.row.seq < prior.first_change_seq;
        const latest = !prior || last.row.seq > prior.last_change_seq;
        const summary: SummaryData = {
          source: 'orca-audit',
          audit_summary: true,
          item_id: anchor.row.item_id,
          run_id: anchor.data.run_id as string,
          dispatch_id: anchor.data.dispatch_id as string,
          first_change_at: earliest ? first.row.at : prior.first_change_at,
          last_change_at: latest ? last.row.at : prior.last_change_at,
          first_change_seq: earliest ? first.row.seq : prior.first_change_seq,
          last_change_seq: latest ? last.row.seq : prior.last_change_seq,
          category_change_count: (prior?.category_change_count ?? 0) + group.fresh,
          first_categories: (earliest
            ? firstCategories
            : prior.first_categories) as AuditCategories,
          last_categories: (latest ? lastCategories : prior.last_categories) as AuditCategories,
          latest_observed_at: latest ? (last.data.observed_at as string) : prior.latest_observed_at,
          compacted_through_seq: Math.max(prior?.compacted_through_seq ?? 0, last.row.seq),
          objects: [{ kind: 'run', id: anchor.data.run_id as string }],
        };
        update.run(
          `Orca audit summary for ${summary.run_id}: ${summary.first_change_at} to ${summary.last_change_at}`,
          JSON.stringify(summary),
          anchor.row.seq,
          marker.cutover_seq,
        );
        anchors += 1;
        for (const seq of group.remove) {
          deleted += remove.run(seq, marker.cutover_seq).changes;
          watermark = Math.max(watermark, seq);
        }
      }
      const quiet = sqlite
        .prepare(
          `SELECT seq FROM events WHERE seq > ? AND seq <= ? AND at < ? AND type = 'sync.ingested'
       AND json_valid(data) AND json_extract(data, '$.source') = 'orca-audit'
       AND coalesce(json_extract(data, '$.action'), '') != 'cutover'`,
        )
        .all(marker.cutover_seq, archiveMaxSeq, cutoff) as { seq: number }[];
      for (const row of quiet) {
        countCandidate(row.seq);
        deleted += remove.run(row.seq, marker.cutover_seq).changes;
        watermark = Math.max(watermark, row.seq);
      }
      if (deleted || anchors) {
        const next: AuditMarker = {
          ...marker,
          pruned_through_seq: watermark,
          last_compacted_at: now.toISOString(),
        };
        sqlite
          .prepare('UPDATE settings SET value = ?, updated_at = ? WHERE key = ?')
          .run(JSON.stringify(next), now.toISOString(), AUDIT_LIFECYCLE_KEY);
        sqlite
          .prepare(
            `INSERT INTO events (at, actor_kind, type, summary, data, mutation_id)
         VALUES (?, 'system', 'sync.ingested', ?, ?, ?)`,
          )
          .run(
            now.toISOString(),
            'Orca audit detail compacted',
            JSON.stringify({
              source: 'orca-audit',
              action: 'compacted',
              deleted,
              anchors,
              cutover_seq: marker.cutover_seq,
              pruned_through_seq: watermark,
            }),
            randomUUID(),
          );
        const after = dataChecksums(sqlite, verified.fileSha);
        const afterPrefix = dataChecksums(sqlite, verified.fileSha, {
          throughSeq: marker.cutover_seq,
        }).events;
        const integrity = sqlite.pragma('integrity_check', { simple: true });
        if (
          integrity !== 'ok' ||
          before.items.sha256 !== after.items.sha256 ||
          before.documents.sha256 !== after.documents.sha256 ||
          prefix.sha256 !== afterPrefix.sha256 ||
          prefix.count !== afterPrefix.count ||
          observations !== observationHash(sqlite)
        )
          throw new Error('Audit compaction post-pass proof failed; transaction rolled back.');
      }
      recoveredBounds.delete(sqlite);
      return {
        deleted,
        anchors,
        pruned_through_seq: watermark,
        candidate_first_seq,
        candidate_last_seq,
      };
    })
    .immediate();
}
