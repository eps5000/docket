import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DOCKET_DEFAULT,
  ITEM_TYPES,
  WORKFLOW_FACT_NAMES,
  type WorkflowFactName,
  type NextActionRule,
  type NextOwner,
} from '@docket/shared';
import * as engine from '../../src/domain/workflow/engine.js';
import { type FactSet } from '../../src/domain/workflow/facts.js';
import { requireItem } from '../../src/domain/model.js';
import { reconcileWorkflowBatch } from '../../src/jobs/workflow-reconcile.js';
import { startHarness, expectOk, type ContractHarness } from '../contract/harness.js';

function facts(...names: WorkflowFactName[]): FactSet {
  return Object.fromEntries(
    WORKFLOW_FACT_NAMES.map((name) => [name, names.includes(name)]),
  ) as FactSet;
}

describe('DKT-560 actionable next steps', () => {
  let h: ContractHarness, epic: string, ticket: string;
  beforeEach(async () => {
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning,build,release' } });
    async function create(args: Record<string, unknown>) {
      return (
        expectOk(
          await h.call('create_item', { project: 'RCP', title: 'Next step fixture', ...args }),
        ).structured.item as { id: string }
      ).id;
    }
    epic = await create({ type: 'Epic', status: 'planning' });
    ticket = await create({
      type: 'Implementation',
      status: 'planning',
      epic,
      shared: 'none',
      outcome_md: 'Build it',
      acceptance: ['It works'],
    });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await h.close();
  });
  function state(id: string, ...names: WorkflowFactName[]) {
    const { db, clock } = h.server.runtime;
    return engine.evaluate(db, id, clock().toISOString(), {
      snapshot: {
        item: requireItem(db, id),
        facts: facts(...names),
        owner_waits: 0,
        unplaced_review_count: 0,
        first_declared_review: null,
        problems: 0,
        pr_fact_source: 'unknown',
      },
    });
  }
  it('routes a Ready ticket without a parent lead to a claim the producer can make', async () => {
    const next = state(ticket, 'epic_build_open', 'known_gaps_cleared');
    expect(next.status).toBe('ready');
    expect(next.next_owner).toBe('producer');
    expect(next.next_action).toContain(`claim ${epic}`);
    expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }));
    expect(state(ticket, 'epic_build_open', 'known_gaps_cleared').next_owner).toBe('implementer');
  });
  it('gives current gaps to the planner before asking the verifier again', () => {
    const { db, clock } = h.server.runtime;
    db.sqlite
      .prepare(
        "INSERT INTO readiness_results(id,item_id,result,label,client,item_version,note_item_id,note_event_seq,created_at,updated_at) VALUES('gap',?,'gaps','checker','client',1,?,999999,?,?)",
      )
      .run(ticket, epic, clock().toISOString(), clock().toISOString());
    const next = state(epic, 'approval_current', 'all_tickets_shaped');
    expect(next.next_owner).toBe('planner');
    expect(next.next_action).toMatch(/gaps/i);
    expect(next.next_action).toContain(ticket);
  });
  it('names the child needing an estimate or a shared declaration', () => {
    const sql = h.server.runtime.db.sqlite;
    sql.prepare('UPDATE items SET estimate=NULL,estimate_gate=1 WHERE id=?').run(ticket);
    const next = state(epic, 'approval_current', 'verifier_pass_current');
    expect(next.next_owner).toBe('planner');
    expect(next.next_action).toContain(ticket);
    expect(next.next_action).toMatch(/estimate/i);
    sql.prepare('UPDATE items SET shared_none_at=NULL,estimate_gate=0 WHERE id=?').run(ticket);
    const declaration = state(epic, 'approval_current');
    expect(declaration.next_owner).toBe('planner');
    expect(declaration.next_action).toContain(`declare_shared_changes ${ticket}`);
  });
  it('distinguishes missing checks from missing evidence after merge', () => {
    const { db, clock } = h.server.runtime;
    const merged = () => state(ticket, 'pr_merged', 'reached_review_env');
    expect(merged().next_owner).toBe('implementer');
    expect(merged().next_action).toMatch(/add.*check/i);
    db.sqlite
      .prepare(
        "INSERT INTO agent_checks(id,item_id,position,text,state,added_by,created_at,updated_at) VALUES('check',?,0,'Smoke test','pass','worker',?,?)",
      )
      .run(ticket, clock().toISOString(), clock().toISOString());
    expect(merged().next_action).toMatch(/evidence.*Smoke test/i);
  });
  it.each(['small', 'large'])(
    'omits impossible declarations in %s epic context',
    async (budget) => {
      const context = expectOk(await h.call('get_context', { id: epic, budget }));
      expect(context.text).not.toContain('declare_shared_changes ' + epic);
      expect(JSON.stringify(context.structured)).not.toContain('declare_shared_changes ' + epic);
    },
  );
  it('records a skipped move once across periodic scans', () => {
    const runtime = h.server.runtime;
    const evaluate = engine.evaluate;
    vi.spyOn(engine, 'evaluate').mockImplementation((db, id, ...rest) => {
      if (id === ticket) throw new Error('malformed');
      return evaluate(db, id, ...rest);
    });
    for (let i = 0; i < 2; i++) reconcileWorkflowBatch(runtime, { after: epic, limit: 25 });
    const notes = runtime.db.sqlite
      .prepare("SELECT summary FROM events WHERE item_id=? AND type='producer_note.added'")
      .all(ticket);
    expect(notes).toEqual([
      { summary: expect.stringMatching(/Producer:.*unexpected_error.*retry/i) },
    ]);
  });
});

// One witness per action branch, independent of the number of gate facts.
// The actor and action are reviewed together with the prerequisite that permits it.
type Witness = [NextOwner, string, ...WorkflowFactName[]];
const clear: WorkflowFactName[] = [
  'epic_past_planning',
  'all_build_tickets_done',
  'open_bugs_none',
  'midflight_reasons_set',
  'release_unsettled_none',
  'release_review_checklist_complete',
];
const build: WorkflowFactName[] = ['epic_build_open', 'known_gaps_cleared'];
const delivery: Witness[] = [
  ['owner', 'Review the planned checkpoint', 'open_current_packet'],
  ['implementer', 'Record RED', 'pr_merged', 'bug_regression_incomplete'],
  ['implementer', 'Confirm', 'pr_merged', 'agent_checks_evidenced'],
  ['implementer', 'Review and merge', 'pr_open'],
  ['implementer', 'Resolve the named wait', 'run_parked'],
  ['implementer', 'Build and verify', 'lead_active'],
];
const witnesses: Record<'epic' | 'ticket' | 'release' | 'standalone', Witness[]> = {
  epic: [
    ['owner', 'Answer the open owner question', 'item_canceled', 'owner_question_open'],
    ['producer', 'Resolve pending cleanup', 'item_canceled', 'terminal_cleanup_pending'],
    [
      'owner',
      'Answer the open owner question',
      'grandfathered',
      'owner_question_open',
      'item_done',
    ],
    [
      'producer',
      'Record the postmortem',
      ...clear,
      'no_undecided_human_review',
      'release_checklist_complete',
    ],
    [
      'implementer',
      'Fix the owner review findings',
      'epic_past_planning',
      'owner_bug_findings_open',
    ],
    ['producer', 'Re-walk', 'epic_past_planning', 'owner_bug_findings_since_packet'],
    ['owner', 'Review the failed-check addendum', ...clear, 'legacy_consent_pending'],
    ['owner', 'Test and accept', ...clear, 'release_packet_sent'],
    ['producer', 'Check integrated journeys', ...clear, 'checkpoint_named'],
    ['producer', 'For DKT-1, finish', ...clear],
    ['implementer', 'Complete the Build tickets', 'epic_past_planning', 'any_build_ticket_claimed'],
    ['implementer', 'Claim an available Build ticket', 'approval_current', 'verifier_pass_current'],
    [
      'owner',
      'Review the existing planning verification',
      'legacy_planning_cohort',
      'verifier_pass_current',
    ],
    ['verifier', 'Verify every Build ticket', 'all_tickets_shaped', 'approval_current'],
    ['planner', 'Write and shape', 'approval_current'],
    ['owner', 'Approve the current spec', 'planning_set_submitted'],
    ['planner', 'Resolve questions', 'owner_outcomes_confirmed'],
    ['planner', 'Confirm outcomes', 'lead_claimed'],
    ['producer', 'Claim DKT-1', 'planning_requested'],
    ['owner', 'Start planning'],
  ],
  release: [
    ['producer', 'Record the postmortem', 'item_done'],
    ['owner', 'Review the Release packet', 'release_ticket_review'],
    ['producer', 'Complete Release checks', 'release_ticket_progress'],
    ['producer', 'Claim and complete'],
  ],
  ticket: [
    ...delivery,
    ['planner', 'Set the build', ...build, 'estimate_missing'],
    ['implementer', 'Wait for', ...build, 'blocker_open'],
    ['implementer', 'Claim and build', ...build],
    ['owner', 'Decide whether', 'added_mid_flight', 'scope_failed'],
    [
      'verifier',
      'Recheck readiness',
      'added_mid_flight',
      'ticket_shaped',
      'scope_passed',
      'readiness_recorded',
    ],
    ['verifier', 'Check readiness', 'added_mid_flight', 'ticket_shaped', 'scope_passed'],
    ['verifier', 'Check DKT-1 against', 'added_mid_flight', 'ticket_shaped'],
    ['producer', 'Write up and classify', 'added_mid_flight'],
    ['planner', 'Wait for the epic', 'ticket_shaped'],
    ['planner', 'Write the outcome'],
  ],
  standalone: [
    ...delivery,
    ['implementer', 'Wait for', 'standalone_ready', 'blocker_open'],
    ['implementer', 'Claim and build', 'standalone_ready'],
    ['producer', 'Write up and classify', 'ticket_inbox'],
    ['planner', 'Write the outcome'],
  ],
};
function leaves(rule: NextActionRule): string[] {
  if (!rule) return [];
  if (typeof rule === 'string') return [rule];
  return 'if' in rule ? [...leaves(rule.then), ...leaves(rule.else)] : [rule.text];
}
for (const type of ITEM_TYPES) {
  const tables =
    type === 'Epic'
      ? (['epic'] as const)
      : type === 'Release'
        ? (['release'] as const)
        : (['ticket', 'standalone'] as const);
  for (const table of tables)
    it(`walks every named ${table} action for ${type}`, () => {
      const steps = DOCKET_DEFAULT[table];
      const remaining = steps.flatMap((step) =>
        leaves(step.next_action).map((text) => ({ step, text })),
      );
      for (const [actor, prefix, ...names] of witnesses[table]) {
        const index = remaining.findIndex(({ text }) =>
          text.replaceAll('{id}', 'DKT-1').startsWith(prefix),
        );
        expect(index, prefix).toBeGreaterThanOrEqual(0);
        const { step } = remaining.splice(index, 1)[0]!;
        const next = engine.evaluateFacts('DKT-1', type, step.status, facts(...names), {
          epic: table === 'ticket',
        });
        expect(next, prefix).toMatchObject({
          status: step.status,
          substatus: step.substatus,
          next_owner: actor,
        });
        expect(next.next_action?.startsWith(prefix), prefix).toBe(true);
        expect(next.next_action).not.toMatch(/\{id\}|\{blocking\}|declare_shared_changes DKT-1/);
      }
      expect(remaining).toEqual([]);
    });
}
