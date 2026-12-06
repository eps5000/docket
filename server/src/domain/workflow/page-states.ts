import type { WorkflowState } from '@docket/shared';
import type { Config } from '../../config.js';
import type { Db } from '../../db/client.js';
import { requireItem } from '../model.js';
import { definitionFor } from './definition-for.js';
import { evaluate, evaluateFacts, workflowPageDb } from './engine.js';
import { pageTicketFacts, type TicketFactSnapshot } from './facts.js';
import {
  planningApprovalFacts,
  primePlanningApprovalPage,
  usesLegacyPlanningBridge,
} from './planning-approval.js';
import { stateSeqs } from './token.js';

/** Project the engine's state over one selected UI page with batched ticket facts. */
export function pageWorkflowStates(
  db: Db,
  ids: readonly string[],
  now: string,
  config: Config,
): Map<string, WorkflowState> {
  // Callers pass IDs from rows they just selected; no existence probe is
  // needed before the batched fact query.
  const existing = [...new Set(ids)];
  const states = new Map<string, WorkflowState>();
  if (!existing.length) return states;
  const pageDb = workflowPageDb(db);
  primePlanningApprovalPage(pageDb, existing);
  const snapshots = pageTicketFacts(db, existing);
  const seqs = stateSeqs(db, existing);
  const definitions = new Map<string, ReturnType<typeof definitionFor>>();
  const ownerCache = new Map<string, WorkflowState['next_owner']>();
  primeParentOwnerPage(pageDb, snapshots, ownerCache);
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

/** Resolve the dynamic owner of shaped tickets' parents in one page query. */
export function primeParentOwnerPage(
  pageDb: Db,
  snapshots: ReadonlyMap<string, TicketFactSnapshot>,
  ownerCache: Map<string, WorkflowState['next_owner']>,
): void {
  // Before an approval or legacy bridge, a Planning epic with no request
  // selects `idea` or `clarify` from its lead claim. Resolve these common
  // parent owners in one batch instead of repeating detailed epic reads for
  // every shaped ticket on the page. Other epics are evaluated once each.
  const parentIds = [
    ...new Set(
      [...snapshots.values()]
        .filter(
          (row) =>
            !!row.item.epic_id &&
            row.facts.ticket_shaped &&
            evaluateFacts(row.item.id, row.item.type, row.item.status, row.facts, {
              definition: definitionFor(pageDb, row.item.project_key),
              epic: true,
            }).substatus === 'shaped',
        )
        .map((row) => row.item.epic_id)
        .filter((id): id is string => !!id),
    ),
  ];
  // The caller primed these approval facts for the page. Epics with an
  // approval or legacy bridge require the full evaluator, so avoid the owner
  // shortcut query when every shaped parent is in that group.
  const simpleParents = parentIds.filter(
    (id) => !planningApprovalFacts(pageDb, id).has_rows && !usesLegacyPlanningBridge(pageDb, id),
  );
  if (simpleParents.length) {
    for (const row of pageDb.sqlite
      .prepare(
        `SELECT ep.id,
           EXISTS (SELECT 1 FROM runs r WHERE r.item_id = ep.id AND r.is_lead = 1) AS lead_claimed,
           EXISTS (SELECT 1 FROM questions q WHERE q.item_id = ep.id AND q.answered_at IS NULL
             AND q.withdrawn_at IS NULL) AS owner_question_open
         FROM items ep WHERE ep.id IN (SELECT value FROM json_each(?))
         AND ep.type = 'Epic' AND ep.status = 'planning' AND ep.type_info IS NULL
         AND NOT EXISTS (SELECT 1 FROM planning_approval_legacy_epics l WHERE l.epic_id = ep.id)
         AND NOT EXISTS (SELECT 1 FROM planning_approvals a WHERE a.epic_id = ep.id)`,
      )
      .all(JSON.stringify(simpleParents)) as {
      id: string;
      lead_claimed: number;
      owner_question_open: number;
    }[])
      ownerCache.set(
        row.id,
        row.lead_claimed ? (row.owner_question_open ? 'owner' : 'planner') : 'owner',
      );
  }
}
