/**
 * Retiring untouched Release placeholders (DKT-151 R7, decision gap G2;
 * BUILD_SPEC §5.47). Runs at every start, after the migrations and the sample
 * seed, and is idempotent: a retired placeholder is canceled and archived, so
 * it never matches again.
 *
 * Releases now live on the epic, so the generated "Release <epic title>"
 * placeholder an open epic got under decision 67 is retired when nobody ever
 * touched it, all of these holding:
 *
 * - it is a Release marked generated, not archived, in Inbox or Planning;
 * - its epic is open (not Done, canceled or archived) in a live project;
 * - it was never led (no run), and has no work steps, agent checks or packet;
 * - its only human review is the generated accept item, undecided;
 * - it isn't shaped or used: not marked Needs shaping (the old ambiguous
 *   migration's mark), its title and description never edited (no
 *   `item.updated` changing either: the generated text itself varied between
 *   versions, so the history, not a comparison, says it is untouched), and no
 *   acceptance criteria, outcome, links, labels, shared-change declaration,
 *   commits, artifacts, documents, questions or owner notes.
 *
 * It is canceled and archived as Docket, never deleted, with Activity naming
 * DKT-151; its epic then releases on itself. Every other Release ticket stays
 * and keeps gating its epic. Then existing accept-or-defer review items on the
 * open Releases left are marked `release_accept` for protection; no item is
 * added to a Release without one.
 */
import { RELEASE_ACCEPT_TEXT, RELEASE_RETIRED_REASON } from '@docket/shared';
import type { Db } from '../db/client.js';
import { ensureReleaseAccept } from './human-review.js';
import { onItemClosed } from './shared-changes.js';
import type { ItemRow } from './model.js';
import type { Config } from '../config.js';
import { SYSTEM_ACTOR, type Actor, type WriteContext, type WritePath } from './write.js';
import { manualStatusMove } from './workflow/transitions.js';

/** Docket itself, as the actor of the migration's writes. */
export const DOCKET_ACTOR: Actor = { ...SYSTEM_ACTOR, label: 'Docket' };

/** A placeholder to retire, and its epic. */
export interface Placeholder {
  id: string;
  epic: string;
}

const none = (table: string, column = 'item_id') =>
  `NOT EXISTS (SELECT 1 FROM ${table} x WHERE x.${column} = r.id)`;

/** The untouched generated Release placeholders of open epics (read-only), by key. */
export function untouchedPlaceholders(db: Db): Placeholder[] {
  return db.sqlite
    .prepare(
      `SELECT r.id, r.epic_id AS epic FROM items r
       JOIN items e ON e.id = r.epic_id
       JOIN projects p ON p.key = r.project_key
       WHERE r.type = 'Release' AND r.archived_at IS NULL AND r.status IN ('inbox', 'planning')
         AND json_extract(r.type_info, '$.generated') = 1
         AND e.type = 'Epic' AND e.archived_at IS NULL AND e.status NOT IN ('done', 'canceled')
         AND p.deleted_at IS NULL
         AND ${none('runs')} AND ${none('work_steps')} AND ${none('agent_checks')}
         AND ${none('packets')} AND ${none('acceptance_criteria')} AND ${none('item_labels')}
         AND ${none('item_shared_changes')} AND ${none('commits')} AND ${none('artifacts')}
         AND ${none('documents')} AND ${none('questions')} AND ${none('owner_notes')}
         AND ${none('links', 'from_id')} AND ${none('links', 'to_id')}
         AND trim(coalesce(r.outcome_md, '')) = '' AND r.shaping IS NULL
         AND NOT EXISTS (SELECT 1 FROM events ev WHERE ev.item_id = r.id AND ev.type = 'item.updated'
           AND (json_extract(ev.data, '$.changed.title') IS NOT NULL
             OR json_extract(ev.data, '$.changed.description_md') IS NOT NULL))
         AND NOT EXISTS (SELECT 1 FROM hr_items h WHERE h.item_id = r.id
           AND NOT (h.state = 'declared'
             AND (coalesce(h.kind, '') = 'release_accept' OR h.text = @accept)))
       ORDER BY r.project_key, CAST(substr(r.id, instr(r.id, '-') + 1) AS INTEGER)`,
    )
    .all({ accept: RELEASE_ACCEPT_TEXT }) as Placeholder[];
}

/** Cancel and archive each untouched placeholder as Docket, in this write. */
export function retireReleasePlaceholders(w: WriteContext, config: Config): Placeholder[] {
  const found = untouchedPlaceholders(w.db);
  for (const { id, epic } of found) {
    const row = w.require('items', id) as unknown as ItemRow;
    manualStatusMove(w, id, 'canceled', { archived_at: w.now, shaping: null });
    w.event({
      type: 'item.status_changed',
      summary: `Docket retired ${id}, the untouched generated Release of ${epic}: ${RELEASE_RETIRED_REASON}. Canceled and archived; ${epic} releases on itself.`,
      item_id: id,
      project_key: row.project_key,
      data: {
        status: { old: row.status, new: 'canceled' },
        reason: RELEASE_RETIRED_REASON,
        archived: true,
      },
      objects: [{ kind: 'item', id: epic }],
    });
    onItemClosed(w, config, id, 'canceled');
  }
  return found;
}

/**
 * Mark an existing accept-or-defer item on an open Release for protection.
 * Never add an item to a Release without one. Idempotent.
 */
export function ensureReleaseAcceptItems(w: WriteContext): { added: string[]; marked: string[] } {
  const out = { added: [] as string[], marked: [] as string[] };
  const releases = w.db.sqlite
    .prepare(
      `SELECT r.id FROM items r JOIN projects p ON p.key = r.project_key
       WHERE r.type = 'Release' AND r.archived_at IS NULL AND p.deleted_at IS NULL
         AND r.status NOT IN ('done', 'canceled')
         AND NOT EXISTS (SELECT 1 FROM hr_items h WHERE h.item_id = r.id AND h.kind = 'release_accept')
       ORDER BY r.project_key, CAST(substr(r.id, instr(r.id, '-') + 1) AS INTEGER)`,
    )
    .all() as { id: string }[];
  for (const { id } of releases) {
    const did = ensureReleaseAccept(w, id);
    if (did === 'marked') out.marked.push(id);
  }
  return out;
}

/** At start, after the migrations (and the sample seed): one write, logged when it did anything. */
export function retireReleasePlaceholdersAtStart(
  write: WritePath,
  config: Config,
  log: (line: string) => void,
): Placeholder[] {
  const { result } = write.run(
    { actor: DOCKET_ACTOR, operation: 'release_migration', args: {}, idempotencyKey: null },
    (w) => ({ retired: retireReleasePlaceholders(w, config), accept: ensureReleaseAcceptItems(w) }),
  );
  const { retired, accept } = result;
  if (retired.length > 0) {
    log(
      `Retired ${retired.length} untouched Release placeholder${retired.length === 1 ? '' : 's'} (${RELEASE_RETIRED_REASON}): ${retired.map((r) => r.id).join(', ')}.`,
    );
  }
  const a = accept.added.length + accept.marked.length;
  if (a > 0) {
    log(
      `Protected existing accept-or-defer items on ${a} open Release${a === 1 ? '' : 's'}: ${accept.marked.join(', ')}.`,
    );
  }
  return retired;
}
