import type { WorkflowState } from '@docket/shared';
import type { Config } from '../../config.js';
import type { Db } from '../../db/client.js';
import { requireItem } from '../model.js';
import { definitionFor } from './definition-for.js';
import { evaluate, workflowPageDb } from './engine.js';
import { pageTicketFacts } from './facts.js';
import { primePlanningApprovalPage } from './planning-approval.js';
import { stateSeqs } from './token.js';

/** Project the engine's state over one selected UI page with batched ticket facts. */
export function pageWorkflowStates(
  db: Db,
  ids: readonly string[],
  now: string,
  config: Config,
): Map<string, WorkflowState> {
  const unique = [...new Set(ids)];
  const states = new Map<string, WorkflowState>();
  if (!unique.length) return states;
  const existing = (
    db.sqlite
      .prepare('SELECT id FROM items WHERE id IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify(unique)) as { id: string }[]
  ).map((row) => row.id);
  if (!existing.length) return states;
  const pageDb = workflowPageDb(db);
  primePlanningApprovalPage(pageDb, existing);
  const snapshots = pageTicketFacts(db, existing);
  const seqs = stateSeqs(db, existing);
  const definitions = new Map<string, ReturnType<typeof definitionFor>>();
  const ownerCache = new Map<string, WorkflowState['next_owner']>();
  for (const id of existing) {
    const item = snapshots.get(id)?.item ?? requireItem(pageDb, id);
    let definition = definitions.get(item.project_key);
    if (!definition) {
      definition = definitionFor(pageDb, item.project_key);
      definitions.set(item.project_key, definition);
    }
    states.set(
      id,
      evaluate(pageDb, id, now, {
        config,
        snapshot: snapshots.get(id),
        token_seq: seqs.get(id),
        owner_cache: ownerCache,
        definition,
      }),
    );
  }
  return states;
}
