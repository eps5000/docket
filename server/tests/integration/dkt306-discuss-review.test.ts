/**
 * DKT-657 (epic DKT-306; FR-028, FR-029): *Let's discuss* on a release review.
 * An epic that releases on itself (DKT-151) hands its release packet to the
 * owner; a discussed packet holds the release as an open review does: the epic
 * stays in Review, its gates and the workflow don't move on, no agent can
 * finish it, Needs you doesn't count it, and only an owner decision, a new
 * packet with what was agreed, or a withdrawal with a reason ends the talk.
 * All content is synthetic.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ItemType, Status } from '@docket/shared';
import { waitForCondition } from '../../src/domain/conditional-wait.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { latestPacketOf, openPacketOf, packetRows } from '../../src/domain/packets.js';
import { OWNER_ACTOR, type Actor } from '../../src/domain/write.js';
import {
  addProject,
  declareNone,
  emptyPostmortem,
  forceStatus,
  startDomain,
  type Domain,
} from '../us1-helpers.js';
import { decide, packetArgs } from '../us3-helpers.js';
import { setSeveral } from '../perf/dkt659-fixture.js';

const WORDS = 'I want to talk about the order of the checkout steps before this ships.';
const AGREED = ['The address comes before the payment.', 'Nothing else changes in this release.'];

let d: Domain;
let planner: Actor;

beforeEach(() => {
  d = startDomain({
    seed: false,
    now: new Date('2026-12-01T08:00:00.000Z'),
    env: { DOCKET_SEVERAL_QUESTIONS: 'on' },
  });
  addProject(d, 'TST');
  planner = d.agent('claude', { label: 'planner' });
});
afterEach(() => d.cleanup());

const create = (type: ItemType, opts: { epic?: string; status?: Status } = {}) => {
  const { id } = d.write(planner, (w, s) =>
    s.items.create(w, {
      project: 'TST',
      type,
      title: `Synthetic ${type.toLowerCase()}`,
      priority: 2,
      status: 'planning',
      ...(opts.epic ? { epic: opts.epic } : {}),
    }),
  );
  declareNone(d, id);
  if (opts.status && opts.status !== 'planning') forceStatus(d, id, opts.status);
  return id;
};
const status = (id: string) =>
  d.row<{ status: Status }>('SELECT status FROM items WHERE id = ?', id).status;
const packet = (epic: string, round: number) =>
  d.row<{ id: string; state: string; version: number; discussion_at: string | null }>(
    'SELECT id, state, version, discussion_at FROM packets WHERE item_id = ? AND round = ?',
    epic,
    round,
  );
const approveAll = (epic: string) =>
  d
    .rows<{ id: string }>("SELECT id FROM hr_items WHERE item_id = ? AND state = 'ready'", epic)
    .map((h) => ({ hr_item_id: h.id, kind: 'approve' as const }));

/** An epic with its Build done, led by its producer, its release packet with the owner. */
function releaseInReview() {
  const epic = create('Epic', { status: 'ready' });
  d.sql.prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)').run(epic);
  create('Implementation', { epic, status: 'done' });
  const run_id = d.write(planner, (w, s) =>
    s.runs.claim(w, { id: epic, agent_label: 'producer' }),
  ).run_id;
  const producer = d.agent('claude', { label: 'producer', run_id });
  d.write(OWNER_ACTOR, (w, s) => s.items.setStatus(w, { id: epic, status: 'progress' }));
  const at = d.clock.now().toISOString();
  d.sql
    .prepare(
      "INSERT INTO agent_checks (id, item_id, position, text, state, evidence, pass_evidence_at, added_by, created_at, updated_at) VALUES (?, ?, 0, 'Journey on the review environment', 'pass', 'Passed on the review environment', ?, 'producer', ?, ?)",
    )
    .run(`check-${epic}`, epic, at, at, at);
  emptyPostmortem(d, epic);
  d.write(producer, (w, s) =>
    s.humanReview.declare(w, { id: epic, items: ['Walk through the synthetic checkout.'] }),
  );
  submit(producer, epic);
  expect(status(epic)).toBe('review');
  return { epic, producer };
}
const submit = (producer: Actor, epic: string, more: Record<string, unknown> = {}) =>
  d.write(producer, (w, s) =>
    s.packets.submit(
      w,
      packetArgs(epic, {
        built_from_commit: 'a'.repeat(40),
        how: [
          'Verify target: docket-dev http://127.0.0.1:7421 version abc1234.',
          'Walk through the checkout.',
        ],
        ...more,
      }),
    ),
  );
const discuss = (epic: string, round = 1) => {
  const p = packet(epic, round);
  return d.write(OWNER_ACTOR, (w, s) =>
    s.questions.discuss(w, {
      request: { kind: 'packet', id: p.id },
      expected_version: p.version,
      text: WORDS,
    }),
  );
};
const phase = (epic: string) =>
  evaluate(d.server.runtime.db, epic, d.clock.now().toISOString(), {
    config: d.server.runtime.config,
  });

describe("Let's discuss on a release review", () => {
  it('holds the release as an open review does, and is not counted', () => {
    const { epic, producer } = releaseInReview();
    const before = phase(epic);
    discuss(epic);
    expect(status(epic)).toBe('review');
    expect(packet(epic, 1)).toMatchObject({ state: 'open', discussion_at: expect.any(String) });
    // The workflow and its gates read the open review as before: nothing moves on.
    expect(phase(epic)).toMatchObject({ phase: before.phase, status: before.status });
    // No agent can finish the release while it is discussed.
    const refused = d.fails(
      producer,
      (w, s) => s.items.setStatus(w, { id: epic, status: 'done' }),
      'conflict',
    );
    expect(refused.message).toContain('discussing');
    expect(refused.message).toContain('withdraw_decision');
    expect(status(epic)).toBe('review');
    // Needs you lists it apart and doesn't count it as an owner action.
    const view = d.services.views.needsYou(d.read(OWNER_ACTOR), { scope: 'all' });
    expect((view.owner_actions ?? []).some((x) => x.item_id === epic)).toBe(false);
    expect(
      view.question_groups?.flatMap((g) => g.discussion).map((x) => [x.kind, x.item_id]),
    ).toEqual([['packet', epic]]);
  });

  it('the producer leading the epic is told once, with the words', () => {
    const { epic, producer } = releaseInReview();
    discuss(epic);
    const [notice, ...rest] = d.services.questions.tellDiscussions(d.read(producer));
    expect(rest).toEqual([]);
    expect(notice).toContain(`review of ${epic}`);
    expect(notice).toContain(`They wrote: “${WORDS}”`);
    expect(d.services.questions.tellDiscussions(d.read(producer))).toEqual([]);
  });

  it('a wait for the decision ends when the talk starts', async () => {
    const { epic } = releaseInReview();
    const runtime = d.server.runtime;
    const named = waitForCondition(
      runtime,
      { until_decision: epic, decision_ref: packet(epic, 1).id },
      5_000,
    );
    const item = waitForCondition(runtime, { until_decision: epic }, 5_000);
    await new Promise((resolve) => setTimeout(resolve, 20));
    discuss(epic);
    await expect(named).resolves.toMatchObject({ condition_status: 'changed' });
    await expect(item).resolves.toMatchObject({ condition_status: 'changed' });
  });

  it('a new release packet needs what was agreed; the owner then approves and it closes', () => {
    const { epic, producer } = releaseInReview();
    discuss(epic);
    const refused = d.fails(
      producer,
      (w, s) => s.packets.submit(w, packetArgs(epic)),
      'validation',
    );
    expect(refused.message).toContain('agreed');
    submit(producer, epic, { agreed: AGREED });
    expect(packet(epic, 1)).toMatchObject({ state: 'withdrawn', discussion_at: null });
    expect(packet(epic, 2).state).toBe('open');
    const screen = d.services.packets.screen(d.read(OWNER_ACTOR), { id: epic });
    expect(screen.packet.agreed).toEqual(AGREED);
    decide(d, epic, 2, approveAll(epic));
    expect(status(epic)).toBe('done');
  });

  it('the owner can approve the discussed release directly', () => {
    const { epic } = releaseInReview();
    discuss(epic);
    decide(d, epic, 1, approveAll(epic));
    expect(packet(epic, 1)).toMatchObject({ state: 'decided', discussion_at: null });
    expect(status(epic)).toBe('done');
  });

  it('the producer can withdraw it with a reason; the release goes back to its checks', () => {
    const { epic, producer } = releaseInReview();
    discuss(epic);
    const reason = 'We agreed to add the address step first, then ask again.';
    d.write(producer, (w, s) => s.packets.withdraw(w, { packet_id: packet(epic, 1).id, reason }));
    expect(packet(epic, 1)).toMatchObject({ state: 'withdrawn', discussion_at: null });
    expect(status(epic)).not.toBe('review');
    expect(status(epic)).not.toBe('done');
    const screen = d.services.packets.screen(d.read(OWNER_ACTOR), { id: epic, round: 1 });
    expect(screen.packet).toMatchObject({ withdrawn_reason: 'withdrawn', withdrawn_text: reason });
    const [event] = d.rows<{ summary: string }>(
      "SELECT summary FROM events WHERE type = 'packet.withdrawn' ORDER BY seq DESC LIMIT 1",
    );
    expect(event!.summary).toContain(reason);
  });
});

/**
 * Review 1 (DKT-657): a talk stored while several questions were on is ignored
 * once the switch is off, on every path that reads it (packet-talk.ts).
 */
describe('a talk stored before several questions went off', () => {
  /** On, the owner discusses the release; then the switch goes off. */
  function discussedThenOff() {
    const held = releaseInReview();
    discuss(held.epic);
    setSeveral(d, false);
    return held;
  }

  it('ends no wait: a named or an item wait reads the review as undecided', async () => {
    const { epic } = discussedThenOff();
    const runtime = d.server.runtime;
    await expect(
      waitForCondition(runtime, { until_decision: epic, decision_ref: packet(epic, 1).id }, 50),
    ).resolves.toMatchObject({ condition_status: 'timeout' });
    await expect(waitForCondition(runtime, { until_decision: epic }, 50)).resolves.toMatchObject({
      condition_status: 'timeout',
    });
  });

  it('is not shown, told, listed or held against the producer', () => {
    const { epic, producer } = discussedThenOff();
    const screen = d.services.packets.screen(d.read(OWNER_ACTOR), { id: epic });
    expect(screen.packet.discussion).toBeUndefined();
    expect(screen.packet.version).toBeUndefined();
    expect(screen.queue.find((q) => q.item_id === epic)?.discussed).toBeUndefined();
    const review = d.services.packets.getReview(d.read(producer), { id: epic });
    expect(review.rounds.at(-1)?.discussion).toBeUndefined();
    expect(d.services.questions.tellDiscussions(d.read(producer))).toEqual([]);
    const view = d.services.views.needsYou(d.read(OWNER_ACTOR), { scope: 'all' });
    expect((view.question_groups ?? []).flatMap((g) => g.discussion)).toEqual([]);
    // The producer meets the release's usual gates, not the talk.
    try {
      d.write(producer, (w, s) => s.items.setStatus(w, { id: epic, status: 'done' }));
    } catch (err) {
      expect((err as Error).message).not.toContain('discussing');
    }
    // Back on, the stored talk counts again: nothing was lost.
    setSeveral(d, true);
    if (status(epic) === 'review')
      expect(
        d.services.packets.screen(d.read(OWNER_ACTOR), { id: epic }).packet.discussion,
      ).toBeDefined();
  });
});

describe('the packet reader (review 2)', () => {
  it('rows leave it without the talk columns, discussed or not', () => {
    const { epic } = releaseInReview();
    discuss(epic);
    const talkKeys = (row: object | undefined) =>
      Object.keys(row ?? {}).filter((k) => k.startsWith('discussion'));
    const db = d.server.runtime.db;
    expect(openPacketOf(db, epic)).toBeDefined();
    expect(talkKeys(openPacketOf(db, epic))).toEqual([]);
    expect(talkKeys(latestPacketOf(db, epic))).toEqual([]);
    expect(packetRows(db, epic).flatMap(talkKeys)).toEqual([]);
    // The talk is still there, read the one way.
    expect(packet(epic, 1).discussion_at).toEqual(expect.any(String));
  });
});
