/**
 * Needs you, the epic header and the item page show one entry for all questions
 * of an epic (DKT-659, epic DKT-306; FR-015, FR-031, FR-032). The number counts
 * each question needed now; what can wait and what is in discussion, questions
 * and reviews, are listed apart with the ticket each waits for, and not counted.
 * Nothing starts a discussion yet, so these tests store one directly. With
 * several questions off, everything is as before. All content is synthetic.
 */
import { needsYouResponse, ownerNeedsYouCount, type NeedsYouResponse } from '@docket/shared';
import { afterEach, describe, expect, it } from 'vitest';
import type { In, ServiceDeps, Services } from '../../src/domain/contracts.js';
import { questionEntries } from '../../src/domain/questions/entries.js';
import { OWNER_ACTOR, type Actor, type WriteContext } from '../../src/domain/write.js';
import { askForm } from '../helpers.js';
import { minutes, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
let epic: Actor;
let lead: Actor;

const start = (several: 'on' | 'off' = 'on') => {
  d = startDomain({ env: { DOCKET_SEVERAL_QUESTIONS: several } });
  const claim = (client: string, id: string) => {
    const actor = d.agent(client);
    const { run_id } = d.write(actor, (w, s) => s.runs.claim(w, { id } as In<'claim_lead'>));
    return { ...actor, run_id };
  };
  epic = claim('codex', 'RCP-1');
  lead = claim('claude', 'RCP-17');
};
afterEach(() => d.cleanup());

const ask = (by: Actor, id: string, text: string) => {
  d.clock.advance(minutes(1));
  return (
    d.write(by, (w, s) =>
      s.messages.askOwner(w, {
        id,
        ...askForm(text),
        reach: id === 'RCP-1' ? 'epic' : 'ticket',
        run_id: by.run_id!,
      }),
    ) as { question_id: string }
  ).question_id;
};
const owner = <T>(fn: (w: WriteContext, s: Services) => T) =>
  d.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
    fn(w, d.services),
  );
const save = (question_id: string) =>
  owner((w, s) =>
    s.questions.answer(w, {
      question_id,
      expected_version: 1,
      option: 'Per 100 g',
    } as Parameters<Services['questions']['answer']>[1]),
  );
/** What `questionEntries` reads from the runtime. */
const deps = () =>
  ({ config: d.server.runtime.config, services: () => d.server.runtime.services }) as ServiceDeps;
const needsYou = (scope = 'all'): NeedsYouResponse =>
  needsYouResponse.parse(d.services.views.needsYou(d.read(OWNER_ACTOR), { scope } as never));
/** The owner actions that stand for questions of RCP-1 and its tickets. */
const questionActions = (view: NeedsYouResponse, ids: readonly string[]) =>
  (view.owner_actions ?? []).filter((a) => a.sources.some((s) => ids.includes(s)));

/**
 * Two questions needed now (one on the epic, one on a ticket), one that can
 * wait for RCP-22, one the owner is discussing, and RCP-12's review in discussion.
 */
function epicWithFour() {
  const a = ask(epic, 'RCP-1', 'Who may change a shared plan?');
  const b = ask(lead, 'RCP-17', 'Where does the week go after a reload?');
  const c = ask(epic, 'RCP-1', 'Which paper sizes must a printed plan fit?');
  const e = ask(lead, 'RCP-17', 'Should the week stay after a sign-out?');
  // RCP-22 can wait while RCP-12, which blocks it, hasn't started.
  d.sql.prepare("UPDATE items SET status = 'ready' WHERE id = 'RCP-12'").run();
  d.sql.prepare("UPDATE questions SET waits_for = 'RCP-22' WHERE id = ?").run(c);
  const at = d.clock.now().toISOString();
  d.sql
    .prepare('UPDATE questions SET discussion_at = ?, discussion_text = ? WHERE id = ?')
    .run(at, 'Let us talk about sign-outs first.', e);
  d.sql
    .prepare("UPDATE packets SET discussion_at = ? WHERE item_id = 'RCP-12' AND state = 'open'")
    .run(at);
  return { a, b, c, e, at };
}

describe('one entry per epic', () => {
  it('counts each question needed now once and lists what can wait and what is discussed apart', () => {
    start();
    const { a, b, c, e, at } = epicWithFour();
    const view = needsYou();

    const group = view.question_groups?.find((g) => g.item_id === 'RCP-1');
    expect(group).toMatchObject({
      item_id: 'RCP-1',
      title: 'Meal planning MVP',
      project: 'RCP',
      unsent: 0,
    });
    expect(group!.needed.map((q) => q.id)).toEqual([a, b]);
    expect(group!.needed[1]).toMatchObject({
      item_id: 'RCP-17',
      text: 'Where does the week go after a reload?',
      asked_by: 'claude',
      kind: 'plain',
      reach: 'ticket',
      needed_reason: null,
    });
    expect(group!.waiting).toEqual([
      expect.objectContaining({
        id: c,
        item_id: 'RCP-1',
        waits_for: { item_id: 'RCP-22', title: 'Share weekly plan link' },
      }),
    ]);
    expect(group!.discussion).toEqual([
      {
        kind: 'question',
        id: e,
        item_id: 'RCP-17',
        text: 'Should the week stay after a sign-out?',
        started_at: at,
      },
      expect.objectContaining({ kind: 'packet', item_id: 'RCP-12', started_at: at }),
    ]);

    // One owner action for the epic, counting the two needed questions.
    const actions = questionActions(view, [a, b, c, e]);
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      id: 'questions:RCP-1',
      kind: 'question',
      item_id: 'RCP-1',
      count: 2,
      epic: { id: 'RCP-1', title: 'Meal planning MVP' },
    });
    expect([...actions[0]!.sources].sort()).toEqual([a, b].sort());
    // A discussed review is not an owner action either.
    expect((view.owner_actions ?? []).some((x) => x.item_id === 'RCP-12')).toBe(false);
    // The sidebar and the overview read this one sum.
    const others = (view.owner_actions ?? []).filter((x) => x.id !== 'questions:RCP-1').length;
    expect(ownerNeedsYouCount(view)).toBe(others + 2);
    // Its words stay within the row's limit, however many questions it has.
    expect(actions[0]!.action_text.length + actions[0]!.reason.length).toBeLessThanOrEqual(300);
    // Every needed question has its own row, for its own key and *Answer*.
    expect(
      view.for_you_now.filter((r) => r.kind === 'question' && [a, b, c, e].includes(r.question_id)),
    ).toHaveLength(2);
  });

  it('is the same function for every place, and for one project', () => {
    start();
    const { a, b } = epicWithFour();
    const r = d.read(OWNER_ACTOR);
    const all = questionEntries(r, deps(), null).find((g) => g.item_id === 'RCP-1');
    const rcp = questionEntries(r, deps(), 'RCP').find((g) => g.item_id === 'RCP-1');
    expect(rcp).toEqual(all);
    expect(questionEntries(r, deps(), 'DOC').some((g) => g.item_id === 'RCP-1')).toBe(false);
    expect(needsYou('RCP').question_groups?.find((g) => g.item_id === 'RCP-1')).toEqual(all);
    expect(all!.needed.map((q) => q.id)).toEqual([a, b]);
  });

  it('with only questions that can wait, nothing is counted and they are still listed', () => {
    start();
    const c = ask(epic, 'RCP-1', 'Which paper sizes must a printed plan fit?');
    d.sql.prepare("UPDATE items SET status = 'ready' WHERE id = 'RCP-12'").run();
    d.sql.prepare("UPDATE questions SET waits_for = 'RCP-22' WHERE id = ?").run(c);
    const view = needsYou();
    expect(questionActions(view, [c])).toEqual([]);
    expect(view.question_groups?.find((g) => g.item_id === 'RCP-1')).toMatchObject({
      needed: [],
      waiting: [expect.objectContaining({ id: c })],
    });
  });

  it('partly answered: the entry says how many are left and how many answers wait to be sent', () => {
    start();
    const { a, b } = epicWithFour();
    save(a);
    let view = needsYou();
    const group = view.question_groups?.find((g) => g.item_id === 'RCP-1');
    expect(group!.needed.map((q) => q.id)).toEqual([b]);
    expect(group!.unsent).toBe(1);
    expect(questionActions(view, [a, b])[0]).toMatchObject({ id: 'questions:RCP-1', count: 1 });
    // *Send these now* sends what there is; the entry then has nothing waiting to be sent.
    owner((w, s) => s.questions.sendNow(w, { item_id: 'RCP-1' }));
    view = needsYou();
    expect(view.question_groups?.find((g) => g.item_id === 'RCP-1')?.unsent).toBe(0);
  });

  it('the item page carries the entry of its epic', () => {
    start();
    const { a, b } = epicWithFour();
    const detail = d.services.views.itemDetail(d.read(OWNER_ACTOR), { id: 'RCP-17' } as never);
    expect(detail.questions?.group?.item_id).toBe('RCP-1');
    expect(detail.questions?.group?.needed.map((q) => q.id)).toEqual([a, b]);
  });
});

describe('the epic header', () => {
  it('counts each needed question in one row that answers on the epic', () => {
    start();
    epicWithFour();
    ask(lead, 'RCP-17', 'May the planner keep last week?');
    const detail = d.services.views.itemDetail(d.read(OWNER_ACTOR), { id: 'RCP-1' } as never);
    const rows = detail.headline!.owner_rows.filter((row) => row.action.label === 'Answer');
    expect(rows).toEqual([
      expect.objectContaining({ target: 'RCP-1', text: '3 questions for you' }),
    ]);
    expect(rows[0]!.action.href).toBe('/items/RCP-1');
  });

  it('says how many are left once some are answered', () => {
    start();
    const { a } = epicWithFour();
    ask(lead, 'RCP-17', 'May the planner keep last week?');
    save(a);
    const detail = d.services.views.itemDetail(d.read(OWNER_ACTOR), { id: 'RCP-1' } as never);
    expect(detail.headline!.owner_rows).toContainEqual(
      expect.objectContaining({
        target: 'RCP-1',
        text: '2 questions left, 1 answered',
        action: { label: 'Continue', href: '/items/RCP-1' },
      }),
    );
  });
});

describe('switched off', () => {
  it('shows what it shows today: one owner entry per item, no groups, no count', () => {
    start('off');
    const a = ask(epic, 'RCP-1', 'Who may change a shared plan?');
    const b = ask(lead, 'RCP-17', 'Where does the week go after a reload?');
    const view = needsYou();
    expect(view.question_groups).toBeUndefined();
    const actions = questionActions(view, [a, b]);
    expect(actions.map((x) => x.id).sort()).toEqual(['ticket:RCP-1', 'ticket:RCP-17']);
    expect(actions.every((x) => x.count === undefined)).toBe(true);
    const r = d.read(OWNER_ACTOR);
    // The function itself says the same: every open question needed, one entry per item.
    expect(
      questionEntries(r, deps(), 'RCP')
        .filter((g) => g.item_id === 'RCP-1' || g.item_id === 'RCP-17')
        .map((g) => [g.item_id, g.needed.map((q) => q.id), g.waiting, g.discussion, g.unsent]),
    ).toEqual([
      ['RCP-1', [a], [], [], 0],
      ['RCP-17', [b], [], [], 0],
    ]);
    const detail = d.services.views.itemDetail(r, { id: 'RCP-17' } as never);
    // No group without the switch; the item's answers come with or without it (DKT-668).
    expect(detail.questions?.group).toBeNull();
  });
});
