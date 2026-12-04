import { FACT_NAMES, type FactName } from '@docket/shared';
import type { Db } from '../../db/client.js';
import { planningRequestOf } from '../epic-planning.js';
import { activeLead, requireItem } from '../model.js';
import { shapingMissing } from '../shaping.js';

export type FactSet = Record<FactName, boolean>;

/** Indexed, per-item inputs for the workflow definition. */
export function computeFacts(db: Db, itemId: string, _now: string): FactSet {
  const item = requireItem(db, itemId);
  const facts = Object.fromEntries(FACT_NAMES.map((name) => [name, false])) as FactSet;
  facts.item_canceled = item.status === 'canceled';
  const lead = activeLead(db, itemId);
  facts.lead_active = !!lead;
  facts.run_parked = lead?.state === 'parked';
  if (item.type !== 'Epic') {
    facts.ticket_inbox = item.status === 'inbox';
    facts.standalone_ready = !item.epic_id && item.status === 'ready';
    facts.ticket_shaped = shapingMissing(db, itemId).length === 0;
    if (item.epic_id) {
      const epic = db.sqlite.prepare('SELECT status FROM items WHERE id = ?').get(item.epic_id) as
        | { status: string }
        | undefined;
      facts.epic_ready = epic?.status === 'ready';
    }
  } else {
    facts.planning_requested = !!planningRequestOf(item);
    facts.lead_claimed = !!lead;
    facts.owner_question_open = !!db.sqlite
      .prepare('SELECT 1 FROM questions WHERE item_id = ? AND answered_at IS NULL AND withdrawn_at IS NULL LIMIT 1')
      .get(itemId);
  }
  return facts;
}

/** Human-readable provenance for a computed fact, when the source has one. */
export function factEvidence(_db: Db, _itemId: string, _fact: FactName): string | null {
  return null;
}
