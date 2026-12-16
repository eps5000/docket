/** Bounded, restart-safe bookkeeping for repeated per-item cleanup failures. */
import { maskSecretLikeText } from '@docket/shared';
import type { Db } from '../db/client.js';
import { CLOSED_TICKET_RUNS_SQL } from './closed-ticket-runs.js';

const PREFIX = 'sweep.failure:';
export type SweepPhase =
  'closed' | 'parks' | 'leases' | 'children' | 'holds' | 'parts' | 'chat-turns';

export interface SweepFailure {
  phase: SweepPhase;
  id: string;
  item_id: string;
  project_key: string;
  count: number;
  since: string;
  reason?: string;
}

/** Errors can contain pasted credentials; keep only a short, single-line diagnosis. */
export function sweepFailureReason(error: unknown): string {
  const message =
    error instanceof Error ? error.message : typeof error === 'string' ? error : 'Unexpected error';
  return (
    maskSecretLikeText(message).replace(/\s+/g, ' ').trim().slice(0, 180) || 'Unexpected error'
  );
}

function itemOf(db: Db, phase: SweepPhase, id: string) {
  const query =
    phase === 'parts'
      ? 'SELECT item_id, project_key FROM part_leases WHERE id = ?'
      : phase === 'chat-turns'
        ? `SELECT c.item_id, c.project_key FROM chat_turns t JOIN chats c ON c.id = t.chat_id
           WHERE t.id = ? AND c.item_id IS NOT NULL`
        : `SELECT r.item_id, i.project_key FROM runs r JOIN items i ON i.id = r.item_id
           WHERE r.id = ?`;
  return db.sqlite.prepare(query).get(id) as { item_id: string; project_key: string } | undefined;
}

export function recordSweepFailure(
  db: Db,
  phase: SweepPhase,
  id: string,
  now: string,
  error: unknown,
): SweepFailure | null {
  const item = itemOf(db, phase, id);
  if (!item) return null;
  const key = `${PREFIX}${phase}:${id}`;
  const row = db.sqlite.prepare('SELECT value FROM workflow_meta WHERE key = ?').get(key) as
    { value: string } | undefined;
  let previous: SweepFailure | null = null;
  try {
    previous = row ? (JSON.parse(row.value) as SweepFailure) : null;
  } catch {
    // A malformed monitoring row must not stop cleanup either.
  }
  const failure: SweepFailure = {
    phase,
    id,
    item_id: item.item_id,
    project_key: item.project_key,
    count: Math.min((previous?.count ?? 0) + 1, 2),
    since: previous?.since ?? now,
    reason: sweepFailureReason(error),
  };
  db.sqlite
    .prepare(
      'INSERT INTO workflow_meta (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
    )
    .run(key, JSON.stringify(failure));
  return failure;
}

export function clearSweepFailure(db: Db, phase: SweepPhase, id: string): void {
  db.sqlite.prepare('DELETE FROM workflow_meta WHERE key = ?').run(`${PREFIX}${phase}:${id}`);
}

/** A primary-key range scan sees only failed candidates, not all 5,000 items. */
export function repeatedSweepFailures(db: Db): SweepFailure[] {
  const rows = db.sqlite
    .prepare('SELECT value FROM workflow_meta WHERE key >= ? AND key < ? ORDER BY key')
    .all(PREFIX, 'sweep.failure;') as { value: string }[];
  const failures: SweepFailure[] = [];
  for (const row of rows) {
    try {
      const failure = JSON.parse(row.value) as SweepFailure;
      if (failure.count >= 2) failures.push(failure);
    } catch {
      // Ignore malformed monitoring data; the next failed pass replaces it.
    }
  }
  return failures;
}

/** A manual release or deletion also clears the signal on the next pass. */
export function pruneRecoveredSweepFailures(db: Db, now: string): void {
  const rows = db.sqlite
    .prepare('SELECT value FROM workflow_meta WHERE key >= ? AND key < ? ORDER BY key')
    .all(PREFIX, 'sweep.failure;') as { value: string }[];
  for (const row of rows) {
    let failure: SweepFailure;
    try {
      failure = JSON.parse(row.value) as SweepFailure;
    } catch {
      continue;
    }
    const query =
      failure.phase === 'closed'
        ? `${CLOSED_TICKET_RUNS_SQL} AND r.id = ? AND ? IS NOT NULL`
        : failure.phase === 'leases'
          ? "SELECT 1 FROM runs WHERE id = ? AND is_lead = 1 AND state IN ('open','needs_input') AND lease_expires_at <= ?"
          : failure.phase === 'children'
            ? "SELECT 1 FROM runs WHERE id = ? AND is_lead = 0 AND state IN ('open','needs_input') AND restart_deadline_at <= ?"
            : failure.phase === 'holds'
              ? 'SELECT 1 FROM runs WHERE id = ? AND producer_hold_until <= ?'
              : failure.phase === 'parks'
                ? `SELECT 1 FROM runs r JOIN items i ON i.id = r.item_id WHERE r.id = ?
                 AND r.state = 'parked' AND json_extract(r.coordinator_park,'$.until') <= ?
                 AND i.project_key NOT IN (SELECT project_key FROM decision_records WHERE pauses_project = 1 AND status = 'active')`
                : failure.phase === 'parts'
                  ? 'SELECT 1 FROM part_leases WHERE id = ? AND ended_at IS NULL AND expires_at <= ?'
                  : "SELECT 1 FROM chat_turns WHERE id = ? AND state = 'running' AND lease_until <= ?";
    if (!db.sqlite.prepare(query).get(failure.id, now))
      clearSweepFailure(db, failure.phase, failure.id);
  }
}
