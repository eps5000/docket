import type { WorkflowState } from '@docket/shared';
import type { Config } from '../../config.js';
import type { Db } from '../../db/client.js';
import { requireItem } from '../model.js';
import { QuestionFactsCache, holdingOf } from '../questions/state.js';
import { definitionFor } from './definition-for.js';
import { evaluate, evaluateFacts, workflowPageDb } from './engine.js';
import { pageTicketFacts, type TicketFactSnapshot } from './facts.js';
import {
  planningApprovalFacts,
  primePlanningApprovalPage,
  usesLegacyPlanningBridge,
} from './planning-approval.js';
import { stateSeqs } from './token.js';

/**
 * Project the engine's state over one selected UI page with batched ticket facts.
 * The page is one read: each question's facts are worked out once for it
 * (DKT-756), or once for the caller's read when it passes `questionFacts`.
 */
export function pageWorkflowStates(
  db: Db,
  ids: readonly string[],
  now: string,
  config: Config,
  questionFacts = new QuestionFactsCache(),
): Map<string, WorkflowState> {
  // Callers pass IDs from rows they just selected; no existence probe is
  // needed before the batched fact query.
  const existing = [...new Set(ids)];
  const states = new Map<string, WorkflowState>();
  if (!existing.length) return states;
  const pageDb = workflowPageDb(db);
  primePlanningApprovalPage(pageDb, existing);
  const snapshots = pageTicketFacts(db, existing, true, undefined, now, questionFacts);
  const seqs = stateSeqs(db, existing);
  const definitions = new Map<string, ReturnType<typeof definitionFor>>();
  const ownerCache = new Map<string, WorkflowState['next_owner']>();
  primeParentOwnerPage(pageDb, snapshots, ownerCache, now, questionFacts);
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
        question_facts: questionFacts,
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
  now = new Date().toISOString(),
  questionFacts?: QuestionFactsCache,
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
    (id) =>
      !ownerCache.has(id) &&
      !planningApprovalFacts(pageDb, id).has_rows &&
      !usesLegacyPlanningBridge(pageDb, id),
  );
  if (simpleParents.length) {
    // DKT-654: only a question that holds the epic, by the questions' own rule.
    const held = holdingOf({ db: pageDb, now, questionFacts }, simpleParents);
    for (const row of pageDb.sqlite
      .prepare(
        `SELECT ep.id,
           EXISTS (SELECT 1 FROM runs r WHERE r.item_id = ep.id AND r.is_lead = 1) AS lead_claimed
         FROM json_each(?) wanted JOIN items ep ON ep.id = wanted.value
         WHERE ep.type = 'Epic' AND ep.status = 'planning' AND ep.type_info IS NULL`,
      )
      .all(JSON.stringify(simpleParents)) as {
      id: string;
      lead_claimed: number;
    }[])
      ownerCache.set(
        row.id,
        row.lead_claimed ? (held.get(row.id)?.length ? 'owner' : 'planner') : 'owner',
      );
  }
}
