import { describe, expect, it } from 'vitest';
import {
  PROBLEM_KINDS,
  ownerNeedsYouCount,
  type ForYouRow,
  type NeedsYouResponse,
  type Problem,
} from '@docket/shared';
import type { WorkflowState } from '@docket/shared';
import type { Db } from '../../src/db/client.js';
import {
  HANDLING_LIMIT_MS,
  PROBLEM_RESOLVERS,
  routeNeedsYou,
} from '../../src/domain/needs-you-routing.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { confirmGrant } from '../../src/domain/owner-grants.js';
import { askForm } from '../helpers.js';
import { addProject, startDomain } from '../us1-helpers.js';
import { problemRows } from '../../src/domain/digest.js';

const NOW = '2026-12-02T00:00:00Z';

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
  observed_at: '2026-12-01T23:59:00Z',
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
  packet_version: 4,
  judgments: ['Verify the rollback on the staged build', 'Check the new review text'],
});
const question = (item_id = 'DKT-2'): Extract<ForYouRow, { kind: 'question' }> => ({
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
  it('keeps an older ordinary question actionable even without its legacy form', () => {
    const older = { ...question('GF-538'), older: true, form: null };
    const routed = routeNeedsYou({ ...empty(), for_you_now: [older] }, db, 'all', NOW);
    expect(routed.owner_actions).toMatchObject([
      {
        id: 'ticket:GF-538',
        kind: 'question',
        sources: [older.question_id],
        target: '/items/GF-538',
      },
    ]);
    expect(routed.handled_by_others).toEqual([]);
  });

  it('routes a concrete project rule proposal but no ordinary or relayed decision', () => {
    const decision = {
      id: 'dcn_generic',
      project: 'GF',
      scope: { kind: 'project' },
      authority: 'agent',
      provenance: 'agent',
      confirmed_at: null,
      title: 'Import format',
      decision_md: 'Use CSV.',
      created_at: NOW,
    };
    const view = {
      ...empty(),
      project_decisions: [
        decision,
        { ...decision, id: 'dcn_relayed', provenance: 'relayed' },
        {
          ...decision,
          id: 'dcn_rule',
          decision_md: 'Rule change: use CSV\nEffect: imports use one format',
        },
      ] as unknown as NonNullable<NeedsYouResponse['project_decisions']>,
    };
    const governanceDb = {
      sqlite: {
        prepare: (sql: string) => ({
          all: (_project?: string, cursor?: number) => {
            if (sql.includes('FROM projects')) return [{ key: 'GF' }];
            return cursor === 0
              ? [
                  {
                    cursor: 1,
                    id: 'dcn_rule',
                    project_key: 'GF',
                    decision_md: 'Rule change: use CSV\nEffect: imports use one format',
                    building_ticket_id: null,
                    build_kind: null,
                  },
                ]
              : [];
          },
        }),
      },
    } as unknown as Db;
    const routed = routeNeedsYou(view, governanceDb, 'all', NOW);
    expect(routed.owner_actions).toEqual([
      expect.objectContaining({
        kind: 'governance',
        id: 'rule:GF:dcn_rule',
        action_text: 'Approve GF rule use CSV (effect: imports use one format), or send it back.',
        sources: ['dcn_rule'],
      }),
    ]);
    expect(routed.handled_by_others).toEqual([]);
  });
  it('shows a GF confirm-outcomes form in an RCP scoped page and digest', () => {
    const d = startDomain();
    try {
      addProject(d, 'GF');
      const actor = d.agent('codex');
      const epic = d.write(actor, (w, s) =>
        s.items.create(w, {
          project: 'GF',
          type: 'Epic',
          title: 'GF-25 planning',
          priority: 1,
          status: 'planning',
        }),
      );
      const run = d.write(actor, (w, s) =>
        s.runs.claim(w, { id: epic.id, agent_label: 'gf-producer' }),
      ).run_id;
      const asked = d.write({ ...actor, run_id: run }, (w, s) =>
        s.messages.askOwner(w, {
          id: epic.id,
          ...askForm('Confirm outcomes?'),
          options: [
            {
              label: 'Confirm outcomes',
              description: 'Confirm.',
              consequences: 'Planning continues.',
              recommended: true,
            },
            { label: 'Request changes', description: 'Revise.', consequences: 'Planning waits.' },
          ],
          form: { kind: 'confirm_outcomes', outcomes: 'Ship the planned result.' },
        }),
      );
      const decision = d.write(actor, (w, s) =>
        s.decisions.publish(w, {
          project: 'GF',
          scope: { kind: 'project' },
          title: 'Choose import format',
          decision: 'Use a compact CSV format for imports.',
        }),
      );
      const page = d.services.views.needsYou(d.read(OWNER_ACTOR), { scope: 'RCP' });
      const owner = page.owner_actions ?? [];
      expect(
        page.for_you_now.some((r) => r.kind === 'question' && r.question_id === asked.question_id),
      ).toBe(true);
      expect(owner.some((r) => r.sources.includes(asked.question_id!))).toBe(true);
      expect(page.project_decisions ?? []).toEqual([]);
      expect(owner.some((r) => r.sources.includes(decision.id))).toBe(false);
      const digest = d.services.digest.get(d.read(actor), { project: 'RCP' });
      expect(digest.owner.rows.some((r) => r.item_id === epic.id)).toBe(true);
      expect(digest.owner.total).toBe(owner.length);
    } finally {
      d.cleanup();
    }
  });
  it('does not turn GF-25 shaped tickets waiting for their epic into owner actions', () => {
    const state = {
      next_owner: 'owner',
      next_action: 'Wait for the epic verification and Ready move for GF-26',
      substatus: 'shaped',
    } as unknown as WorkflowState;
    const routed = routeNeedsYou(
      {
        ...empty(),
        planning_queue: [
          { id: 'GF-26', type: 'Implementation', status: 'planning', updated_at: NOW },
        ] as unknown as NeedsYouResponse['planning_queue'],
      },
      db,
      'GF',
      NOW,
      null,
      [],
      undefined,
      new Map([['GF-26', state]]),
    );
    expect(routed.owner_actions).toEqual([]);
  });
  it.each(PROBLEM_KINDS)(
    '%s has a named non-owner resolver, even when legacy who says owner',
    (kind) => {
      const routed = routeNeedsYou({ ...empty(), problems: [problem(kind)] }, db, 'all', NOW);
      expect(PROBLEM_RESOLVERS[kind][0]).toMatch(/producer|coordinator|docket/);
      expect(routed.owner_actions).toEqual([]);
      expect(routed.handled_by_others).toMatchObject([
        {
          kind,
          resolver: kind === 'stalled_chain' ? 'coordinator' : PROBLEM_RESOLVERS[kind][0],
          next_step: PROBLEM_RESOLVERS[kind][1],
          escalated: false,
        },
      ]);
      const beforeGrace = routeNeedsYou(
        { ...empty(), problems: [{ ...problem(kind), reached_you: null }] },
        db,
        'all',
        NOW,
      );
      expect(beforeGrace.handled_by_others).toMatchObject([
        {
          kind,
          resolver: kind === 'stalled_chain' ? 'coordinator' : PROBLEM_RESOLVERS[kind][0],
          escalated: false,
        },
      ]);
      const afterLimit = routeNeedsYou(
        {
          ...empty(),
          problems: [
            {
              ...problem(kind),
              reached_you: null,
              observed_at: new Date(Date.parse(NOW) - HANDLING_LIMIT_MS[kind] - 1).toISOString(),
            },
          ],
        },
        db,
        'all',
        NOW,
      );
      expect(afterLimit.owner_actions).toEqual([]);
      expect(afterLimit.handled_by_others).toMatchObject([
        { kind, resolver: 'coordinator', escalated: true },
      ]);
      const withOwnerQuestion = routeNeedsYou(
        { ...empty(), for_you_now: [question('DKT-1')], problems: [problem(kind)] },
        db,
        'all',
        NOW,
      );
      expect(withOwnerQuestion.owner_actions).toMatchObject([
        { kind: 'question', id: 'ticket:DKT-1' },
      ]);
      expect(withOwnerQuestion.handled_by_others).toHaveLength(1);
    },
  );

  it('keeps an overdue owner-labelled finding in the coordinator digest', () => {
    const p = {
      ...problem('dispatch_resources'),
      observed_at: new Date(
        Date.parse(NOW) - HANDLING_LIMIT_MS.dispatch_resources - 1,
      ).toISOString(),
    };
    const view = { ...empty(), problems: [p] };
    const routed = routeNeedsYou(view, db, 'all', NOW);
    expect(routed.handled_by_others).toMatchObject([{ resolver: 'coordinator', escalated: true }]);
    expect(problemRows({ ...view, ...routed })).toEqual([
      {
        id: p.id,
        kind: p.kind,
        item_id: p.item_id,
        fix: PROBLEM_RESOLVERS.dispatch_resources[1],
        target: '/items/DKT-1?problem=dispatch_resources%3ADKT-1',
      },
    ]);
  });

  it('keeps a due check-in ahead of durable legacy cross-epic links in the digest', () => {
    const links = Array.from({ length: 4 }, (_, index) =>
      problem('cross_epic_link', `DKT-${index + 1}`),
    );
    const checkIn = {
      ...problem('check_in_overdue', 'DKT-5'),
      explanation: {
        who: 'agent' as const,
        who_text: 'The producer',
        what: 'Check-in overdue',
        fix: 'Investigate the exact overdue check-in',
      },
      reached_you: null,
    };
    const view = { ...empty(), problems: links, agent_problems: [checkIn] };
    const routed = routeNeedsYou(view, db, 'all', NOW);
    expect(problemRows({ ...view, ...routed })[0]?.kind).toBe('check_in_overdue');
  });

  it('keeps distinct findings on one ticket visible and deduplicates one owner action for it', () => {
    const view = empty();
    view.for_you_now = [packet(), question('DKT-1')];
    view.problems = [problem('unpushed_work'), problem('dispatch_resources')];
    const routed = routeNeedsYou(view, db, 'all', NOW);
    expect(routed.owner_actions).toHaveLength(1);
    expect(routed.owner_actions?.[0]?.action_text).toContain('Which scope?');
    expect(routed.handled_by_others).toHaveLength(2);
    expect(routed.handled_by_others?.map((r) => r.kind)).toEqual([
      'unpushed_work',
      'dispatch_resources',
    ]);
    expect(ownerNeedsYouCount({ ...view, ...routed })).toBe(1);
  });

  it('uses exact current action text, routes runless questions and suppresses stale packets', () => {
    const view = empty();
    view.for_you_now = [
      packet(),
      question(),
      { ...packet('DKT-3'), stale: true },
      { ...question('DKT-4'), run_id: null },
    ];
    const routed = routeNeedsYou(view, db, 'all', NOW);
    expect(routed.owner_actions?.map((a) => a.action_text)).toEqual([
      'Review DKT-1/packet 1 (version 4, abc1234): Verify the rollback on the staged build; Check the new review text. Approve, request changes, or move to named later work.',
      'Decide DKT-2: Which scope? Choose Small or Large so implementation can continue.',
      'Decide DKT-4: Which scope? Choose Small or Large so implementation can continue.',
    ]);
    expect(routed.owner_actions?.[2]?.sources).toEqual(['question:DKT-4']);
    expect(routed.handled_by_others?.map((r) => r.id)).toEqual(['ticket:DKT-3']);
  });

  it('routes only an open scope proposal as an owner choice, leaving routine fixes assigned', () => {
    const view = empty();
    const proposal = {
      id: 'prs_1',
      item_id: 'DKT-7',
      problem_id: null,
      problem_kind: null,
      kind: 'rescope' as const,
      plan_md:
        'Alternatives: expand the release or defer analytics\nImpact: expansion delays launch one week\nRecommendation: expand the release\nOther: defer analytics',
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
    const routed = routeNeedsYou(view, db, 'all', NOW);
    expect(routed.owner_actions?.map((a) => a.action_text)).toEqual([
      'Decide DKT-7: expand the release or defer analytics; impact: expansion delays launch one week. Approve expand the release or choose defer analytics.',
    ]);
    expect(routed.handled_by_others?.map((a) => a.id)).toEqual(['ticket:DKT-8']);
  });

  it('suppresses an already decided or delegated question and retains the non-owner resolver', () => {
    const routed = routeNeedsYou(
      {
        ...empty(),
        for_you_now: [
          { ...question('DKT-1'), settled_by: 'decision' },
          { ...question('DKT-2'), settled_by: 'delegation' },
        ],
      },
      db,
      'all',
      NOW,
    );
    expect(routed.owner_actions).toEqual([]);
    expect(routed.handled_by_others).toMatchObject([
      { reason: 'Question is covered by recorded decision.', resolver: 'docket' },
      { reason: 'Question is covered by recorded delegation.', resolver: 'docket' },
    ]);
  });

  it('reads recorded decisions and valid standing grants before routing a live question', () => {
    const d = startDomain();
    try {
      const actor = d.agent('claude');
      const run = d.write(actor, (w, s) =>
        s.runs.claim(w, { id: 'RCP-17', agent_label: 'choice-worker' }),
      ).run_id;
      const { question_id } = d.write({ ...actor, run_id: run }, (w, s) =>
        s.messages.askOwner(w, {
          id: 'RCP-17',
          ...askForm('Which scope?'),
          gap: {
            kind: 'action',
            operation: 'choose',
            target: 'RCP-17',
            environment: 'test',
            role: 'agent',
            uncovered_field: 'exact_grant',
          },
        }),
      );
      const decision = d.write(OWNER_ACTOR, (w, s) =>
        s.decisions.publish(w, {
          project: 'RCP',
          scope: { kind: 'item', id: 'RCP-17' },
          title: 'Which scope?',
          decision: 'Which scope? Choose Per serving.',
        }),
      );
      const settled = () => d.services.views.needsYou(d.read(OWNER_ACTOR), { scope: 'all' });
      // DKT-662: with several questions on, the questions of an epic and its tickets are one
      // owner action, questions:<epic> (DKT-659); this question routes as one of its sources.
      const routed = () =>
        !!settled().owner_actions?.some(
          (a) => a.id === 'questions:RCP-1' && (a.sources ?? []).includes(question_id!),
        );
      expect(settled().for_you_now.find((r) => r.item_id === 'RCP-17')).toMatchObject({
        settled_by: 'decision',
      });
      expect(routed()).toBe(false);
      d.sql
        .prepare('UPDATE decision_records SET decision_md = ? WHERE id = ?')
        .run('Which scope? Choose Per serving is still open.', decision.id);
      expect(settled().for_you_now.find((r) => r.item_id === 'RCP-17')).not.toHaveProperty(
        'settled_by',
      );
      expect(routed()).toBe(true);
      d.sql
        .prepare("UPDATE decision_records SET status = 'withdrawn' WHERE id = ?")
        .run(decision.id);
      const note = d.write(OWNER_ACTOR, (w, s) =>
        s.messages.addOwnerNote(w, { id: 'RCP-17', text: 'These two choices are delegated.' }),
      );
      const event = d.row<{ seq: number }>(
        "SELECT seq FROM events WHERE type = 'owner_note.added' AND json_extract(data, '$.note_id') = ?",
        note.id,
      );
      d.write(OWNER_ACTOR, (w) =>
        confirmGrant(w, {
          project: 'RCP',
          scope: { kind: 'item', id: 'RCP-17' },
          descendants: [],
          source_event_seq: event.seq,
          source_version: 1,
          source_ref: note.id,
          source_kind: 'instruction',
          operation: 'choose',
          target: 'RCP-17',
          environment: 'test',
          role: 'agent',
          required_outcome: 'Choose recipe display',
          red_lines: [],
          delegated_choices: ['Per serving', 'Per 100 g'],
          owner_only_choices: [],
          max_uses: 1,
          expires_at: new Date(d.clock.now().getTime() + 3600_000).toISOString(),
        }),
      );
      expect(settled().for_you_now.find((r) => r.item_id === 'RCP-17')).toMatchObject({
        settled_by: 'delegation',
      });
      expect(routed()).toBe(false);
    } finally {
      d.cleanup();
    }
  });

  it('requires documented scope alternatives and impact', () => {
    const view = empty();
    view.resolutions = [
      {
        id: 'prs_1',
        item_id: 'DKT-1',
        problem_id: null,
        problem_kind: null,
        kind: 'rescope',
        plan_md: 'Expand scope',
        reason: 'More work',
        proposed_by: 'agent',
        state: 'open',
        note: null,
        decided_by: null,
        decided_at: null,
        created_at: NOW,
        version: 1,
      },
    ];
    const routed = routeNeedsYou(view, db, 'all', NOW);
    expect(routed.owner_actions).toEqual([]);
    expect(routed.handled_by_others?.[0]?.next_step).toContain('Document concrete alternatives');
  });

  it.each(['agents_block', 'workflow'])(
    'summarizes a long %s replacement without putting file contents in Needs you',
    (file_key) => {
      const longNotes = [
        '# Workflow',
        ...Array.from(
          { length: 150 },
          (_, n) => `## Rule ${n}: keep the full Markdown in Agent Files`,
        ),
        '```shell',
        'echo done',
        '```',
      ].join('\n');
      const proposalDb = {
        sqlite: {
          prepare: (sql: string) => ({
            all: () =>
              sql.includes('FROM agent_file_proposals')
                ? [
                    {
                      id: 'afp_01M9BQ1NS8X2659ZVPABKE46FX',
                      project_key: 'DKT',
                      file_key,
                      content: longNotes,
                      reason:
                        'Clarify handoff steps\n## details ' +
                        'and the effect on review '.repeat(30),
                      created_at: NOW,
                    },
                  ]
                : [],
            get: () => undefined,
          }),
        },
      } as unknown as Db;
      const routed = routeNeedsYou(empty(), proposalDb, 'all', NOW);
      const action = routed.owner_actions?.[0];
      expect(action?.kind).toBe(file_key === 'workflow' ? 'governance' : 'agent_file');
      expect(action?.action_text).toContain(
        file_key === 'workflow' ? 'Workflow notes' : 'AGENTS.md block',
      );
      expect(action?.action_text).toContain('Clarify handoff steps');
      expect(action?.action_text).toMatch(/\d+ lines? (added|removed)/);
      expect(action?.action_text).toMatch(/[+-]\d+ chars/);
      expect(action?.action_text.length).toBeLessThanOrEqual(200);
      expect(action?.action_text).not.toMatch(/\\n|## |```|\n/);
      expect(action?.target).toBe(
        `/agent-files?project=DKT&file=${file_key}#afp_01M9BQ1NS8X2659ZVPABKE46FX`,
      );
    },
  );
});
