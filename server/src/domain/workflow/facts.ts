import { FACT_NAMES, type FactName } from '@docket/shared';
import type { Config } from '../../config.js';
import type { Db } from '../../db/client.js';
import { planningRequestOf, planningStepsOf, planningSubstatusOf } from '../epic-planning.js';
import { midflightTicketOf, unclassifiedOf } from '../midflight.js';
import { BlockIndex, activeLead, requireItem, type ItemRow } from '../model.js';
import { decisionsOf, packetRows, roundOutcome } from '../packets.js';
import { postmortemHold } from '../postmortem.js';
import { releaseDetails, releaseTicketOf } from '../release.js';
import { remainingTicketResources } from '../resource-cleanup.js';
import { shapingMissing } from '../shaping.js';
import { cardGithubOf } from '../sync.js';

export type FactSet = Record<FactName, boolean>;
export interface FactOptions {
  config?: Config;
}

export interface TicketFactSnapshot {
  item: Pick<ItemRow, 'id' | 'type' | 'status' | 'epic_id' | 'project_key'>;
  facts: FactSet;
  owner_waits: 0;
  problems: number;
}

/** Common tickets in a visible page share one indexed fact read. Complex tickets
 * use computeFacts unchanged, so the definition remains the only rule path. */
export function pageTicketFacts(db: Db, ids: readonly string[]): Map<string, TicketFactSnapshot> {
  const out = new Map<string, TicketFactSnapshot>();
  if (ids.length === 0) return out;
  const rows = db.sqlite
    .prepare(
      `
    SELECT i.id, i.type, i.status, i.epic_id, i.project_key, i.outcome_md,
      i.shared_none_at, i.archived_at, i.split_from, p.status AS epic_status,
      s.last_join_at, s.last_join_epic_id,
      EXISTS (SELECT 1 FROM acceptance_criteria a WHERE a.item_id = i.id) AS has_acceptance,
      EXISTS (SELECT 1 FROM item_shared_changes c WHERE c.item_id = i.id) AS has_shared,
      EXISTS (SELECT 1 FROM runs r WHERE r.item_id = i.id AND r.is_lead = 1) AS has_run,
      EXISTS (SELECT 1 FROM questions q WHERE q.item_id = i.id AND q.answered_at IS NULL AND q.withdrawn_at IS NULL) AS has_question,
      EXISTS (SELECT 1 FROM links l WHERE l.to_id = i.id AND l.type = 'blocks') AS has_link,
      EXISTS (SELECT 1 FROM github_pr_links l WHERE l.item_id = i.id) AS has_github,
      EXISTS (SELECT 1 FROM packets p WHERE p.item_id = i.id) AS has_packet,
      EXISTS (SELECT 1 FROM hr_items h WHERE h.item_id = i.id) AS has_hr,
      EXISTS (SELECT 1 FROM workflow_shadow_mismatches m WHERE m.item_id = i.id) AS has_problem
    FROM items i
    LEFT JOIN items p ON p.id = i.epic_id
    LEFT JOIN workflow_event_summary s ON s.item_id = i.id
    WHERE i.id IN (SELECT value FROM json_each(?)) AND i.type NOT IN ('Epic', 'Release')
  `,
    )
    .all(JSON.stringify(ids)) as (TicketFactSnapshot['item'] & {
    outcome_md: string;
    shared_none_at: string | null;
    archived_at: string | null;
    split_from: string | null;
    epic_status: string | null;
    last_join_at: string | null;
    last_join_epic_id: string | null;
    has_acceptance: number;
    has_shared: number;
    has_run: number;
    has_question: number;
    has_link: number;
    has_github: number;
    has_packet: number;
    has_hr: number;
    has_problem: number;
  })[];
  const epics = [...new Set(rows.map((r) => r.epic_id).filter((id): id is string => !!id))];
  const starts = new Map<string, string>();
  if (epics.length > 0) {
    const startRows = db.sqlite
      .prepare(
        `
      SELECT ep.id, ep.status, ep.archived_at, coalesce(es.first_progress_at, ep.created_at) AS epic_at,
        (SELECT min(ts.first_progress_at) FROM items t
         JOIN workflow_event_summary ts ON ts.item_id = t.id WHERE t.epic_id = ep.id) AS ticket_at
      FROM items ep LEFT JOIN workflow_event_summary es ON es.item_id = ep.id
      WHERE ep.id IN (SELECT value FROM json_each(?))
    `,
      )
      .all(JSON.stringify(epics)) as {
      id: string;
      status: string;
      archived_at: string | null;
      epic_at: string;
      ticket_at: string | null;
    }[];
    for (const row of startRows)
      if (['progress', 'review'].includes(row.status) && row.archived_at === null && row.ticket_at)
        starts.set(row.id, row.ticket_at > row.epic_at ? row.ticket_at : row.epic_at);
  }
  for (const row of rows) {
    if (
      row.has_run ||
      row.has_question ||
      row.has_link ||
      row.has_github ||
      row.has_packet ||
      row.has_hr
    )
      continue;
    const facts = Object.fromEntries(FACT_NAMES.map((name) => [name, false])) as FactSet;
    facts.item_canceled = row.status === 'canceled';
    facts.ticket_inbox = row.status === 'inbox';
    facts.standalone_ready = !row.epic_id && row.status === 'ready';
    facts.ticket_shaped =
      !!row.outcome_md.trim() &&
      !!row.has_acceptance &&
      (row.type === 'Exploration' || !!row.shared_none_at || !!row.has_shared);
    facts.epic_ready = row.epic_status === 'ready';
    const since = row.epic_id ? starts.get(row.epic_id) : undefined;
    facts.added_mid_flight =
      !!since &&
      row.archived_at === null &&
      row.status !== 'canceled' &&
      row.split_from === null &&
      row.last_join_epic_id === row.epic_id &&
      !!row.last_join_at &&
      row.last_join_at > since;
    out.set(row.id, {
      item: {
        id: row.id,
        type: row.type,
        status: row.status,
        epic_id: row.epic_id,
        project_key: row.project_key,
      },
      facts,
      owner_waits: 0,
      problems: row.has_problem ? 1 : 0,
    });
  }
  return out;
}

/** These inputs have no authoritative storage yet; the named ticket fills each one. */
const DEFERRED_FACTS = {
  scope_passed: 'DKT-261 (T6)',
  scope_failed: 'DKT-261 (T6)',
  owner_scope_answered: 'DKT-261 (T6)',
  owner_scope_findings_open: 'DKT-261 / DKT-267 (T6 / T5c)',
  promote_running: 'DKT-262 (T7)',
  promote_failed: 'DKT-262 (T7)',
  smoke_passed: 'DKT-262 (T7)',
  owner_pin: 'DKT-260 (T5a)',
} as const satisfies Partial<Record<FactName, string>>;

/** DKT-262 (T7) replaces this interim default with the Workflow-notes switch. */
export function reviewEnvFor(_db: Db, _project: string): string {
  return 'merge';
}

/** Indexed, per-item inputs for the workflow definition. */
export function computeFacts(db: Db, itemId: string, now: string, opts: FactOptions = {}): FactSet {
  const item = requireItem(db, itemId);
  const facts = Object.fromEntries(FACT_NAMES.map((name) => [name, false])) as FactSet;
  facts.item_canceled = item.status === 'canceled';
  const lead = activeLead(db, itemId);
  facts.lead_active = !!lead;
  facts.run_parked = lead?.state === 'parked';
  facts.owner_question_open = !!db.sqlite
    .prepare(
      'SELECT 1 FROM questions WHERE item_id = ? AND answered_at IS NULL AND withdrawn_at IS NULL LIMIT 1',
    )
    .get(itemId);
  if (item.type !== 'Epic') {
    facts.blocker_open = new BlockIndex(db, itemId).state(itemId).blocked;
    facts.ticket_inbox = item.status === 'inbox';
    facts.standalone_ready = !item.epic_id && item.status === 'ready';
    facts.ticket_shaped = shapingMissing(db, itemId).length === 0;
    facts.added_mid_flight = !!midflightTicketOf(db, item);
    const pr = cardGithubOf(db, now, [itemId], []).tickets.get(itemId);
    facts.pr_open = pr?.state === 'open';
    facts.pr_merged = pr?.state === 'merged';
    facts.reached_review_env = reviewEnvFor(db, item.project_key) === 'merge' && facts.pr_merged;
    facts.checkpoint_named = !!db.sqlite
      .prepare('SELECT 1 FROM hr_items WHERE item_id = ? LIMIT 1')
      .get(itemId);
    const currentPacket = packetRows(db, itemId).at(-1);
    facts.checkpoint_decided =
      !!currentPacket &&
      roundOutcome(currentPacket.state, decisionsOf(db, currentPacket.id)) === 'approved';
    if (item.epic_id) {
      const epic = db.sqlite.prepare('SELECT status FROM items WHERE id = ?').get(item.epic_id) as
        { status: string } | undefined;
      facts.epic_ready = epic?.status === 'ready';
    }
  } else {
    facts.grandfathered = !!db.sqlite
      .prepare('SELECT 1 FROM workflow_grandfathered WHERE epic_id = ?')
      .get(itemId);
    facts.planning_requested = !!planningRequestOf(item);
    facts.lead_claimed = !!db.sqlite
      .prepare('SELECT 1 FROM runs WHERE item_id = ? AND is_lead = 1 LIMIT 1')
      .get(itemId);
    const planning = planningStepsOf(db, item);
    // Temporary DKT-188 compatibility bridge. T4 uses planning_approvals for
    // epics with approval rows; T11 removes this legacy derivation. Keeping it
    // in facts (not the evaluator) preserves the definition's single path.
    const legacyStage = planningSubstatusOf(db, { ...item, status: 'planning' }, planning)?.stage;
    const legacyComplete = planning.every((step) => step.state === 'done');
    facts.owner_outcomes_confirmed =
      item.status !== 'inbox' && (legacyStage !== undefined || legacyComplete);
    facts.planning_set_submitted =
      item.status !== 'inbox' &&
      (legacyStage === 'breakdown' ||
        legacyStage === 'verification' ||
        legacyStage === 'awaiting_owner_ready' ||
        legacyComplete);
    facts.planning_set_approved =
      item.status !== 'inbox' &&
      (legacyStage === 'breakdown' ||
        legacyStage === 'verification' ||
        (legacyComplete && item.status !== 'planning'));
    facts.approval_current = facts.planning_set_approved;
    facts.all_tickets_shaped = planning.some(
      (step) => step.key === 'ticket_breakdown' && step.state === 'done',
    );
    facts.verifier_pass_current = planning.some(
      (step) => step.key === 'verification' && step.state === 'done',
    );
    facts.any_build_ticket_claimed = !!db.sqlite
      .prepare(
        `SELECT 1 FROM items i JOIN runs r ON r.item_id = i.id
        WHERE i.epic_id = ? AND i.type NOT IN ('Epic', 'Release') AND r.is_lead = 1 LIMIT 1`,
      )
      .get(itemId);
    const packets = packetRows(db, itemId);
    facts.release_packet_sent = packets.some((packet) => packet.state !== 'withdrawn');
    const currentPacket = packets.at(-1);
    if (currentPacket) {
      const decisions = decisionsOf(db, currentPacket.id);
      facts.owner_accepted = roundOutcome(currentPacket.state, decisions) === 'approved';
      facts.owner_bug_findings_open = decisions.some((decision) => {
        if (decision.kind !== 'changes' || decision.into !== 'bug' || !decision.result_ref)
          return false;
        const finding = db.sqlite
          .prepare('SELECT status FROM items WHERE id = ?')
          .get(decision.result_ref) as { status: string } | undefined;
        return !!finding && finding.status !== 'done' && finding.status !== 'canceled';
      });
    }
    // Review Bugs are child items; their lineage survives a newer packet round.
    facts.owner_bug_findings_open ||= !!db.sqlite
      .prepare(
        `SELECT 1 FROM items WHERE epic_id = ? AND type = 'Bug'
         AND archived_at IS NULL AND status NOT IN ('done', 'canceled')
         AND json_extract(from_review, '$.item_id') = ? LIMIT 1`,
      )
      .get(itemId, itemId);
    const release = releaseDetails(db, [itemId]).get(itemId);
    facts.legacy_release_ticket = !!releaseTicketOf(db, itemId);
    facts.open_bugs_none = release?.open_bugs.length === 0;
    facts.all_build_tickets_done =
      !!release &&
      release.left.length === 0 &&
      !!db.sqlite
        .prepare(
          "SELECT 1 FROM items WHERE epic_id = ? AND archived_at IS NULL AND type NOT IN ('Epic', 'Release') LIMIT 1",
        )
        .get(itemId);
    facts.postmortem_recorded = postmortemHold(db, itemId) === null;
    facts.midflight_reasons_set = unclassifiedOf(db, itemId).length === 0;
    facts.resources_cleared =
      !!opts.config && remainingTicketResources(db, opts.config, itemId).length === 0;
  }
  return facts;
}

/** Human-readable provenance for a computed fact, when the source has one. */
export function factEvidence(
  db: Db,
  itemId: string,
  fact: FactName,
  opts: FactOptions = {},
): string | null {
  if (fact === 'resources_cleared' && !opts.config)
    return 'Resource gate not evaluated: config was not supplied.';
  if (
    [
      'owner_outcomes_confirmed',
      'planning_set_submitted',
      'planning_set_approved',
      'approval_current',
    ].includes(fact)
  ) {
    const item = requireItem(db, itemId);
    if (item.type === 'Epic') {
      const steps = planningStepsOf(db, item);
      const stage =
        planningSubstatusOf(db, { ...item, status: 'planning' }, steps)?.stage ??
        'outside Planning';
      return `Temporary DKT-188 legacy planning step: ${stage}; DKT-258 replaces this with planning approvals.`;
    }
  }
  if (fact in DEFERRED_FACTS)
    return `Fact not yet available; ${DEFERRED_FACTS[fact as keyof typeof DEFERRED_FACTS]} supplies it.`;
  return null;
}
