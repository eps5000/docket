import { describe, expect, it } from 'vitest';
import {
  PROBLEM_KINDS,
  ownerNeedsYouCount,
  type NeedsYouResponse,
  type Problem,
} from '@docket/shared';
import type { Db } from '../../src/db/client.js';
import { PROBLEM_RESOLVERS, routeNeedsYou } from '../../src/domain/needs-you-routing.js';

const db = {
  sqlite: { prepare: () => ({ all: () => [] }) },
} as unknown as Db;
const empty = (): NeedsYouResponse => ({
  for_you_now: [],
  problems: [],
  deferred: [],
  planning_queue: [],
  agent_counts: {},
});
const problem = (kind: Problem['kind'], item = 'DKT-1'): Problem => ({
  id: `${kind}:${item}`,
  kind,
  item_id: item,
  title: 'A ticket',
  reason: `${kind} needs attention`,
  related: [],
  link_id: null,
  run_id: null,
  resource_ids: [],
  explanation: { who: 'owner', who_text: 'You', what: 'Old routing', fix: 'Old fix' },
  reached_you: 'Old owner visibility',
});
const packet = (item_id = 'DKT-1') => ({
  kind: 'packet' as const,
  item_id,
  title: 'A ticket',
  project: 'DKT',
  packet_id: `packet:${item_id}`,
  round: 1,
  to_verify: 2,
  estimate: '10 min',
  stale: false,
  built_from_commit: 'abc1234',
  submitted_at: '2026-12-02T00:00:00Z',
});
const question = (item_id = 'DKT-2') => ({
  kind: 'question' as const,
  item_id,
  title: 'A ticket',
  project: 'DKT',
  question_id: `question:${item_id}`,
  run_id: 'run_live',
  asked_by: 'agent',
  text: 'Which scope?',
  asked_at: '2026-12-02T00:00:00Z',
  form: {
    context: 'Scope',
    why_it_matters: 'implementation',
    options: [
      { label: 'Small', description: 'One item', consequences: 'Less work' },
      { label: 'Large', description: 'Both items', consequences: 'More work' },
    ],
    recommendation_reason: 'Small is sufficient',
    details: null,
  },
});

describe('DKT-181 computed owner routing', () => {
  it.each(PROBLEM_KINDS)(
    '%s has a named non-owner resolver, even when legacy who says owner',
    (kind) => {
      const routed = routeNeedsYou({ ...empty(), problems: [problem(kind)] }, db, 'all');
      expect(PROBLEM_RESOLVERS[kind][0]).toMatch(/producer|coordinator|docket/);
      expect(routed.owner_actions).toEqual([]);
      expect(routed.handled_by_others).toMatchObject([
        { kind, resolver: 'coordinator', next_step: PROBLEM_RESOLVERS[kind][1], escalated: true },
      ]);
      const beforeGrace = routeNeedsYou(
        { ...empty(), problems: [{ ...problem(kind), reached_you: null }] },
        db,
        'all',
      );
      expect(beforeGrace.handled_by_others).toMatchObject([
        { kind, resolver: PROBLEM_RESOLVERS[kind][0], escalated: false },
      ]);
      const withOwnerQuestion = routeNeedsYou(
        { ...empty(), for_you_now: [question('DKT-1')], problems: [problem(kind)] },
        db,
        'all',
      );
      expect(withOwnerQuestion.owner_actions).toMatchObject([
        { kind: 'question', id: 'ticket:DKT-1' },
      ]);
      expect(withOwnerQuestion.handled_by_others).toHaveLength(1);
    },
  );

  it('keeps distinct findings on one ticket visible and deduplicates one owner action for it', () => {
    const view = empty();
    view.for_you_now = [packet(), question('DKT-1')];
    view.problems = [problem('unpushed_work'), problem('dispatch_resources')];
    const routed = routeNeedsYou(view, db, 'all');
    expect(routed.owner_actions).toHaveLength(1);
    expect(routed.owner_actions?.[0]?.action_text).toContain('Which scope?');
    expect(routed.handled_by_others).toHaveLength(2);
    expect(routed.handled_by_others?.map((r) => r.kind)).toEqual([
      'unpushed_work',
      'dispatch_resources',
    ]);
    expect(ownerNeedsYouCount({ ...view, ...routed })).toBe(1);
  });

  it('uses exact current action text and suppresses stale packets and questions without a recipient', () => {
    const view = empty();
    view.for_you_now = [
      packet(),
      question(),
      { ...packet('DKT-3'), stale: true },
      { ...question('DKT-4'), run_id: null },
    ];
    const routed = routeNeedsYou(view, db, 'all');
    expect(routed.owner_actions?.map((a) => a.action_text)).toEqual([
      'Review DKT-1: 2 personal review steps. Approve, request changes, or defer.',
      'Decide DKT-2: Which scope? Choose Small or Large so implementation can continue.',
    ]);
    expect(routed.handled_by_others?.map((r) => r.id)).toEqual(['ticket:DKT-3', 'ticket:DKT-4']);
  });

  it('routes only an open scope proposal as an owner choice, leaving routine fixes assigned', () => {
    const view = empty();
    const proposal = {
      id: 'prs_1',
      item_id: 'DKT-7',
      problem_id: null,
      problem_kind: null,
      kind: 'rescope' as const,
      plan_md: 'Expand the ticket',
      reason: 'Add a second outcome',
      proposed_by: 'agent',
      state: 'open' as const,
      note: null,
      decided_by: null,
      decided_at: null,
      created_at: '2026-12-02T00:00:00Z',
      version: 1,
    };
    view.resolutions = [proposal, { ...proposal, id: 'prs_2', item_id: 'DKT-8', kind: 'reorder' }];
    const routed = routeNeedsYou(view, db, 'all');
    expect(routed.owner_actions?.map((a) => a.action_text)).toEqual([
      'Decide DKT-7: proposed scope change, Add a second outcome. Approve the recommendation or choose another way.',
    ]);
    expect(routed.handled_by_others?.map((a) => a.id)).toEqual(['ticket:DKT-8']);
  });
});
