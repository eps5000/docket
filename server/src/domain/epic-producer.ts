/**
 * An epic's producer, and the rule that it doesn't lead tickets itself
 * (DKT-60 FR-112, FR-113, FR-114; BUILD_SPEC §5.48; MCP_SPEC §5.17;
 * guardrails.md G1).
 *
 * - **Recorded:** `update_item { id: <epic>, producer }` stores the name, the
 *   time and a fingerprint of the caller's MCP session in `items.producer`,
 *   `producer_at` and `producer_session`. An agent may set it while it is
 *   empty, when it proves continuity (a refresh), or, for a recorded
 *   coordinator on the epic's active run, once the producer has been silent
 *   past the grace (a takeover). The owner may always set or clear it.
 * - **Fallbacks** when nothing is recorded: the label of an open lead run on
 *   the epic, then the newest `producer` on runs of the epic's tickets
 *   (decision 42 data).
 * - **The claim check:** with solo mode off, an agent's `claim_lead` on a
 *   ticket that isn't an Epic or Release is refused with
 *   `producer_cannot_lead` when the claimant is the producer of any open epic
 *   in the project, matched by label (ignoring case, `-` and `_`) or by naming
 *   itself as its own `producer`. A claim from the recorded producer's session
 *   under another label is allowed and flagged (`producer_session`), since a
 *   producer's in-process subagents share its session and are legitimate
 *   implementers. The `producer` a worker passes names who it works for, so it
 *   never makes the worker a producer by itself.
 *
 * Session IDs are private: only a fingerprint is stored, and neither appears
 * in an event.
 */
import { createHash } from 'node:crypto';
import { OPEN_STATUSES, ToolError } from '@docket/shared';
import type { Db } from '../db/client.js';
import { canLeadReviewEpic } from './claim-takeover.js';
import { type ItemRow, OPEN_STORED_SQL, callerName, ms, requireItem, utcTime } from './model.js';
import { resolveSwitches } from './workflow-switches.js';
import type { WriteContext } from './write.js';

export interface SetEpicProducerInput {
  id: string;
  /** An agent label; null clears it (the owner's `PATCH /api/items/:id` only). */
  producer: string | null;
}

/** Where an epic's producer came from (guardrails.md G1, in this order). */
export type ProducerSource = 'recorded' | 'epic_lead' | 'ticket_run';

export interface EpicProducer {
  epic: string;
  name: string;
  source: ProducerSource;
  /** The recorded producer's session fingerprint; null for a fallback or the owner's record. */
  session: string | null;
}

/** DOCKET_PRODUCER_GRACE's default (BUILD_SPEC §2); the runs service sets the configured value. */
let producerGraceMs = 30 * 60_000;

/** The producer grace (decision 42) also decides when a silent recorded producer can be taken over. */
export function setProducerGraceMs(value: number): void {
  producerGraceMs = value;
}

/** A label compared without case, `-` or `_` (DKT-52: `dkt3-producer` is `dkt-3-producer`). */
export const normaliseLabel = (label: string): string =>
  label.trim().toLowerCase().replace(/[-_]/g, '');

/** SQL for the same normalisation of a column. */
const normSql = (col: string) => `replace(replace(lower(trim(${col})), '-', ''), '_', '')`;

/** A fingerprint of an MCP session ID: enough to compare, never the ID itself. */
export const sessionFingerprint = (sessionId: string): string =>
  createHash('sha256').update(`docket-producer-session:${sessionId}`).digest('hex').slice(0, 24);

const OPEN_SQL = `(${OPEN_STATUSES.map((s) => `'${s}'`).join(', ')})`;

interface ProducerColumns {
  id: string;
  project_key: string;
  type: string;
  status: string;
  producer: string | null;
  producer_at: string | null;
  producer_session: string | null;
}

/** The epic's producer: recorded, else an open lead run's label, else its tickets' newest `producer`. */
export function epicProducer(db: Db, epicId: string): EpicProducer | null {
  const row = db.sqlite
    .prepare('SELECT producer, producer_session FROM items WHERE id = ?')
    .get(epicId) as Pick<ProducerColumns, 'producer' | 'producer_session'> | undefined;
  if (!row) return null;
  if (row.producer) {
    return { epic: epicId, name: row.producer, source: 'recorded', session: row.producer_session };
  }
  const lead = db.sqlite
    .prepare(
      `SELECT label FROM runs WHERE item_id = ? AND is_lead = 1 AND state IN ${OPEN_STORED_SQL}
         AND label IS NOT NULL AND trim(label) != ''
       ORDER BY created_at DESC, id DESC LIMIT 1`,
    )
    .get(epicId) as { label: string } | undefined;
  if (lead) return { epic: epicId, name: lead.label, source: 'epic_lead', session: null };
  const ticket = db.sqlite
    .prepare(
      `SELECT r.producer FROM runs r JOIN items i ON i.id = r.item_id
       WHERE i.epic_id = ? AND r.producer IS NOT NULL AND trim(r.producer) != ''
       ORDER BY r.created_at DESC, r.id DESC LIMIT 1`,
    )
    .get(epicId) as { producer: string } | undefined;
  return ticket
    ? { epic: epicId, name: ticket.producer, source: 'ticket_run', session: null }
    : null;
}

/** The producers of every open, unarchived epic in the project, oldest epic first. */
export function openEpicProducers(db: Db, project: string): EpicProducer[] {
  const epics = db.sqlite
    .prepare(
      `SELECT id FROM items WHERE project_key = ? AND type = 'Epic' AND archived_at IS NULL
         AND status IN ${OPEN_SQL}
       ORDER BY created_at, id`,
    )
    .all(project) as { id: string }[];
  return epics.flatMap((e) => {
    const p = epicProducer(db, e.id);
    return p ? [p] : [];
  });
}

const agentEventCache = new WeakMap<
  Db,
  Map<string, { seq: number; byName: Map<string, string> }>
>();

/** An append-only event cursor keeps chat output from repeating the producer history scan. */
function lastAgentEvent(db: Db, project: string, name: string): string | null {
  // A rolled-back event can reuse its sequence number. Never advance the
  // shared cursor or its values while the current transaction is open.
  if (db.sqlite.inTransaction) {
    const row = db.sqlite
      .prepare(
        `SELECT max(at) AS at FROM events WHERE project_key = ? AND actor_kind = 'agent'
         AND label IS NOT NULL AND ${normSql('label')} = ?`,
      )
      .get(project, name) as { at: string | null };
    return row.at;
  }
  const seq =
    (
      db.sqlite
        .prepare('SELECT max(seq) AS seq FROM events WHERE project_key = ?')
        .get(project) as {
        seq: number | null;
      }
    ).seq ?? 0;
  let projects = agentEventCache.get(db);
  if (!projects) {
    projects = new Map();
    agentEventCache.set(db, projects);
  }
  let cached = projects.get(project);
  if (!cached || seq < cached.seq) {
    const rows = db.sqlite
      .prepare(
        `SELECT ${normSql('label')} AS normalized_name, max(at) AS at FROM events
         WHERE project_key = ? AND actor_kind = 'agent' AND label IS NOT NULL
         GROUP BY normalized_name`,
      )
      .all(project) as { normalized_name: string; at: string }[];
    cached = { seq, byName: new Map(rows.map((row) => [row.normalized_name, row.at])) };
    projects.set(project, cached);
  } else if (seq > cached.seq) {
    const rows = db.sqlite
      .prepare(
        "SELECT label, at FROM events WHERE project_key = ? AND seq > ? AND actor_kind = 'agent' AND label IS NOT NULL ORDER BY seq",
      )
      .all(project, cached.seq) as { label: string; at: string }[];
    for (const row of rows) {
      const normalized = normaliseLabel(row.label);
      const prior = cached.byName.get(normalized);
      if (!prior || row.at > prior) cached.byName.set(normalized, row.at);
    }
    cached.seq = seq;
  }
  return cached.byName.get(name) ?? null;
}

/**
 * The newest sign of life of a recorded producer: its record, a labelled
 * event in the project under its name, or a signal from a run of its session.
 */
function lastSeen(db: Db, epic: ProducerColumns, now: string, windowMs = producerGraceMs): string {
  const name = normaliseLabel(epic.producer!);
  let seen = epic.producer_at ?? '';
  const eventAt = lastAgentEvent(db, epic.project_key, name);
  if (eventAt && eventAt > seen) seen = eventAt;
  const since = new Date(ms(now) - windowMs).toISOString();
  const runs = db.sqlite
    .prepare(
      `SELECT r.label, r.session_id, r.last_signal_at FROM runs r JOIN items i ON i.id = r.item_id
       WHERE i.project_key = ? AND r.last_signal_at >= ?`,
    )
    .all(epic.project_key, since) as {
    label: string | null;
    session_id: string | null;
    last_signal_at: string;
  }[];
  for (const r of runs) {
    const mine =
      (r.label && normaliseLabel(r.label) === name) ||
      (!!epic.producer_session &&
        !!r.session_id &&
        sessionFingerprint(r.session_id) === epic.producer_session);
    if (mine && r.last_signal_at > seen) seen = r.last_signal_at;
  }
  return seen;
}

/**
 * DKT-136: an epic's producer and when it was last seen (its record, a
 * labelled event under its name, or a recent signal from its run or session),
 * for routing an overdue check-in. Null when the epic has no producer.
 */
export function producerPresence(
  db: Db,
  epicId: string,
  now: string,
  windowMs = producerGraceMs,
): { name: string; source: ProducerSource; last_seen: string | null } | null {
  const p = epicProducer(db, epicId);
  if (!p) return null;
  const row = db.sqlite
    .prepare('SELECT project_key, producer_at FROM items WHERE id = ?')
    .get(epicId) as { project_key: string; producer_at: string | null };
  const seen = lastSeen(
    db,
    {
      id: epicId,
      project_key: row.project_key,
      type: 'Epic',
      status: '',
      producer: p.name,
      producer_at: p.source === 'recorded' ? row.producer_at : null,
      producer_session: p.session,
    },
    now,
    windowMs,
  );
  return { name: p.name, source: p.source, last_seen: seen || null };
}

/** `update_item` `producer`, and the owner's set or clear (FR-112). Writes in the caller's transaction. */
function isRecordedCoordinator(w: WriteContext, epicId: string): boolean {
  if (!w.actor.session_id || !w.actor.client) return false;
  // A worker's claim pins its orchestrator to a live MCP session and client.
  // Keep that custody scoped to this epic and its tickets while the run is held.
  return !!w.db.sqlite
    .prepare(
      `SELECT 1 FROM runs r JOIN items i ON i.id = r.item_id
       WHERE (i.id = ? OR i.epic_id = ?) AND r.state IN ${OPEN_STORED_SQL}
         AND r.session_id <> ?
         AND json_extract(r.orchestrator, '$.session_id') = ?
         AND json_extract(r.orchestrator, '$.session_client') = ?
       LIMIT 1`,
    )
    .get(epicId, epicId, w.actor.session_id, w.actor.session_id, w.actor.client);
}

function producerConnectionError(id: string): ToolError {
  return new ToolError(
    'forbidden',
    `Use ${id}'s recorded producer connection. After reconnecting, use recover_run_session on your active lead run, or ask the owner to hand off the producer role.`,
  );
}

export function setEpicProducer(w: WriteContext, input: SetEpicProducerInput): void {
  const epic = requireItem(w.db, input.id) as ItemRow & ProducerColumns;
  if (epic.type !== 'Epic') {
    throw new ToolError(
      'validation',
      `${epic.id} is a ${epic.type}; only an Epic records a producer. Record yourself on its epic instead.`,
      { details: { fields: { producer: 'Epic only' } } },
    );
  }
  const owner = w.actor.kind === 'owner';
  const next = input.producer === null ? null : input.producer.trim();
  if (next === null || next === '') {
    if (!owner) {
      throw new ToolError(
        'forbidden',
        `Only the owner clears ${epic.id}'s producer. Ask the owner, or leave producer out.`,
      );
    }
    if (epic.producer === null) return;
    const inverse = w.update('items', epic.id, {
      producer: null,
      producer_at: null,
      producer_session: null,
    });
    w.event({
      type: 'item.producer_recorded',
      summary: `You cleared ${epic.id}'s producer (was ${epic.producer})`,
      item_id: epic.id,
      project_key: epic.project_key,
      data: { producer: { old: epic.producer, new: null }, how: 'cleared' },
      inverse: [inverse],
    });
    return;
  }

  let how: 'recorded' | 'refreshed' | 'taken_over' = 'recorded';
  if (epic.producer !== null) {
    if (owner)
      how = normaliseLabel(epic.producer) === normaliseLabel(next) ? 'refreshed' : 'recorded';
    else if (normaliseLabel(epic.producer) === normaliseLabel(next)) {
      // Refuse before writing. Even moving producer_at alone would
      // extend the grace period and hide the prior lead from the continuity check.
      if (epic.producer_session && !canLeadReviewEpic(w, epic, next))
        throw producerConnectionError(epic.id);
      how = 'refreshed';
    } else {
      const seen = lastSeen(w.db, epic, w.now);
      const silentFor = seen ? ms(w.now) - ms(seen) : Infinity;
      if (silentFor < producerGraceMs) {
        const minutes = Math.round(producerGraceMs / 60_000);
        throw new ToolError(
          'conflict',
          `${epic.id}'s producer is ${epic.producer}, last seen ${utcTime(seen, w.now)}. Work under it, or take over only after it has been silent for ${minutes} min; the owner can change it.`,
          {
            current: {
              epic: epic.id,
              producer: epic.producer,
              producer_at: epic.producer_at,
              last_seen_at: seen,
              takeover_after: new Date(ms(seen) + producerGraceMs).toISOString(),
            },
          },
        );
      }
      if (!isRecordedCoordinator(w, epic.id)) {
        throw new ToolError(
          'forbidden',
          `Only ${epic.id}'s recorded coordinator or the owner can replace its producer. After reconnecting, the coordinator can use recover_run_session with its previous session and dispatch ID on a held run, then retry. Otherwise ask the owner.`,
        );
      }
      how = 'taken_over';
    }
  }
  const session = !owner && w.actor.session_id ? sessionFingerprint(w.actor.session_id) : null;
  const inverse = w.update('items', epic.id, {
    producer: next,
    producer_at: w.now,
    producer_session: session,
  });
  const who = callerName(w.db, w.actor);
  const subject = owner ? 'You' : who;
  const summary =
    how === 'refreshed'
      ? `${subject} refreshed ${next} as ${epic.id}'s producer`
      : how === 'taken_over'
        ? `${subject} took over ${epic.id} as its producer, ${next} (from ${epic.producer}, silent past the producer grace)`
        : `${subject} recorded ${next} as ${epic.id}'s producer${epic.producer ? ` (was ${epic.producer})` : ''}`;
  w.event({
    type: 'item.producer_recorded',
    summary,
    item_id: epic.id,
    project_key: epic.project_key,
    data: { producer: { old: epic.producer, new: next }, how },
    ...(owner ? { inverse: [inverse] } : {}),
  });
}

/** What a claim carries when it comes from a recorded producer's session under another label. */
export interface ProducerSessionFlag {
  epic: string;
  producer: string;
}

/**
 * A `producer_cannot_lead` refusal (FR-113). Like the other claim refusals it
 * rolls the claim back, so the adapter writes `recordRejection`: the
 * `claim.rejected` event, in a write of its own.
 */
export class ProducerCannotLead extends ToolError {
  readonly recordRejection: (w: WriteContext) => void;
  constructor(
    item: { id: string; project_key: string },
    found: { epic: string; producer: string; matched_by: 'label' | 'self_named' },
  ) {
    super(
      'producer_cannot_lead',
      `You are ${found.epic}'s producer, so you don't lead ${item.id} yourself. Start a separate implementer without the producer field. Docket reads the epic's record. If nothing can start agents in this project, ask the owner to turn on solo mode in the Workflow notes.`,
      { details: { ...found, ways_forward: ['dispatch', 'ask_owner_solo_mode'] } },
    );
    this.name = 'ProducerCannotLead';
    this.recordRejection = (w) => {
      w.event({
        type: 'claim.rejected',
        summary: `Lead claim by ${callerName(w.db, w.actor)} rejected (${found.producer} produces ${found.epic}, so it doesn't lead ${item.id})`,
        item_id: item.id,
        project_key: item.project_key,
        data: { producer_cannot_lead: found },
      });
    };
  }
}

/**
 * Bind a named producer in the epic claim transaction. For ticket claims
 * (FR-113, FR-114), reject producers or flag a shared session. The owner,
 * Releases and solo mode are exempt from the ticket check.
 */
export function checkProducerClaim(
  w: WriteContext,
  item: ItemRow,
  input: { agent_label?: string | undefined; producer?: string | undefined },
): ProducerSessionFlag | null {
  if (w.actor.kind !== 'agent') return null;
  if (item.type === 'Epic') {
    const session = w.actor.session_id;
    const label = input.agent_label ?? w.actor.label;
    if (!session || !label) return null;
    const producer = epicProducer(w.db, item.id);
    if (producer?.source !== 'recorded' || normaliseLabel(label) !== normaliseLabel(producer.name))
      return null;
    const fingerprint = sessionFingerprint(session);
    if (producer.session === fingerprint) return null;
    if (producer.session && !canLeadReviewEpic(w, item, label)) {
      throw producerConnectionError(item.id);
    }
    // The claim transaction records claim.granted. Binding its session does
    // not change the appointment or move the cutoff for prior lead evidence.
    w.update('items', item.id, { producer_session: fingerprint });
    return null;
  }
  if (item.type === 'Release') return null;
  if (resolveSwitches(w.db, item.project_key).solo_mode.value === 'on') return null;
  const producers = openEpicProducers(w.db, item.project_key);
  const raw = input.agent_label ?? w.actor.label ?? null;
  const label = raw && raw.trim() !== '' ? normaliseLabel(raw) : null;
  if (label) {
    // The ticket's own epic first, so the message names the epic the claimant knows.
    const ordered = [
      ...producers.filter((p) => p.epic === item.epic_id),
      ...producers.filter((p) => p.epic !== item.epic_id),
    ];
    const byLabel = ordered.find((p) => normaliseLabel(p.name) === label);
    if (byLabel) {
      throw new ProducerCannotLead(item, {
        epic: byLabel.epic,
        producer: byLabel.name,
        matched_by: 'label',
      });
    }
    // A producer naming itself as its own worker. The epic is the ticket's own when open.
    if (input.producer && normaliseLabel(input.producer) === label) {
      const epic = item.epic_id
        ? (w.db.sqlite
            .prepare(
              `SELECT id FROM items WHERE id = ? AND type = 'Epic' AND archived_at IS NULL
                 AND status IN ${OPEN_SQL}`,
            )
            .get(item.epic_id) as { id: string } | undefined)
        : undefined;
      if (epic) {
        throw new ProducerCannotLead(item, {
          epic: epic.id,
          producer: input.producer,
          matched_by: 'self_named',
        });
      }
    }
  }
  const session = w.actor.session_id ? sessionFingerprint(w.actor.session_id) : null;
  if (!session) return null;
  const same = producers.find((p) => p.source === 'recorded' && p.session === session);
  return same ? { epic: same.epic, producer: same.name } : null;
}
