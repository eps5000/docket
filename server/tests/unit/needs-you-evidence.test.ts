import { describe, expect, it } from 'vitest';
import type { ForYouRow, NeedsYouResponse, Problem } from '@docket/shared';
import type { Db } from '../../src/db/client.js';
import { routeNeedsYou } from '../../src/domain/needs-you-routing.js';
import { sessionFingerprint } from '../../src/domain/epic-producer.js';
import { startDomain } from '../us1-helpers.js';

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

describe('DKT-181 evidence-gated owner actions', () => {
  it('records the server session fingerprint with a diagnosis note', () => {
    const d = startDomain();
    try {
      const coordinator = d.agent('orca', { label: 'coordinator' });
      const run = d.write(coordinator, (w, s) =>
        s.runs.claim(w, { id: 'RCP-17', agent_label: 'coordinator' }),
      ).run_id;
      d.write({ ...coordinator, run_id: run }, (w, s) =>
        s.evidence.addNote(w, {
          id: 'RCP-17',
          text: 'Recovery diagnosis: protection unavailable.',
          to: 'producer',
        }),
      );
      const event = d.row<{ data: string }>(
        "SELECT data FROM events WHERE item_id = 'RCP-17' AND type = 'producer_note.added' ORDER BY seq DESC LIMIT 1",
      );
      expect(JSON.parse(event.data).author_session).toBe(
        sessionFingerprint(coordinator.session_id!),
      );
    } finally {
      d.cleanup();
    }
  });
  it('requires fresh matching resource triage before the owner sees a triage action', () => {
    const observed_at = '2026-12-01T23:58:00Z';
    let completedReport = true;
    let wrongWorkspace = false;
    const triageDb = {
      sqlite: {
        prepare: (sql: string) => ({
          all: () => [],
          get: () =>
            sql.includes('resource-cleanup')
              ? {
                  detail: JSON.stringify({
                    rows: {
                      run_live: {
                        key: 'run_live',
                        item_id: 'DKT-2',
                        dispatch_id: 'ctx_123',
                        observed_at,
                        state: 'triage',
                        reason: 'worktree_dirty',
                        resources: [
                          { kind: 'worker', name: 'ctx_123', state: 'present' },
                          { kind: 'process', name: 'tree', state: 'unknown' },
                          { kind: 'worktree', name: 'tree', state: 'present' },
                          { kind: 'folder', name: 'tree', state: 'present' },
                        ],
                      },
                    },
                  }),
                }
              : sql.includes('FROM events e')
                ? completedReport
                  ? {
                      seq: 42,
                      summary:
                        'Triage complete: worktree_dirty; parentage verified; dirty worktree remains.',
                      at: '2026-12-01T23:59:00Z',
                    }
                  : undefined
                : {
                    item_id: 'DKT-2',
                    project_key: 'DKT',
                    orchestrator: '{"dispatch_id":"ctx_123"}',
                    workspace: JSON.stringify({ path: wrongWorkspace ? 'another-tree' : 'tree' }),
                  },
        }),
      },
    } as unknown as Db;
    const q = question();
    q.form!.options = [
      { label: 'Keep', description: 'Retain the worktree', consequences: 'Uses disk' },
      { label: 'Authorize', description: 'remove the verified worktree', consequences: 'Removal' },
      { label: 'Investigate', description: 'Check custody again', consequences: 'Delay' },
    ];
    q.form!.details = JSON.stringify({
      kind: 'resource_triage',
      run_id: 'run_live',
      problem_id: 'dispatch_resources:run_live',
      observed_at,
      triage_note_seq: 42,
    });
    const view = {
      ...empty(),
      for_you_now: [q],
      problems: [
        {
          ...problem('dispatch_resources', 'DKT-2'),
          id: 'dispatch_resources:run_live',
          run_id: 'run_live',
        },
      ],
    };
    const routed = routeNeedsYou(view, triageDb, 'all', NOW);
    expect(routed.owner_actions?.[0]?.kind).toBe('triage');
    expect(routed.owner_actions?.[0]?.action_text).toBe(
      'Decide DKT-2/ctx_123: triage found worker present, process unknown, worktree present, folder present; risk worktree_dirty. Keep it, authorize remove the verified worktree, or return it for further investigation.',
    );
    q.run_id = null;
    const runless = routeNeedsYou(view, triageDb, 'all', NOW);
    expect(runless.owner_actions).toEqual([]);
    expect(runless.handled_by_others).toContainEqual(
      expect.objectContaining({
        kind: 'resource_triage',
        resolver: 'coordinator',
        reason: expect.stringContaining('recorded triage or diagnosis'),
        next_step: expect.any(String),
      }),
    );
    q.run_id = 'run_live';
    completedReport = false;
    const unfinished = routeNeedsYou(view, triageDb, 'all', NOW);
    expect(unfinished.owner_actions).toEqual([]);
    expect(unfinished.handled_by_others).toContainEqual(
      expect.objectContaining({ kind: 'resource_triage', resolver: 'coordinator' }),
    );
    completedReport = true;
    wrongWorkspace = true;
    expect(routeNeedsYou(view, triageDb, 'all', NOW).owner_actions).toEqual([]);
    wrongWorkspace = false;
    q.form!.details = '{"kind":"resource_triage","run_id":';
    const malformed = routeNeedsYou(view, triageDb, 'all', NOW);
    expect(malformed.owner_actions).toEqual([]);
    expect(malformed.handled_by_others).toContainEqual(
      expect.objectContaining({ kind: 'resource_triage', resolver: 'coordinator' }),
    );
    q.form!.details = JSON.stringify({
      kind: 'resource_triage',
      run_id: 'run_live',
      problem_id: 'dispatch_resources:run_live',
      observed_at: '2026-12-01T23:57:00Z',
      triage_note_seq: 42,
    });
    const stale = routeNeedsYou(view, triageDb, 'all', NOW);
    expect(stale.owner_actions).toEqual([]);
    expect(stale.handled_by_others).toContainEqual(
      expect.objectContaining({ kind: 'resource_triage', resolver: 'coordinator' }),
    );
  });

  it('fails closed from active risk records when evidence kind is misspelled or missing', () => {
    const inertDb = {
      sqlite: { prepare: () => ({ all: () => [], get: () => undefined }) },
    } as unknown as Db;
    for (const entry of [
      {
        kind: 'resource_triage',
        details: JSON.stringify({
          kind: 'resource_trige',
          problem_id: 'dispatch_resources:run_live',
        }),
        active: { ...problem('dispatch_resources', 'DKT-2'), run_id: 'run_live' },
        backup: null,
      },
      {
        kind: 'resource_triage',
        details: JSON.stringify({ problem_id: 'dispatch_resources:run_live' }),
        active: { ...problem('dispatch_resources', 'DKT-2'), run_id: 'run_live' },
        backup: null,
      },
      {
        kind: 'resource_triage',
        details: '{"kind":"resource_trige","problem_id":',
        active: { ...problem('dispatch_resources', 'DKT-2'), run_id: 'run_live' },
        backup: null,
      },
      {
        kind: 'backup_recovery',
        details: JSON.stringify({ kind: 'backup_recover', problem_id: 'backup_missed:slot' }),
        active: { ...problem('backup_missed', 'DKT-2'), id: 'backup_missed:slot', item_id: null },
        backup: { last_success_at: null, error: 'copy failed' },
      },
      {
        kind: 'backup_recovery',
        details: JSON.stringify({ problem_id: 'backup_missed:slot' }),
        active: { ...problem('backup_missed', 'DKT-2'), id: 'backup_missed:slot', item_id: null },
        backup: { last_success_at: null, error: 'copy failed' },
      },
      {
        kind: 'backup_recovery',
        details: '{"problem_id":"backup_missed:slot","kind":',
        active: { ...problem('backup_missed', 'DKT-2'), id: 'backup_missed:slot', item_id: null },
        backup: { last_success_at: null, error: 'copy failed' },
      },
    ] as const) {
      const q = question();
      q.form!.details = entry.details;
      const routed = routeNeedsYou(
        { ...empty(), for_you_now: [q], problems: [entry.active] },
        inertDb,
        'all',
        NOW,
        entry.backup,
      );
      expect(routed.owner_actions, entry.details).toEqual([]);
      expect(routed.handled_by_others, entry.details).toContainEqual(
        expect.objectContaining({ kind: entry.kind, resolver: 'coordinator' }),
      );
    }
  });

  it('keeps an unrelated owner question visible during a global backup failure', () => {
    const q = question('DKT-9');
    q.form!.details = JSON.stringify({ note: 'Choose the user-facing scope for DKT-9.' });
    const backupProblem = {
      ...problem('backup_missed', 'DKT-2'),
      id: 'backup_missed:slot',
      item_id: null,
    };
    const routed = routeNeedsYou(
      { ...empty(), for_you_now: [q], problems: [backupProblem] },
      db,
      'all',
      NOW,
      { last_success_at: null, error: 'copy failed' },
    );
    expect(routed.owner_actions).toContainEqual(
      expect.objectContaining({ id: 'ticket:DKT-9', kind: 'question', item_id: 'DKT-9' }),
    );
    expect(routed.handled_by_others).toContainEqual(
      expect.objectContaining({ id: 'problem:backup_missed:slot', resolver: 'coordinator' }),
    );
    expect(routed.handled_by_others?.some((row) => row.kind === 'backup_recovery')).toBe(false);
  });

  it('requires an independent registered coordinator diagnosis and current failed backup', () => {
    let diagnosed = true;
    let coordinatorDiagnosis = true;
    let coordinatorSession = true;
    let askingSession = 'sess_worker';
    let noteRun = 'run_coordinator';
    let registeredCoordinator = true;
    const recoveryDb = {
      sqlite: {
        prepare: (sql: string) => ({
          all: () => [],
          get: () =>
            sql.includes('FROM projects WHERE key')
              ? { coordinators: registeredCoordinator ? '["coordinator"]' : '[]' }
              : sql.includes('SELECT orchestrator, session_id FROM runs')
                ? {
                    orchestrator: JSON.stringify({
                      name: 'coordinator',
                      session_client: 'orca',
                      session_id: 'sess_co',
                    }),
                    session_id: askingSession,
                  }
                : sql.includes('FROM events e')
                  ? diagnosed
                    ? {
                        seq: 44,
                        run_id: noteRun,
                        summary:
                          'Recovery diagnosis: nightly copy failed; protection unavailable after coordinator retry.',
                        client: 'orca',
                        label: coordinatorDiagnosis ? 'coordinator' : 'asking-worker',
                        actor_kind: 'agent',
                        author_session: sessionFingerprint(
                          coordinatorSession ? 'sess_co' : 'sess_worker',
                        ),
                      }
                    : undefined
                  : undefined,
        }),
      },
    } as unknown as Db;
    const q = question();
    q.form!.options = [
      { label: 'Restore', description: 'Use last good', consequences: 'May lose recent data' },
      { label: 'Retain', description: 'Keep current data', consequences: 'No backup' },
    ];
    q.form!.details = JSON.stringify({
      kind: 'backup_recovery',
      problem_id: 'backup_missed:slot',
      diagnosis_seq: 44,
      last_good: '2026-12-01T09:00:00Z',
      failed_action: 'nightly copy',
    });
    const view = {
      ...empty(),
      for_you_now: [q],
      problems: [{ ...problem('backup_missed', 'DKT-2'), id: 'backup_missed:slot', item_id: null }],
    };
    const backup = { last_success_at: '2026-12-01T09:00:00Z', error: 'copy failed' };
    const routed = routeNeedsYou(view, recoveryDb, 'all', NOW, backup);
    expect(routed.owner_actions?.[0]?.kind).toBe('recovery');
    expect(routed.owner_actions?.[0]?.action_text).toBe(
      'Decide recovery for volume backup: last good 2026-12-01T09:00:00Z; failed action nightly copy. Choose Restore or Retain, or request further triage.',
    );
    q.run_id = null;
    const runless = routeNeedsYou(view, recoveryDb, 'all', NOW, backup);
    expect(runless.owner_actions).toEqual([]);
    expect(runless.handled_by_others).toContainEqual(
      expect.objectContaining({
        kind: 'backup_recovery',
        resolver: 'coordinator',
        reason: expect.stringContaining('recorded triage or diagnosis'),
        next_step: expect.any(String),
      }),
    );
    q.run_id = 'run_live';
    diagnosed = false;
    expect(routeNeedsYou(view, recoveryDb, 'all', NOW, backup).owner_actions).toEqual([]);
    diagnosed = true;
    coordinatorDiagnosis = false;
    expect(routeNeedsYou(view, recoveryDb, 'all', NOW, backup).owner_actions).toEqual([]);
    coordinatorDiagnosis = true;
    coordinatorSession = false;
    expect(routeNeedsYou(view, recoveryDb, 'all', NOW, backup).owner_actions).toEqual([]);
    coordinatorSession = true;
    askingSession = 'sess_co';
    const selfCoordinator = routeNeedsYou(view, recoveryDb, 'all', NOW, backup);
    expect(selfCoordinator.owner_actions).toEqual([]);
    expect(selfCoordinator.handled_by_others).toContainEqual(
      expect.objectContaining({ kind: 'backup_recovery', resolver: 'coordinator' }),
    );
    askingSession = 'sess_worker';
    noteRun = 'run_live';
    expect(routeNeedsYou(view, recoveryDb, 'all', NOW, backup).owner_actions).toEqual([]);
    noteRun = 'run_coordinator';
    registeredCoordinator = false;
    expect(routeNeedsYou(view, recoveryDb, 'all', NOW, backup).owner_actions).toEqual([]);
    registeredCoordinator = true;
    q.form!.details = '{"problem_id":"backup_missed:slot","diagnosis_seq":';
    const malformed = routeNeedsYou(view, recoveryDb, 'all', NOW, backup);
    expect(malformed.owner_actions).toEqual([]);
    expect(malformed.handled_by_others).toContainEqual(
      expect.objectContaining({ kind: 'backup_recovery', resolver: 'coordinator' }),
    );
    q.form!.details = JSON.stringify({
      kind: 'backup_recovery',
      problem_id: 'backup_missed:slot',
      diagnosis_seq: 44,
      last_good: '2026-12-01T09:00:00Z',
      failed_action: 'nightly copy',
    });
    const restored = routeNeedsYou(view, recoveryDb, 'all', NOW, { ...backup, error: null });
    expect(restored.owner_actions).toEqual([]);
    expect(restored.handled_by_others).toContainEqual(
      expect.objectContaining({ kind: 'backup_recovery', resolver: 'coordinator' }),
    );
  });

  it('routes Epic Ready review and a concrete project rule but not relayed history', () => {
    const decision = {
      id: 'dec_1',
      project: 'DKT',
      scope: { kind: 'project' as const, id: null },
      title: 'Pickup rule',
      decision_md:
        'Rule change: producers pick up within one day\nEffect: missed handoffs escalate',
      rationale_md: null,
      authority: 'agent' as const,
      author: 'agent',
      status: 'active' as const,
      supersedes_id: null,
      superseded_by_id: null,
      created_at: NOW,
      confirmed_at: null,
      provenance: 'agent' as const,
      version: 1,
    };
    const epic = {
      ...question('DKT-3'),
      item_type: 'Epic',
      form: { ...question().form!, ready_with_gaps: { gaps: ['one acceptance check'] } },
    };
    const governanceDb = {
      sqlite: {
        prepare: (sql: string) => ({
          all: (_project?: string, cursor?: number) => {
            if (sql.includes('FROM projects')) return [{ key: 'DKT' }];
            return cursor === 0
              ? [
                  {
                    cursor: 1,
                    id: decision.id,
                    project_key: decision.project,
                    decision_md: decision.decision_md,
                    building_ticket_id: null,
                    build_kind: null,
                  },
                ]
              : [];
          },
        }),
      },
    } as unknown as Db;
    const routed = routeNeedsYou(
      {
        ...empty(),
        for_you_now: [epic],
        project_decisions: [decision, { ...decision, id: 'dec_2', provenance: 'relayed' }],
      },
      governanceDb,
      'all',
      NOW,
    );
    expect(routed.owner_actions?.map((a) => a.action_text)).toEqual([
      'Approve DKT-3 Epic Ready with gaps one acceptance check, or send it back.',
      'Approve DKT rule producers pick up within one day (effect: missed handoffs escalate), or send it back.',
    ]);
    expect(routed.handled_by_others).toEqual([]);
  });

  it('routes a changed Workflow proposal with a bounded summary and exact target', () => {
    const workflowDb = {
      sqlite: {
        prepare: (sql: string) => ({
          all: () =>
            sql.includes('FROM agent_file_proposals')
              ? [
                  {
                    id: 'afp_1',
                    project_key: 'DKT',
                    file_key: 'workflow',
                    content: 'Rule: approve\n',
                    reason: 'Review changes',
                    created_at: NOW,
                  },
                ]
              : sql.includes('FROM project_workflows')
                ? [{ id: 'wf_1', project_key: 'DKT', version_no: 1, content_md: 'Rule: defer\n' }]
                : [],
        }),
      },
    } as unknown as Db;
    const routed = routeNeedsYou(empty(), workflowDb, 'all', NOW);
    expect(routed.owner_actions?.[0]?.kind).toBe('governance');
    expect(routed.owner_actions?.[0]?.action_text).toContain(
      'Review DKT Workflow notes: Review changes · 1 line added, 1 line removed · +2 chars.',
    );
    expect(routed.owner_actions?.[0]?.target).toBe('/agent-files?project=DKT&file=workflow#afp_1');
  });
});
