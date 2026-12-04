import { FACT_NAMES, type FactName } from '@docket/shared';
import type { Db } from '../../db/client.js';
import { planningRequestOf, planningStepsOf } from '../epic-planning.js';
import { midflightTicketOf, unclassifiedOf } from '../midflight.js';
import { activeLead, requireItem } from '../model.js';
import { decisionsOf, packetRows, roundOutcome } from '../packets.js';
import { postmortemHold } from '../postmortem.js';
import { releaseDetails, releaseTicketOf } from '../release.js';
import { shapingMissing } from '../shaping.js';
import { cardGithubOf } from '../sync.js';

export type FactSet = Record<FactName, boolean>;

/** Indexed, per-item inputs for the workflow definition. */
export function computeFacts(db: Db, itemId: string, now: string): FactSet {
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
    facts.added_mid_flight = !!midflightTicketOf(db, item);
    const pr = cardGithubOf(db, now, [itemId], []).tickets.get(itemId);
    facts.pr_open = pr?.state === 'open';
    facts.pr_merged = pr?.state === 'merged';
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
    facts.planning_requested = !!planningRequestOf(item);
    facts.lead_claimed = !!lead;
    facts.owner_question_open = !!db.sqlite
      .prepare(
        'SELECT 1 FROM questions WHERE item_id = ? AND answered_at IS NULL AND withdrawn_at IS NULL LIMIT 1',
      )
      .get(itemId);
    const planning = planningStepsOf(db, item);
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
  }
  return facts;
}

/** Human-readable provenance for a computed fact, when the source has one. */
export function factEvidence(_db: Db, _itemId: string, _fact: FactName): string | null {
  return null;
}
