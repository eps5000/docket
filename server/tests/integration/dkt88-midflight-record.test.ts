/**
 * DKT-88 (DKT-60 FR-306, FR-401, FR-402, FR-405; guardrails.md G3 test 8,
 * feedback-loop.md v3 tests 1-4), with synthetic text only: a ticket added to
 * a started epic and readied by its creator is shown to the owner until
 * acknowledged (undoable, never blocking a claim); every mid-flight ticket
 * carries a reason checked against its evidence, with defaults and counted
 * owner corrections; the Release refuses Review or Done while one has none;
 * get_context lists the reasons.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renderResult, type Status } from '@docket/shared';
import { releaseGates, releaseGatesError } from '../../src/domain/release.js';
import { undoMutation } from '../../src/domain/undo.js';
import type { Actor } from '../../src/domain/write.js';
import {
  addProject,
  allowAgentReady,
  declareNone,
  forceStatus,
  readinessPass,
  readyRelease,
  startDomain,
  type Domain,
} from '../us1-helpers.js';

const OWNER: Actor = { kind: 'owner', client: null, label: null, session_id: null, run_id: null };

let d: Domain;
let producer: Actor;
let planner: Actor;
let worker: Actor;

beforeEach(() => {
  d = startDomain({
    env: { DOCKET_ENGINE_WRITES: '' },
    seed: false,
    now: new Date('2026-11-24T08:00:00.000Z'),
  });
  addProject(d, 'TST');
  // DKT-60 FR-304 (G3 test 8): agents ready work here after a verifier's readiness check.
  allowAgentReady(d, 'TST');
  producer = d.agent('claude', { label: 'tst-producer' });
  planner = d.agent('claude', { label: 'tst-planner' });
  worker = d.agent('codex', { label: 'worker' });
});
afterEach(() => d.cleanup());

type Kind = 'Epic' | 'Story' | 'Task' | 'Bug';
const create = (
  type: Kind,
  opts: { epic?: string; status?: Status; by?: Actor; text?: string; labels?: string[] } = {},
) => {
  const { id } = d.write(opts.by ?? producer, (w, s) =>
    s.items.create(w, {
      project: 'TST',
      type,
      title: `Synthetic ${type.toLowerCase()}`,
      priority: 2,
      status: 'inbox',
      ...(opts.text ? { description_md: opts.text } : {}),
      ...(opts.labels ? { labels: opts.labels } : {}),
      ...(opts.epic ? { epic: opts.epic } : {}),
    }),
  );
  declareNone(d, id);
  if (opts.status && opts.status !== 'inbox') forceStatus(d, id, opts.status);
  if (type === 'Epic') readyRelease(d, id);
  return id;
};
const version = (id: string) =>
  d.row<{ version: number }>('SELECT version FROM items WHERE id = ?', id).version;
const claim = (id: string, actor = worker, label = 'worker') => {
  const runId = d.write(actor, (w, s) => s.runs.claim(w, { id, agent_label: label })).run_id;
  // These mid-flight scenarios explicitly start the epic after its producer claims it.
  if (d.row<{ type: string }>('SELECT type FROM items WHERE id = ?', id).type === 'Epic')
    d.write(actor, (w, s) => s.items.setStatus(w, { id, status: 'progress' }));
  return runId;
};
const ready = (id: string, by = producer) => {
  d.write(by, (w, s) => s.items.setStatus(w, { id, status: 'planning' }));
  readinessPass(d, id, 'tst-verifier');
  d.write(by, (w, s) => s.items.setStatus(w, { id, status: 'ready' }));
};
const midflight = (epic: string) =>
  d.services.views.itemDetail(d.read(), { id: epic }).epic_midflight!;
const entry = (epic: string, id: string) => midflight(epic).added.find((t) => t.id === id)!;
const needsYou = () => d.services.views.needsYou(d.read(), { scope: 'TST' });
const lastMutation = () =>
  d.row<{ mutation_id: string }>('SELECT mutation_id FROM events ORDER BY seq DESC LIMIT 1')
    .mutation_id;
const setReason = (id: string, reason: string, note?: string, by = producer) =>
  d.write(by, (w, s) =>
    s.items.update(w, {
      id,
      expected_version: version(id),
      midflight_reason: reason as never,
      ...(note !== undefined ? { midflight_note: note } : {}),
    }),
  );
const ownerReason = (id: string, reason: string, note: string) =>
  d.write(OWNER, (w, s) =>
    s.items.ownerPatch(w, {
      id,
      expected_version: version(id),
      midflight_reason: reason as never,
      midflight_note: note,
    }),
  );
const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e as { code: string; message: string; details?: Record<string, unknown> };
  }
  throw new Error('expected a refusal');
};

/** An epic with one started ticket; then a minute passes. */
function startedEpic() {
  const epic = create('Epic', { status: 'ready' });
  const first = create('Task', { epic, status: 'ready' });
  claim(epic, producer, 'tst-producer');
  d.clock.advance(60_000);
  claim(first);
  d.write(worker, (w, s) => s.items.setStatus(w, { id: first, status: 'progress' }));
  d.clock.advance(60_000);
  return { epic, first };
}

describe('self-readied mid-flight tickets (FR-306, G3 test 8)', () => {
  it('shows producer triage and the epic marker until acknowledgement; Undo restores it', () => {
    const { epic } = startedEpic();
    const t = create('Task', { epic });
    ready(t);

    expect(entry(epic, t).self_readied).toEqual({
      label: 'tst-producer',
      readied_at: expect.any(String),
    });
    const rows = needsYou().self_readied!;
    expect(rows.map((r) => [r.item_id, r.epic, r.label])).toEqual([[t, epic, 'tst-producer']]);
    const boot = d.services.views.bootstrap(d.read());
    expect(boot.counts.for_you).toBeGreaterThanOrEqual(1);

    const digest = d.services.digest.get(d.read(producer), { project: 'TST' });
    expect(digest.owner.rows.some((r) => r.kind === 'self_readied')).toBe(false);
    expect(needsYou().handled_by_others).toContainEqual(
      expect.objectContaining({ kind: 'self_readied', item_id: t, resolver: 'producer' }),
    );

    // It never blocks a claim.
    claim(t);

    d.write(OWNER, (w, s) => s.archive.acknowledgeSelfReady(w, { id: t }));
    expect(needsYou().self_readied).toBeUndefined();
    expect(entry(epic, t).self_readied).toBeUndefined();
    expect(
      d.row<{ n: number }>(
        "SELECT count(*) AS n FROM events WHERE item_id = ? AND type = 'item.self_ready_acknowledged'",
        t,
      ).n,
    ).toBe(1);

    undoMutation(d.server.runtime.write, lastMutation());
    expect(needsYou().self_readied!.map((r) => r.item_id)).toEqual([t]);
  });

  it('only the owner acknowledges; a ticket readied by someone else, or back in Planning, is not flagged', () => {
    const { epic } = startedEpic();
    const t = create('Task', { epic });
    ready(t);
    expect(
      refusal(() => d.write(producer, (w, s) => s.archive.acknowledgeSelfReady(w, { id: t }))).code,
    ).toBe('forbidden');

    const other = create('Task', { epic, by: planner });
    ready(other, producer);
    expect(entry(epic, other).self_readied).toBeUndefined();

    const owners = create('Task', { epic, by: OWNER });
    ready(owners, producer);
    expect(entry(epic, owners).self_readied).toBeUndefined();

    // Back to Planning takes the card away; readying it again brings it back.
    d.write(OWNER, (w, s) =>
      s.items.ownerPatch(w, { id: t, expected_version: version(t), status: 'planning' }),
    );
    expect(entry(epic, t).self_readied).toBeUndefined();
    expect(
      refusal(() => d.write(OWNER, (w, s) => s.archive.acknowledgeSelfReady(w, { id: t }))).code,
    ).toBe('conflict');
    readinessPass(d, t, 'tst-verifier');
    d.write(producer, (w, s) => s.items.setStatus(w, { id: t, status: 'ready' }));
    expect(entry(epic, t).self_readied?.label).toBe('tst-producer');
  });

  it('a ticket created before the epic started is never flagged', () => {
    const epic = create('Epic', { status: 'ready' });
    const early = create('Task', { epic });
    ready(early);
    const first = create('Task', { epic, status: 'ready' });
    claim(epic, producer, 'tst-producer');
    d.clock.advance(60_000);
    claim(first);
    expect(needsYou().self_readied).toBeUndefined();
  });
});

describe('mid-flight reasons (FR-401, feedback-loop tests 2-4)', () => {
  it('moves a ticket from another epic into a running epic with its reason in one update_item call (DKT-356, GF-538)', () => {
    const source = create('Epic', { status: 'ready' });
    const ticket = create('Task', { epic: source });
    const { epic: target } = startedEpic();

    d.write(producer, (w, s) =>
      s.items.update(w, {
        id: ticket,
        expected_version: version(ticket),
        epic: target,
        midflight_reason: 'defect',
        midflight_note: 'The existing acceptance missed this defect.',
      }),
    );

    expect(
      d.row<{ epic_id: string; midflight_reason: string; midflight_note: string }>(
        'SELECT epic_id, midflight_reason, midflight_note FROM items WHERE id = ?',
        ticket,
      ),
    ).toEqual({
      epic_id: target,
      midflight_reason: 'defect',
      midflight_note: 'The existing acceptance missed this defect.',
    });
    expect(entry(target, ticket)).toMatchObject({ reason: 'defect' });
    expect(
      d.row<{ n: number }>(
        "SELECT count(*) AS n FROM events WHERE item_id = ? AND type = 'item.midflight_reason_set'",
        ticket,
      ).n,
    ).toBe(1);
  });

  it('refuses a reason when the target epic is not mid-flight, without moving the ticket (DKT-356)', () => {
    const source = create('Epic', { status: 'ready' });
    const target = create('Epic', { status: 'ready' });
    const ticket = create('Task', { epic: source });
    const beforeVersion = version(ticket);

    const error = refusal(() =>
      d.write(producer, (w, s) =>
        s.items.update(w, {
          id: ticket,
          expected_version: beforeVersion,
          epic: target,
          midflight_reason: 'defect',
          midflight_note: 'The existing acceptance missed this defect.',
        }),
      ),
    );
    expect(error.code).toBe('validation');
    expect(error.message).toContain(`epic ${target}`);
    expect(
      d.row<{ epic_id: string; midflight_reason: string | null; version: number }>(
        'SELECT epic_id, midflight_reason, version FROM items WHERE id = ?',
        ticket,
      ),
    ).toEqual({ epic_id: source, midflight_reason: null, version: beforeVersion });
  });

  it('refuses a reason with epic: null but permits a move to a running epic without a reason (DKT-356)', () => {
    const source = create('Epic', { status: 'ready' });
    const ticket = create('Task', { epic: source });
    const { epic: target } = startedEpic();
    const beforeVersion = version(ticket);

    const error = refusal(() =>
      d.write(producer, (w, s) =>
        s.items.update(w, {
          id: ticket,
          expected_version: beforeVersion,
          epic: null,
          midflight_reason: 'defect',
          midflight_note: 'The existing acceptance missed this defect.',
        }),
      ),
    );
    expect(error.code).toBe('validation');
    expect(error.message).toContain('an epic');
    expect(
      d.row<{ epic_id: string; midflight_reason: string | null; version: number }>(
        'SELECT epic_id, midflight_reason, version FROM items WHERE id = ?',
        ticket,
      ),
    ).toEqual({ epic_id: source, midflight_reason: null, version: beforeVersion });

    d.write(producer, (w, s) =>
      s.items.update(w, { id: ticket, expected_version: beforeVersion, epic: target }),
    );
    expect(
      d.row<{ epic_id: string; midflight_reason: string | null }>(
        'SELECT epic_id, midflight_reason FROM items WHERE id = ?',
        ticket,
      ),
    ).toEqual({ epic_id: target, midflight_reason: null });
    expect(entry(target, ticket).reason).toBeUndefined();
  });

  it.each([
    ['missing note', 'defect', undefined, 'midflight_note is required'],
    ['uncited known gap', 'known_gap', 'We probably knew about this.', 'known_gap must cite'],
    [
      'unapproved new scope',
      'new_scope',
      'The work seemed needed.',
      "new_scope needs the owner's decision",
    ],
  ])('keeps the epic move atomic when %s is refused (DKT-356)', (_case, reason, note, message) => {
    const source = create('Epic', { status: 'ready' });
    const ticket = create('Task', { epic: source });
    const { epic: target } = startedEpic();
    const beforeVersion = version(ticket);

    const error = refusal(() =>
      d.write(producer, (w, s) =>
        s.items.update(w, {
          id: ticket,
          expected_version: beforeVersion,
          epic: target,
          midflight_reason: reason as never,
          ...(note === undefined ? {} : { midflight_note: note }),
        }),
      ),
    );
    expect(error.code).toBe('validation');
    expect(error.message).toContain(message);
    expect(
      d.row<{ epic_id: string; midflight_reason: string | null; version: number }>(
        'SELECT epic_id, midflight_reason, version FROM items WHERE id = ?',
        ticket,
      ),
    ).toEqual({ epic_id: source, midflight_reason: null, version: beforeVersion });
  });

  it('update_item sets the reason and note with an event; get_context shows it', () => {
    const { epic } = startedEpic();
    const t = create('Task', { epic });
    expect(entry(epic, t).reason).toBeUndefined();
    setReason(t, 'planning_miss', 'The plan missed the units seam.');
    expect(entry(epic, t)).toMatchObject({
      reason: 'planning_miss',
      note: 'The plan missed the units seam.',
    });
    const ev = d.row<{ summary: string; data: string }>(
      "SELECT summary, data FROM events WHERE item_id = ? AND type = 'item.midflight_reason_set'",
      t,
    );
    expect(ev.summary).toContain('planning miss');
    expect(JSON.parse(ev.data)).toMatchObject({ reason: { old: null, new: 'planning_miss' } });

    const ctx = (id: string) =>
      renderResult(
        'get_context',
        { context: d.services.context.getContext(d.read(producer), { id, budget: 'medium' }) },
        { now: d.clock.now() },
      );
    const epicText = ctx(epic);
    expect(epicText).toContain('mid-flight: 1 ticket added since it started:');
    expect(epicText).toContain(`- ${t} untriaged`);
    expect(epicText).toContain('planning_miss: The plan missed the units seam.');
    const own = ctx(t);
    expect(own).toContain('mid-flight: added after its epic started · planning_miss');
  });

  it('refuses a missing note, an uncited known_gap, an agent new_scope without the owner, and a ticket not added mid-flight', () => {
    const { epic, first } = startedEpic();
    const t = create('Task', { epic });
    expect(refusal(() => setReason(t, 'external')).code).toBe('validation');
    const kg = refusal(() => setReason(t, 'known_gap', 'We probably knew about this.'));
    expect(kg.code).toBe('validation');
    expect(kg.message).toContain('known_gap must cite the earlier record');
    const ns = refusal(() => setReason(t, 'new_scope', 'The work seemed needed.'));
    expect(ns.code).toBe('validation');
    expect(ns.message).toContain("new_scope needs the owner's decision");
    expect(refusal(() => setReason(first, 'defect', 'Not new.')).code).toBe('validation');

    // Citing an earlier ticket, or the owner on record, passes.
    setReason(t, 'known_gap', `${first} named this as a later ticket.`);
    expect(entry(epic, t).reason).toBe('known_gap');
    const owned = create('Story', { epic, by: OWNER });
    setReason(owned, 'new_scope', 'The owner added this outcome.');
    expect(entry(epic, owned).reason).toBe('new_scope');
  });

  it('defaults: a coverage-gap Bug is planning_miss, a ticket citing an approved known gap is known_gap; either can change', () => {
    const { epic, first } = startedEpic();
    d.sql.prepare('UPDATE items SET known_gaps = ? WHERE id = ?').run(
      JSON.stringify({
        gaps: [{ gap: 'Synthetic export to CSV follows later' }],
        approved: { decision_id: 'dec_x', at: d.clock.now().toISOString() },
      }),
      first,
    );
    const bug = create('Bug', { epic, labels: ['coverage-gap'] });
    const later = create('Task', {
      epic,
      text: 'Builds what was deferred: synthetic export to CSV follows later.',
    });
    expect(entry(epic, bug)).toMatchObject({ reason: 'planning_miss', reason_default: true });
    expect(entry(epic, later)).toMatchObject({ reason: 'known_gap', reason_default: true });
    expect(entry(epic, later).note).toContain(first);
    expect(midflight(epic).unclassified).toBeUndefined();

    setReason(bug, 'defect', `The criteria in ${first} were right; the build missed them.`);
    expect(entry(epic, bug)).toMatchObject({ reason: 'defect' });
    expect(entry(epic, bug).reason_default).toBeUndefined();
  });

  it('an owner correction is recorded as a counted event', () => {
    const { epic } = startedEpic();
    const t = create('Task', { epic });
    setReason(t, 'external', 'A dependency release on 11-23 broke the parser.');
    ownerReason(t, 'planning_miss', 'The breakage was known before planning.');
    expect(entry(epic, t).reason).toBe('planning_miss');
    const ev = d.row<{ summary: string; data: string }>(
      "SELECT summary, data FROM events WHERE item_id = ? AND type = 'item.midflight_reason_set' ORDER BY seq DESC LIMIT 1",
      t,
    );
    expect(ev.summary).toContain('You corrected');
    expect(JSON.parse(ev.data)).toMatchObject({ correction: true });
    expect(
      d.row<{ n: number }>(
        `SELECT count(*) AS n FROM events WHERE type = 'item.midflight_reason_set'
         AND json_extract(data, '$.correction') = 1`,
      ).n,
    ).toBe(1);
  });
});

describe('the Release gate midflight_unclassified (FR-402, feedback-loop test 1)', () => {
  it('names each unclassified ticket, and setting a reason clears it', () => {
    const { epic } = startedEpic();
    const t = create('Task', { epic });
    // DKT-151: a new epic releases on itself, so the gates run on the epic.
    const item = { id: epic, epic_id: null, type: 'Epic' as const };
    const gate = releaseGates(d.server.runtime.db, d.server.runtime.config, item).find(
      (g) => g.gate === 'midflight_unclassified',
    );
    expect(gate).toEqual({ gate: 'midflight_unclassified', items: [t] });
    const err = releaseGatesError(item, [gate!], 'review');
    expect(err.code).toBe('release_gates');
    expect(err.message).toContain(`1 ticket added mid-flight without a reason: ${t}`);
    expect(midflight(epic).unclassified).toBe(1);

    setReason(t, 'planning_miss', 'Missed in planning.');
    expect(
      releaseGates(d.server.runtime.db, d.server.runtime.config, item).some(
        (g) => g.gate === 'midflight_unclassified',
      ),
    ).toBe(false);
  });
});
