import { describe, expect, it } from 'vitest';
import {
  needsYouCount,
  needsYouProblemActor,
  ownerNeedsYouCount,
  type NeedsYouResponse,
  type Problem,
} from '../src/api/read.js';

const problem = (
  kind: Problem['kind'],
  who: 'owner' | 'agent',
  reason = 'Custody unknown',
): Problem => ({
  kind,
  item_id: 'DKT-1',
  title: 'Work',
  reason,
  related: [],
  link_id: null,
  run_id: null,
  resource_ids: [],
  explanation: { what: reason, fix: 'Inspect the record', who, who_text: who },
});

describe('Needs you actor counts', () => {
  it('ignores recorded decision fields from an older server response', () => {
    const view = {
      for_you_now: [],
      problems: [],
      deferred: [],
      planning_queue: [],
      agent_counts: {},
      project_decisions: [{ id: 'dec_new' }],
      project_decision_groups: [{ project: 'DKT', decisions: [{ id: 'dec_old' }] }],
    } as unknown as NeedsYouResponse;
    expect(needsYouCount(view)).toBe(0);
    expect(ownerNeedsYouCount(view)).toBe(0);
  });

  it('counts pending review moves when they are the only owner actions', () => {
    const empty: NeedsYouResponse = {
      for_you_now: [],
      problems: [],
      deferred: [],
      planning_queue: [],
      agent_counts: {},
    };
    const move = {
      id: 'rvm_1',
      project: 'DKT',
      item_id: 'DKT-1',
      item_title: 'Work',
      hr_item_id: 'hri_1',
      step: 'Review the result',
      check: 'Run the focused test',
      reason: 'An agent can do this',
      state: 'pending' as const,
      requested_by: 'codex',
      requested_at: '2026-11-30T00:00:00.000Z',
      version: 1,
    };
    expect(needsYouCount(empty)).toBe(0);
    expect(needsYouCount({ ...empty, review_moves: [move] })).toBe(1);
    expect(ownerNeedsYouCount({ ...empty, review_moves: [move, { ...move, id: 'rvm_2' }] })).toBe(
      2,
    );
  });

  it('reconciles the approved 83 snapshot while the badge counts 17 owner actions', () => {
    const dispatch = [
      ...Array.from({ length: 57 }, () =>
        problem('dispatch_resources', 'agent', 'Custody unknown'),
      ),
      ...Array.from({ length: 2 }, () =>
        problem('dispatch_resources', 'agent', 'Custody unknown · changes protected'),
      ),
      ...Array.from({ length: 3 }, () =>
        problem('dispatch_resources', 'agent', 'agent retained by request · changes protected'),
      ),
    ];
    const view = {
      for_you_now: [{ kind: 'question' }],
      onboarding_reviews: [{ id: 'onb_1' }],
      problems: [
        ...Array.from({ length: 14 }, () => problem('agent_files_drift', 'owner')),
        problem('orphaned_resources', 'owner', 'Retained resources need a decision'),
        ...dispatch,
        problem('dispatch_custody', 'agent'),
        problem('dispatch_custody', 'agent'),
        problem('wait_missing_wake', 'agent'),
        problem('wait_missing_wake', 'agent'),
      ],
    } as unknown as NeedsYouResponse;
    expect(dispatch).toHaveLength(62);
    expect(view.problems.filter((p) => needsYouProblemActor(p) === 'agent')).toHaveLength(66);
    expect(ownerNeedsYouCount(view)).toBe(17);
    expect(needsYouCount(view)).toBe(83);
  });

  it('uses the existing who field, with a kind fallback for older rows', () => {
    expect(needsYouProblemActor(problem('wait_missing_wake', 'agent'))).toBe('agent');
    expect(needsYouProblemActor(problem('dispatch_custody', 'agent'))).toBe('agent');
    expect(
      needsYouProblemActor({ ...problem('dispatch_resources', 'agent'), explanation: undefined }),
    ).toBe('agent');
    expect(
      needsYouProblemActor({ ...problem('agent_files_drift', 'owner'), explanation: undefined }),
    ).toBe('owner');
  });
});
