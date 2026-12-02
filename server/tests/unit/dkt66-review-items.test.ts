/**
 * DKT-66 (DKT-60 FR-106-FR-108; BUILD_SPEC §5.48; DKT-57 guardrails.md G2a,
 * G2b and its tests 1, 3, 4 and 5): human review items stay put.
 *
 * - An agent's remove or text edit is refused with `review_item_protected`
 *   for an item set at Ready, added by the owner, or a Release's accept item;
 *   otherwise only its author, by client and label, may change it.
 * - `move_to_check` files a pending move; the owner approves it (item removed,
 *   check added, one undoable write), keeps it, or approves all in a project.
 * - A Release with an existing accept-or-defer item keeps its protection;
 *   a Release with none does not acquire one during creation or backfill.
 */
import { RELEASE_ACCEPT_TEXT } from '@docket/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { In } from '../../src/domain/contracts.js';
import { hrList } from '../../src/domain/human-review.js';
import { ensureReleaseAcceptItems } from '../../src/domain/release-migration.js';
import { legacyRelease } from '../release-helpers.js';
import { OWNER_ACTOR, type Actor } from '../../src/domain/write.js';
import { declareNone, startDomain, type Domain } from '../us1-helpers.js';
import { hrOf, owner, undo } from '../us3-helpers.js';

let d: Domain;
let planner: Actor;
beforeEach(() => {
  d = startDomain();
  planner = d.agent('codex', { label: 'rcp-planner' });
});
afterEach(() => d.cleanup());

const ITEMS = ['Walk through the week view on a phone.', 'Read the export in your notes app.'];

/** A Planning ticket in RCP whose planner declared two review items. */
function shaped(by: Actor = planner) {
  const { id } = d.write(by, (w, s) =>
    s.items.create(w, {
      project: 'RCP',
      type: 'Task',
      title: 'Week view polish',
      status: 'planning',
      priority: 2,
    } as In<'create_item'>),
  );
  declareNone(d, id);
  const hr = d.write(by, (w, s) => s.humanReview.declare(w, { id, items: ITEMS }));
  return { id, hr };
}

/** DKT-60 FR-303: with no Workflow notes, only the owner moves work to Ready. */
const ready = (id: string, by: Actor = OWNER_ACTOR) =>
  d.write(by, (w, s) => s.items.setStatus(w, { id, status: 'ready' } as In<'set_status'>));

type Fn = Parameters<Domain['write']>[1];
type Hr = { id: string; version: number };

const remove =
  (_actor: Actor, id: string, hr: Hr): Fn =>
  (w, s) =>
    s.humanReview.update(w, {
      id,
      hr_item_id: hr.id,
      expected_version: hr.version,
      remove: true,
    } as In<'update_human_review'>);

const edit =
  (_actor: Actor, id: string, hr: Hr): Fn =>
  (w, s) =>
    s.humanReview.update(w, {
      id,
      hr_item_id: hr.id,
      expected_version: hr.version,
      text: 'Reworded.',
    } as In<'update_human_review'>);

const move =
  (id: string, hr: Hr, check = 'Week view e2e at 390px'): Fn =>
  (w, s) =>
    s.humanReview.update(w, {
      id,
      hr_item_id: hr.id,
      expected_version: hr.version,
      move_to_check: { check, reason: 'An agent can run the e2e.' },
    } as In<'update_human_review'>);

const moves = (itemId: string) =>
  d.rows<{ id: string; state: string; check_id: string | null; hr_item_id: string | null }>(
    'SELECT id, state, check_id, hr_item_id FROM review_moves WHERE item_id = ? ORDER BY created_at, id',
    itemId,
  );
const checks = (itemId: string) =>
  d.rows<{ id: string; text: string; state: string; added_by: string }>(
    'SELECT id, text, state, added_by FROM agent_checks WHERE item_id = ? ORDER BY position',
    itemId,
  );
const needsYouMoves = (scope = 'RCP') =>
  d.services.views.needsYou(d.read(OWNER_ACTOR), { scope }).review_moves ?? [];
const decideMove = (moveId: string, decision: 'approve' | 'keep') =>
  owner<{ check_id: string | null }>(d, (w, s) =>
    s.humanReview.decideMove(w, { moveId, decision }),
  );

// ---- FR-106: protection and the author check ----

describe('protection (guardrails.md G2a, test 1)', () => {
  it('an unlabelled codex session can’t remove or reword an item set at Ready: set_at_ready', () => {
    const { id, hr } = shaped();
    ready(id);
    const anon = d.agent('codex');
    for (const fn of [remove, edit]) {
      const err = d.fails(anon, fn(anon, id, hr[0]!), 'review_item_protected');
      expect(err.details).toMatchObject({
        hr_item_id: hr[0]!.id,
        why: 'set_at_ready',
        ways_forward: ['move_to_check', 'ask_owner'],
      });
      expect(err.message).toContain('was set when the ticket was readied');
      expect(err.message).toContain('move_to_check');
    }
    // Its own planner can't either, and the ticket going back to Planning doesn't lift it.
    d.fails(planner, remove(planner, id, hr[1]!), 'review_item_protected');
    d.write(planner, (w, s) =>
      s.items.setStatus(w, { id, status: 'planning', reason: 'Reshape' } as In<'set_status'>),
    );
    d.fails(planner, remove(planner, id, hr[1]!), 'review_item_protected');
    expect(hrOf(d, id)).toHaveLength(2);
  });

  it('an item declared after Ready is the lead’s own to change', () => {
    const { id } = shaped();
    ready(id);
    const { run_id } = d.write(planner, (w, s) =>
      s.runs.claim(w, { id, agent_label: 'rcp-worker' } as In<'claim_lead'>),
    );
    const lead = d.agent('codex', { label: 'rcp-worker', run_id });
    const later = d.write(lead, (w, s) =>
      s.humanReview.declare(w, { id, items: ['Try the empty week.'] }),
    );
    const mine = later.find((h) => h.text === 'Try the empty week.')!;
    d.write(lead, remove(lead, id, mine));
    expect(hrOf(d, id).map((h) => h.text)).toEqual(ITEMS);
  });

  it('owner-added items are protected: owner_added', () => {
    const { id } = shaped();
    const added = owner<{ id: string; version: number }>(d, (w, s) =>
      s.humanReview.ownerAdd(w, { id, text: 'Try it on your phone' }),
    );
    const err = d.fails(planner, remove(planner, id, added), 'review_item_protected');
    expect(err.details).toMatchObject({ why: 'owner_added' });
  });
});

describe('the author is client and label (guardrails.md G2a, test 3)', () => {
  it('a planner removes its own item before Ready; another label or no label on the same client is refused', () => {
    const { id, hr } = shaped();
    for (const other of [d.agent('codex', { label: 'rcp-producer' }), d.agent('codex')]) {
      const err = d.fails(other, remove(other, id, hr[0]!), 'forbidden');
      expect(err.message).toContain('codex · rcp-planner');
      expect(err.details).toMatchObject({ ways_forward: ['move_to_check'] });
    }
    d.write(planner, edit(planner, id, hr[0]!));
    d.write(planner, remove(planner, id, hr[1]!));
    expect(hrOf(d, id).map((h) => h.text)).toEqual(['Reworded.']);
  });
});

// ---- FR-107: review moves ----

describe('move_to_check and the owner’s card (guardrails.md G2a, test 4)', () => {
  it('files a pending move that Needs you lists; Approve removes the item and adds the check in one undoable write', () => {
    const { id, hr } = shaped();
    ready(id);
    const beforeCount = d.services.views.bootstrap(d.read(OWNER_ACTOR)).counts.for_you;
    const anon = d.agent('codex');
    const list = d.write(anon, move(id, hr[0]!));
    expect(list).toHaveLength(2); // nothing removed yet
    const [m] = moves(id);
    expect(m).toMatchObject({ state: 'pending', hr_item_id: hr[0]!.id });
    const filed = d.row<{ summary: string }>(
      "SELECT summary FROM events WHERE type = 'review_move.filed' AND item_id = ?",
      id,
    );
    expect(filed.summary).toContain('asked the owner to move human review');
    const card = needsYouMoves();
    expect(card).toEqual([
      expect.objectContaining({
        id: m!.id,
        project: 'RCP',
        item_id: id,
        item_title: 'Week view polish',
        hr_item_id: hr[0]!.id,
        step: ITEMS[0],
        check: 'Week view e2e at 390px',
        reason: 'An agent can run the e2e.',
        state: 'pending',
        requested_by: 'codex',
      }),
    ]);
    const routed = d.services.views.needsYou(d.read(OWNER_ACTOR), { scope: 'RCP' });
    expect(routed.owner_actions).toContainEqual(
      expect.objectContaining({
        id: `ticket:${id}`,
        kind: 'review',
        sources: [m!.id],
        action_text: `Review ${id}: move “${ITEMS[0]}” to agent check “Week view e2e at 390px”. Approve, request changes, or defer.`,
      }),
    );
    expect(d.services.views.bootstrap(d.read(OWNER_ACTOR)).counts.for_you).toBe(beforeCount + 1);
    // A second proposal for the same item waits for the first.
    d.fails(anon, move(id, hr[0]!, 'Another check'), 'conflict');

    const approved = decideMove(m!.id, 'approve');
    expect(hrOf(d, id).map((h) => h.text)).toEqual([ITEMS[1]]);
    expect(checks(id)).toEqual([
      expect.objectContaining({
        id: approved.check_id,
        text: 'Week view e2e at 390px',
        state: 'todo',
        added_by: 'owner',
      }),
    ]);
    expect(moves(id)[0]).toMatchObject({ state: 'approved', check_id: approved.check_id });
    expect(needsYouMoves()).toEqual([]);
    expect(
      d.services.views
        .needsYou(d.read(OWNER_ACTOR), { scope: 'RCP' })
        .owner_actions?.some((action) => action.sources.includes(m!.id)),
    ).toBe(false);
    const events = d.rows<{ type: string; actor_kind: string }>(
      'SELECT type, actor_kind FROM events WHERE mutation_id = ? ORDER BY seq',
      approved.mutation_id,
    );
    expect(events).toEqual([
      { type: 'checks.updated', actor_kind: 'owner' },
      { type: 'review_move.decided', actor_kind: 'owner' },
      { type: 'human_review.removed', actor_kind: 'owner' },
    ]);

    // Undo puts it all back: the item, no check, and the card.
    undo(d, approved.mutation_id);
    expect(hrOf(d, id).map((h) => h.text)).toEqual(ITEMS);
    expect(checks(id)).toEqual([]);
    expect(moves(id)[0]).toMatchObject({ state: 'pending', hr_item_id: hr[0]!.id, check_id: null });
    expect(needsYouMoves().map((x) => x.id)).toEqual([m!.id]);
    expect(
      d.services.views
        .needsYou(d.read(OWNER_ACTOR), { scope: 'RCP' })
        .owner_actions?.some((action) => action.sources.includes(m!.id)),
    ).toBe(true);
  });

  it('Keep as review changes nothing but the card', () => {
    const { id, hr } = shaped();
    ready(id);
    d.write(planner, move(id, hr[1]!));
    const [m] = moves(id);
    const kept = decideMove(m!.id, 'keep');
    expect(kept.check_id).toBeNull();
    expect(hrOf(d, id).map((h) => h.text)).toEqual(ITEMS);
    expect(checks(id)).toEqual([]);
    expect(moves(id)[0]!.state).toBe('kept');
    expect(needsYouMoves()).toEqual([]);
    // Deciding it again is a conflict.
    const err = d.fails(
      OWNER_ACTOR,
      (w, s) => s.humanReview.decideMove(w, { moveId: m!.id, decision: 'approve' }),
      'conflict',
    );
    expect(err.message).toContain('kept as review');
  });

  it('the owner removing the item settles its pending move, and the card leaves', () => {
    const { id, hr } = shaped();
    d.write(planner, move(id, hr[0]!));
    owner(d, (w, s) => s.humanReview.ownerRemove(w, { id, hrId: hr[0]!.id }));
    expect(moves(id)[0]!.state).toBe('kept');
    expect(needsYouMoves()).toEqual([]);
  });

  it('counts each pending move as for you in the shell', () => {
    const before = d.services.views.bootstrap(d.read(OWNER_ACTOR)).counts.for_you;
    const { id, hr } = shaped();
    d.write(planner, move(id, hr[0]!));
    expect(d.services.views.bootstrap(d.read(OWNER_ACTOR)).counts.for_you).toBe(before + 1);
  });
});

describe('Approve all (guardrails.md G2a, test 5)', () => {
  it('settles 3 pending moves in one write: 3 items removed, 3 checks added, 1 decided event each', () => {
    const a = shaped();
    const b = shaped();
    ready(a.id);
    d.write(planner, move(a.id, a.hr[0]!, 'Check A1'));
    d.write(planner, move(a.id, a.hr[1]!, 'Check A2'));
    d.write(planner, move(b.id, b.hr[0]!, 'Check B1'));
    const ids = needsYouMoves().map((m) => m.id);
    expect(ids).toHaveLength(3);
    const out = owner<{ approved: { move_id: string; check_id: string }[] }>(d, (w, s) =>
      s.humanReview.approveAllMoves(w, { key: 'RCP', move_ids: ids }),
    );
    expect(out.approved.map((x) => x.move_id)).toEqual(ids);
    expect(hrOf(d, a.id)).toEqual([]);
    expect(hrOf(d, b.id).map((h) => h.text)).toEqual([ITEMS[1]]);
    expect(checks(a.id).map((c) => c.text)).toEqual(['Check A1', 'Check A2']);
    expect(checks(b.id).map((c) => c.text)).toEqual(['Check B1']);
    const decided = d.rows<{ n: number }>(
      "SELECT count(*) AS n FROM events WHERE mutation_id = ? AND type = 'review_move.decided'",
      out.mutation_id,
    );
    expect(decided[0]!.n).toBe(3);
    expect(needsYouMoves()).toEqual([]);
  });

  it('refuses a move from another project and skips one already decided', () => {
    const { id, hr } = shaped();
    d.write(planner, move(id, hr[0]!));
    d.write(planner, move(id, hr[1]!));
    const [m1, m2] = moves(id);
    const err = d.fails(
      OWNER_ACTOR,
      (w, s) => s.humanReview.approveAllMoves(w, { key: 'DOC', move_ids: [m1!.id] }),
      'validation',
    );
    expect(err.message).toContain('not DOC');
    decideMove(m1!.id, 'keep');
    const out = owner<{ approved: { move_id: string }[] }>(d, (w, s) =>
      s.humanReview.approveAllMoves(w, { key: 'RCP', move_ids: [m1!.id, m2!.id] }),
    );
    expect(out.approved.map((x) => x.move_id)).toEqual([m2!.id]);
    expect(hrOf(d, id).map((h) => h.text)).toEqual([ITEMS[0]]);
  });
});

// ---- FR-108: the Release accept item ----

const acceptItems = (release: string) =>
  d.rows<{ id: string; text: string; kind: string | null; added_by: string }>(
    "SELECT id, text, kind, added_by FROM hr_items WHERE item_id = ? AND kind = 'release_accept'",
    release,
  );
/** DKT-151: new epics get no Release; a legacy one keeps its accept-item rules. */
const releaseOf = (epic: string) => legacyRelease(d.server.runtime.write, epic);
const newEpic = () =>
  d.write(planner, (w, s) =>
    s.items.create(w, {
      project: 'RCP',
      type: 'Epic',
      title: 'Meal plans on phones',
      status: 'planning',
      priority: 2,
    } as In<'create_item'>),
  ).id;
const backfill = () =>
  d.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
    ensureReleaseAcceptItems(w),
  ).result;

describe('the Release accept item (guardrails.md G2b)', () => {
  it('a legacy Release has no review item; a declared accept item is protected', () => {
    const release = releaseOf(newEpic());
    expect(hrOf(d, release)).toEqual([]);
    d.write(planner, (w, s) =>
      s.humanReview.declare(w, { id: release, items: [RELEASE_ACCEPT_TEXT] }),
    );
    expect(backfill()).toEqual({ added: [], marked: [release] });
    const items = acceptItems(release);
    expect(items).toEqual([
      expect.objectContaining({
        text: RELEASE_ACCEPT_TEXT,
        kind: 'release_accept',
        added_by: 'codex · rcp-planner',
      }),
    ]);
    // What declare_human_review and update_human_review return (MCP_SPEC §4 HumanReviewItem).
    expect(hrList(d.server.runtime.db, release)).toEqual([
      expect.objectContaining({ kind: 'release_accept', added_by_client: 'codex' }),
    ]);
    const hr = { id: items[0]!.id, version: 2 };
    for (const fn of [
      remove(planner, release, hr),
      edit(planner, release, hr),
      move(release, hr),
    ]) {
      const err = d.fails(planner, fn, 'review_item_protected');
      expect(err.details).toMatchObject({
        why: 'release_accept',
        ways_forward: ['submit_packet', 'ask_owner'],
      });
    }
    // The owner can remove it, and the backfill leaves it removed.
    owner(d, (w, s) => s.humanReview.ownerRemove(w, { id: release, hrId: hr.id }));
    expect(acceptItems(release)).toEqual([]);
    expect(backfill()).toEqual({ added: [], marked: [] });
    expect(acceptItems(release)).toEqual([]);
  });

  it('the backfill marks only existing accept items, leaving other Releases without review', () => {
    const plain = releaseOf(newEpic());
    const withText = releaseOf(newEpic());
    const closed = releaseOf(newEpic());
    const ownWords = releaseOf(newEpic());
    // As before DKT-60: no kind anywhere; one Release already has the text (as DKT-71 restores it).
    d.sql
      .prepare('DELETE FROM hr_items WHERE item_id IN (?, ?, ?, ?)')
      .run(plain, withText, closed, ownWords);
    d.write(planner, (w, s) =>
      s.humanReview.declare(w, {
        id: withText,
        items: ['Run the release smoke test.', 'accept or defer this release for real users.'],
      }),
    );
    // A Release whose producer wrote its accept item in its own words (as DKT-2's did).
    d.write(planner, (w, s) =>
      s.humanReview.declare(w, {
        id: ownWords,
        items: ['Accept or defer the pilot Release after RCP-9 and RCP-10 are resolved.'],
      }),
    );
    d.sql.prepare("UPDATE items SET status = 'done' WHERE id = ?").run(closed);

    const out = backfill();
    expect(out).toEqual({ added: [], marked: [withText, ownWords] });
    expect(acceptItems(ownWords)).toEqual([
      expect.objectContaining({
        text: expect.stringMatching(/^Accept or defer the pilot Release/),
      }),
    ]);
    expect(hrOf(d, ownWords)).toHaveLength(1);
    expect(acceptItems(plain)).toHaveLength(0);
    expect(acceptItems(withText)).toEqual([
      expect.objectContaining({ text: 'accept or defer this release for real users.' }),
    ]);
    expect(hrOf(d, withText)).toHaveLength(2);
    expect(acceptItems(closed)).toEqual([]);
    // Existing items remain protected; a second run changes nothing.
    expect(backfill()).toEqual({ added: [], marked: [] });
    const counts = d.rows<{ id: string; n: number }>(
      `SELECT r.id, (SELECT count(*) FROM hr_items h WHERE h.item_id = r.id AND h.kind = 'release_accept') AS n
       FROM items r WHERE r.type = 'Release' AND r.status NOT IN ('done', 'canceled') AND r.archived_at IS NULL`,
    );
    expect(counts.find((c) => c.id === plain)?.n).toBe(0);
    expect(counts.filter((c) => c.id !== plain).every((c) => c.n === 1)).toBe(true);
  });
});
