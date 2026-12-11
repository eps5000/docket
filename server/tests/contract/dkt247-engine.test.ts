import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FACT_NAMES, type FactName } from '@docket/shared';
import { computeFacts } from '../../src/domain/workflow/facts.js';
import { evaluate, evaluateFacts } from '../../src/domain/workflow/engine.js';
import { applyTransitions } from '../../src/domain/workflow/transitions.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

function facts(...trueFacts: FactName[]) {
  return Object.fromEntries(FACT_NAMES.map((name) => [name, trueFacts.includes(name)])) as Record<
    FactName,
    boolean
  >;
}

const releaseReady: FactName[] = [
  'all_build_tickets_done',
  'open_bugs_none',
  'midflight_reasons_set',
  'release_unsettled_none',
  'release_review_checklist_complete',
  'release_checklist_complete',
];

const epicCases: { step: string; status: string; owner: string | null; facts: FactName[] }[] = [
  { step: 'idea', status: 'inbox', owner: 'owner', facts: [] },
  { step: 'requested', status: 'planning', owner: 'producer', facts: ['planning_requested'] },
  { step: 'clarify', status: 'planning', owner: 'planner', facts: ['lead_claimed'] },
  { step: 'shaping', status: 'planning', owner: 'planner', facts: ['owner_outcomes_confirmed'] },
  {
    step: 'awaiting_approval',
    status: 'planning',
    owner: 'owner',
    facts: ['planning_set_submitted'],
  },
  { step: 'breakdown', status: 'planning', owner: 'planner', facts: ['approval_current'] },
  {
    step: 'verify',
    status: 'planning',
    owner: 'verifier',
    facts: ['approval_current', 'all_tickets_shaped'],
  },
  {
    step: 'approved',
    status: 'ready',
    owner: 'implementer',
    facts: ['approval_current', 'verifier_pass_current'],
  },
  {
    step: 'building',
    status: 'progress',
    owner: 'implementer',
    facts: ['approval_current', 'verifier_pass_current', 'any_build_ticket_claimed'],
  },
  {
    step: 'release_checks',
    status: 'progress',
    owner: 'producer',
    facts: ['approval_current', 'verifier_pass_current', ...releaseReady],
  },
  {
    step: 'owner_review',
    status: 'review',
    owner: 'owner',
    facts: ['approval_current', 'verifier_pass_current', 'release_packet_sent', ...releaseReady],
  },
  {
    step: 'fixing_findings',
    status: 'review',
    owner: 'implementer',
    facts: ['approval_current', 'verifier_pass_current', 'owner_bug_findings_open'],
  },
  {
    step: 'promoting',
    status: 'review',
    owner: 'promote_runner',
    facts: ['approval_current', 'verifier_pass_current', 'owner_accepted', ...releaseReady],
  },
  {
    step: 'promote_failed',
    status: 'review',
    owner: 'producer',
    facts: ['approval_current', 'verifier_pass_current', 'promote_failed', ...releaseReady],
  },
  {
    step: 'postmortem_pending',
    status: 'done',
    owner: 'producer',
    facts: [
      'approval_current',
      'verifier_pass_current',
      'smoke_passed',
      'open_bugs_none',
      'midflight_reasons_set',
      ...releaseReady,
    ],
  },
  {
    step: 'released',
    status: 'done',
    owner: null,
    facts: [
      'approval_current',
      'verifier_pass_current',
      'smoke_passed',
      'open_bugs_none',
      'midflight_reasons_set',
      'postmortem_recorded',
      'resources_cleared',
      ...releaseReady,
    ],
  },
  { step: 'canceled', status: 'canceled', owner: null, facts: ['item_canceled'] },
];

const ticketCases: { step: string; status: string; owner: string | null; facts: FactName[] }[] = [
  { step: 'drafting', status: 'planning', owner: 'planner', facts: [] },
  { step: 'shaped', status: 'planning', owner: 'planner', facts: ['ticket_shaped'] },
  { step: 'triage', status: 'inbox', owner: 'producer', facts: ['added_mid_flight'] },
  {
    step: 'scope_check',
    status: 'planning',
    owner: 'verifier',
    facts: ['added_mid_flight', 'ticket_shaped'],
  },
  {
    step: 'readiness_check',
    status: 'planning',
    owner: 'verifier',
    facts: ['added_mid_flight', 'ticket_shaped', 'scope_passed'],
  },
  {
    step: 'owner_scope_decision',
    status: 'planning',
    owner: 'owner',
    facts: ['added_mid_flight', 'scope_failed'],
  },
  {
    step: 'claimable',
    status: 'ready',
    owner: 'implementer',
    facts: ['epic_build_open', 'known_gaps_cleared'],
  },
  {
    step: 'waiting_on_dependency',
    status: 'ready',
    owner: 'producer',
    facts: ['epic_build_open', 'known_gaps_cleared', 'blocker_open'],
  },
  { step: 'working', status: 'progress', owner: 'implementer', facts: ['lead_active'] },
  { step: 'parked', status: 'progress', owner: 'implementer', facts: ['run_parked'] },
  { step: 'in_merge', status: 'progress', owner: 'implementer', facts: ['pr_open'] },
  { step: 'reaching_review_env', status: 'progress', owner: 'implementer', facts: ['pr_merged'] },
  {
    step: 'checkpoint',
    status: 'review',
    owner: 'owner',
    facts: ['reached_review_env', 'pr_merged', 'checkpoint_named'],
  },
  {
    step: 'delivered',
    status: 'done',
    owner: null,
    facts: ['reached_review_env', 'agent_checks_evidenced', 'no_undecided_human_review'],
  },
  { step: 'canceled', status: 'canceled', owner: null, facts: ['item_canceled'] },
];

describe('DKT-247 read-only workflow engine', () => {
  it('emits Production smoke for the GF-539 release-check facts and clears it after smoke', () => {
    const pending = evaluateFacts(
      'GF-539',
      'Epic',
      'progress',
      facts('grandfathered', ...releaseReady),
    );
    expect(pending.substatus).toBe('release_checks');
    expect(pending.pending_steps).toEqual([
      expect.objectContaining({
        kind: 'production_smoke',
        label: 'Production smoke',
        actor: 'producer',
        satisfied_by: expect.stringMatching(/merged commit.*deployed version/i),
      }),
    ]);

    const packetPath = evaluateFacts(
      'GF-539',
      'Epic',
      'progress',
      facts('grandfathered', 'checkpoint_named', ...releaseReady),
    );
    expect(packetPath.substatus).toBe('release_checks');
    expect(packetPath.pending_steps).toEqual([]);

    const advanced = evaluateFacts(
      'GF-539',
      'Epic',
      'progress',
      facts('grandfathered', 'smoke_passed', ...releaseReady),
    );
    expect(advanced.substatus).toBe('postmortem_pending');
    expect(advanced.pending_steps).toEqual([]);
  });

  it('does not request Production smoke again when other release checks remain after smoke', () => {
    const incompleteChecklist = releaseReady.filter(
      (fact) => fact !== 'release_checklist_complete',
    );
    const state = evaluateFacts(
      'GF-539',
      'Epic',
      'progress',
      facts('grandfathered', 'smoke_passed', ...incompleteChecklist),
    );
    expect(state.substatus).toBe('release_checks');
    expect(state.pending_steps).toEqual([]);
    expect(state.next_action).toMatch(/finish the remaining release checks/i);
  });

  it.each(epicCases)('evaluates epic $step', ({ step, status, owner, facts: enabled }) => {
    const state = evaluateFacts('RCP-1', 'Epic', 'inbox', facts(...enabled));
    expect([state.status, state.substatus, state.next_owner]).toEqual([status, step, owner]);
    expect(state.next_action === null).toBe(owner === null);
  });

  it.each(ticketCases)(
    'evaluates Build ticket $step',
    ({ step, status, owner, facts: enabled }) => {
      const state = evaluateFacts('RCP-2', 'Implementation', 'planning', facts(...enabled), {
        epic: true,
        dynamic_owner: owner as
          'owner' | 'producer' | 'planner' | 'verifier' | 'implementer' | null,
      });
      expect([state.status, state.substatus, state.next_owner]).toEqual([status, step, owner]);
      expect(state.next_action === null).toBe(owner === null);
    },
  );

  it('keeps a grandfathered in-progress epic in Build despite missing new planning facts', () => {
    const state = evaluateFacts('RCP-1', 'Epic', 'progress', facts('grandfathered'));
    expect([state.status, state.substatus]).toEqual(['progress', 'building']);
  });

  it('keeps a Planning epic in verification when a historical child claim predates the exit', () => {
    const state = evaluateFacts(
      'RCP-1',
      'Epic',
      'planning',
      facts('approval_current', 'all_tickets_shaped', 'any_build_ticket_claimed'),
    );
    expect([state.status, state.substatus]).toEqual(['planning', 'verify']);
  });

  it('does not advance a shaped Build ticket with unapproved known gaps', () => {
    const state = evaluateFacts(
      'RCP-2',
      'Implementation',
      'planning',
      facts('ticket_shaped', 'epic_build_open'),
      { epic: true },
    );
    expect([state.status, state.substatus]).toEqual(['planning', 'shaped']);
  });

  it('keeps a legacy-cohort Planning epic in verification without inventing approval', () => {
    const state = evaluateFacts(
      'GF-215',
      'Epic',
      'planning',
      facts('legacy_planning_cohort', 'all_tickets_shaped', 'any_build_ticket_claimed'),
    );
    expect([state.status, state.substatus]).toEqual(['planning', 'verify']);
  });

  it('does not let a historical packet skip the Planning exit', () => {
    const state = evaluateFacts(
      'RCP-1',
      'Epic',
      'planning',
      facts('approval_current', 'all_tickets_shaped', 'release_packet_sent'),
    );
    expect([state.status, state.substatus]).toEqual(['planning', 'verify']);
  });

  it('keeps an already started epic in Build while its planning approval is being refreshed', () => {
    const state = evaluateFacts(
      'RCP-1',
      'Epic',
      'progress',
      facts('epic_past_planning', 'any_build_ticket_claimed'),
    );
    expect([state.status, state.substatus]).toEqual(['progress', 'building']);
  });

  it('keeps a grandfathered Ready epic Ready until a Build ticket is claimed', () => {
    const ready = evaluateFacts('RCP-1', 'Epic', 'ready', facts('grandfathered'));
    expect([ready.status, ready.substatus]).toEqual(['ready', 'approved']);
    const building = evaluateFacts(
      'RCP-1',
      'Epic',
      'ready',
      facts('grandfathered', 'any_build_ticket_claimed'),
    );
    expect([building.status, building.substatus]).toEqual(['progress', 'building']);
  });

  it('does not advance a real grandfathered Ready epic on a read alone', async () => {
    const epic = (
      expectOk(
        await h.call('create_item', { project: 'RCP', type: 'Epic', title: 'Go-live Ready' }),
      ).structured.item as { id: string }
    ).id;
    const db = h.server.runtime.db;
    const now = h.server.runtime.clock().toISOString();
    db.sqlite.prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)').run(epic);
    db.sqlite.prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(epic);
    const before = evaluate(db, epic, now, { config: h.server.runtime.config });
    expect([before.status, before.substatus]).toEqual(['ready', 'approved']);
    const ticket = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          epic,
          type: 'Implementation',
          title: 'Build work',
          outcome_md: 'One bounded result.',
          acceptance: ['The result works.'],
          shared: 'none',
        }),
      ).structured.item as { id: string }
    ).id;
    db.sqlite
      .prepare(
        "INSERT INTO runs (id, item_id, client, session_id, is_lead, state, last_signal_at, last_signal_kind, created_at, updated_at) VALUES ('run_golive_build', ?, 'codex', 'session_golive', 1, 'open', ?, 'report', ?, ?)",
      )
      .run(ticket, now, now, now);
    const after = evaluate(db, epic, now, { config: h.server.runtime.config });
    expect([after.status, after.substatus]).toEqual(['progress', 'building']);
  });

  it('marks only epics recorded as Ready or later at go-live as grandfathered', async () => {
    const id = (
      expectOk(
        await h.call('create_item', { project: 'RCP', type: 'Epic', title: 'Existing epic' }),
      ).structured.item as { id: string }
    ).id;
    const sql = h.server.runtime.db.sqlite;
    const seq = (sql.prepare('SELECT max(seq) AS n FROM events').get() as { n: number }).n;
    sql.prepare("UPDATE workflow_meta SET value = ? WHERE key = 'golive_seq'").run(String(seq));
    sql.prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)').run(id);
    sql.prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(id);
    expect(
      computeFacts(h.server.runtime.db, id, h.server.runtime.clock().toISOString()).grandfathered,
    ).toBe(true);
    expect(
      evaluate(h.server.runtime.db, id, h.server.runtime.clock().toISOString()).substatus,
    ).toBe('building');
    sql.prepare('DELETE FROM items WHERE id = ?').run(id);
    expect(
      sql.prepare('SELECT 1 FROM workflow_grandfathered WHERE epic_id = ?').get(id),
    ).toBeUndefined();
  });

  it('evaluates one real item and includes the definition identity', async () => {
    const id = (
      expectOk(
        await h.call('create_item', { project: 'RCP', type: 'Epic', title: 'Workflow fixture' }),
      ).structured.item as { id: string }
    ).id;
    const state = evaluate(h.server.runtime.db, id, h.server.runtime.clock().toISOString(), {
      config: h.server.runtime.config,
    });
    expect(state.definition).toEqual({ id: 'docket-default', version: 18 });
    expect(state.token).toMatch(new RegExp(`^ws1\\.18\\.${id}\\.\\d+$`));
    expect(state.substatus).toBe('idea');
  });

  it('keeps a lead-less legacy epic in Planning clarify without approval rows', async () => {
    const id = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'Lead-less legacy Planning',
          status: 'planning',
        }),
      ).structured.item as { id: string }
    ).id;
    const db = h.server.runtime.db;
    db.sqlite.prepare('INSERT INTO planning_approval_legacy_epics (epic_id) VALUES (?)').run(id);
    expect(
      computeFacts(db, id, h.server.runtime.clock().toISOString(), {
        config: h.server.runtime.config,
      }).approval_current,
    ).toBe(false);
    const state = evaluate(db, id, h.server.runtime.clock().toISOString(), {
      config: h.server.runtime.config,
    });
    expect([state.status, state.substatus]).toEqual(['planning', 'clarify']);
  });

  it('never writes Planning to Inbox when reconciling an unapproved legacy epic', async () => {
    const id = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'Legacy Planning reconciliation',
          status: 'planning',
        }),
      ).structured.item as { id: string }
    ).id;
    const db = h.server.runtime.db;
    db.sqlite.prepare('INSERT INTO planning_approval_legacy_epics (epic_id) VALUES (?)').run(id);
    h.server.runtime.write.run(
      { actor: OWNER_ACTOR, operation: 'reconcile lead-less legacy epic', args: {} },
      (w) => {
        const seq = w.event({
          type: 'note.added',
          summary: 'Reconcile legacy Planning',
          item_id: id,
          project_key: 'RCP',
        });
        expect(
          applyTransitions(w, [id], { event_seq: seq }, w.now, h.server.runtime.config).moved,
        ).toEqual([]);
      },
    );
    expect(db.sqlite.prepare('SELECT status FROM items WHERE id = ?').get(id)).toEqual({
      status: 'planning',
    });
    expect(
      db.sqlite
        .prepare(
          "SELECT count(*) AS n FROM events WHERE item_id = ? AND type = 'item.status_changed' AND summary LIKE '%planning to inbox%'",
        )
        .get(id),
    ).toEqual({ n: 0 });
  });

  it('routes a parked ticket to the named person or coordinator', async () => {
    const id = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Implementation',
          title: 'Parked workflow',
        }),
      ).structured.item as { id: string }
    ).id;
    const db = h.server.runtime.db;
    const now = h.server.runtime.clock().toISOString();
    db.sqlite.prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(id);
    db.sqlite
      .prepare(
        "INSERT INTO runs (id, item_id, client, session_id, is_lead, state, waiting_on, last_signal_at, last_signal_kind, created_at, updated_at) VALUES ('run_dyn_park', ?, 'codex', 'session_dyn', 1, 'parked', ?, ?, 'report', ?, ?)",
      )
      .run(id, JSON.stringify({ person: true }), now, now, now);
    expect(evaluate(db, id, now, { config: h.server.runtime.config }).next_owner).toBe('owner');
    db.sqlite
      .prepare("UPDATE runs SET waiting_on = ? WHERE id = 'run_dyn_park'")
      .run(JSON.stringify({ orchestrator: true }));
    expect(evaluate(db, id, now, { config: h.server.runtime.config }).next_owner).toBe(
      'coordinator',
    );
  });

  it('follows the epic owner and the first open blocker owner', async () => {
    const epic = (
      expectOk(
        await h.call('create_item', { project: 'RCP', type: 'Epic', title: 'Parent workflow' }),
      ).structured.item as { id: string }
    ).id;
    const db = h.server.runtime.db;
    const now = h.server.runtime.clock().toISOString();
    db.sqlite.prepare("UPDATE items SET status = 'planning' WHERE id = ?").run(epic);
    db.sqlite.prepare('INSERT INTO planning_approval_legacy_epics (epic_id) VALUES (?)').run(epic);
    const shaped = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          epic,
          type: 'Implementation',
          title: 'Shaped child',
          outcome_md: 'One result.',
          acceptance: ['It works.'],
          shared: 'none',
        }),
      ).structured.item as { id: string }
    ).id;
    const before = evaluate(db, shaped, now, { config: h.server.runtime.config });
    expect([before.substatus, before.next_owner]).toEqual(['shaped', 'planner']);
    const blocker = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Implementation',
          title: 'Unshaped blocker',
        }),
      ).structured.item as { id: string }
    ).id;
    db.sqlite.prepare("UPDATE items SET status = 'ready' WHERE id IN (?, ?)").run(epic, shaped);
    db.sqlite
      .prepare(
        "INSERT INTO links (id, from_id, to_id, type, created_by, created_at, updated_at) VALUES ('lnk_dyn_block', ?, ?, 'blocks', 'test', ?, ?)",
      )
      .run(blocker, shaped, now, now);
    const waiting = evaluate(db, shaped, now, { config: h.server.runtime.config });
    expect([waiting.substatus, waiting.next_owner]).toEqual(['waiting_on_dependency', 'producer']);
  });

  it('uses indexed item and event reads while evaluating an item', async () => {
    const db = h.server.runtime.db.sqlite;
    const original = db.prepare.bind(db);
    const details: string[] = [];
    const spy = vi.spyOn(db, 'prepare').mockImplementation((query: string) => {
      const statement = original(query);
      if (!/^\s*(SELECT|WITH)\b/i.test(query)) return statement;
      return new Proxy(statement, {
        get(target, property) {
          if (!['get', 'all', 'iterate'].includes(String(property)))
            return Reflect.get(target, property);
          return (...args: unknown[]) => {
            const explain = original(`EXPLAIN QUERY PLAN ${query}`);
            details.push(
              ...(Reflect.apply(explain.all, explain, args) as { detail: string }[]).map(
                (row) => row.detail,
              ),
            );
            return Reflect.apply(
              Reflect.get(target, property) as (...args: unknown[]) => unknown,
              target,
              args,
            );
          };
        },
      }) as typeof statement;
    });
    try {
      evaluate(h.server.runtime.db, 'RCP-1', h.server.runtime.clock().toISOString(), {
        config: h.server.runtime.config,
      });
      evaluate(h.server.runtime.db, 'RCP-14', h.server.runtime.clock().toISOString(), {
        config: h.server.runtime.config,
      });
      if (process.env.DOCKET_ENGINE_PLAN_FAULT === '1') {
        db.prepare('SELECT id FROM items').all();
        db.prepare('SELECT seq FROM events').all();
      }
    } finally {
      spy.mockRestore();
    }
    expect(details.length).toBeGreaterThan(0);
    if (process.env.DOCKET_ENGINE_PLAN === '1')
      for (const detail of [...new Set(details)])
        console.info(`engine EXPLAIN QUERY PLAN: ${detail}`);
    expect(details.filter((detail) => /\bSCAN (?:items|events|i|e)\b/i.test(detail))).toEqual([]);
  });
});
