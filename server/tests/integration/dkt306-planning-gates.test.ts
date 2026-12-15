/**
 * Only questions needed now hold planning (DKT-654, epic DKT-306; FR-005,
 * FR-025): planning goes on with a question that can wait, outcomes aren't put
 * to the owner while a needed one is open, a question that waits for "later"
 * is tied to a ticket or answered before the epic becomes Ready, and Docket's
 * own questions (known gaps, scope) are found among several open ones. All
 * content is synthetic.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  GAP_APPROVE_OPTION,
  GAP_KEEP_OPTION,
  SCOPE_REASONS,
  type ScopeReason,
} from '@docket/shared';
import type { In } from '../../src/domain/contracts.js';
import { planningStepsOf } from '../../src/domain/epic-planning.js';
import { approveGaps, gapsOf, GapsRefusal } from '../../src/domain/epic-readiness.js';
import { requireItem } from '../../src/domain/model.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import {
  openScopeQuestion,
  withdrawScopeQuestionAfterPass,
} from '../../src/domain/workflow/scope.js';
import { OWNER_ACTOR, type Actor } from '../../src/domain/write.js';
import { askForm } from '../helpers.js';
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

let d: Domain;
let planner: Actor;
afterEach(() => d.cleanup());

const create = (input: Record<string, unknown>) =>
  d.write(planner, (w, s) =>
    s.items.create(w, {
      project: 'TST',
      status: 'planning',
      outcome_md: 'Synthetic outcome.',
      acceptance: ['Synthetic criterion'],
      ...input,
    } as never),
  ).id;
const claim = (id: string, actor: Actor) => {
  const { run_id } = d.write(actor, (w, s) =>
    s.runs.claim(w, { id, agent_label: actor.label } as In<'claim_lead'>),
  );
  return { ...actor, run_id };
};
const ask = (by: Actor, id: string, text: string, more: Record<string, unknown> = {}) =>
  (
    d.write(by, (w, s) =>
      s.messages.askOwner(w, {
        id,
        ...askForm(text),
        reach: requireItem(d.server.runtime.db, id).type === 'Epic' ? 'epic' : 'ticket',
        ...(by.run_id ? { run_id: by.run_id } : {}),
        ...more,
      }),
    ) as { question_id: string }
  ).question_id;
const outcomes = (by: Actor, id: string) => ({
  ...askForm('Do these outcomes say what you want?'),
  id,
  run_id: by.run_id!,
  reach: 'epic' as const,
  options: [
    {
      label: 'Confirm outcomes',
      description: 'Plan against these outcomes.',
      consequences: 'Planning goes on.',
      recommended: true,
    },
    { label: 'Request changes', description: 'Change them.', consequences: 'Planning waits.' },
  ],
  form: { kind: 'confirm_outcomes' as const, outcomes: 'Plan a synthetic week.' },
});
const answer = (question_id: string, option = 'Per serving') =>
  d.write(OWNER_ACTOR, (w, s) =>
    s.questions.answer(w, {
      question_id,
      expected_version: d.row<{ revision: number }>(
        'SELECT revision FROM questions WHERE id = ?',
        question_id,
      ).revision,
      option,
    }),
  );
const count = (id: string) =>
  d.row<{ n: number }>('SELECT count(*) AS n FROM questions WHERE item_id = ?', id).n;

/** A Planning epic with two tickets, claimed by its planner. */
function planningEpic(several: 'on' | 'off' = 'on') {
  d = startDomain({ seed: false, env: { DOCKET_SEVERAL_QUESTIONS: several } });
  addProject(d, 'TST');
  planner = d.agent('codex', { label: 'planner' });
  const epic = create({ type: 'Epic', title: 'Synthetic pantry' });
  readyRelease(d, epic);
  const tickets = ['Shelf', 'Label'].map((n) =>
    create({ type: 'Implementation', title: `${n} synthetic step`, epic }),
  );
  declareNone(d, ...tickets);
  planner = claim(epic, planner);
  return { epic, tickets };
}

describe('planning with a question that can wait', () => {
  it('goes on: the question holds no planning step and the planner acts next', () => {
    const { epic, tickets } = planningEpic();
    ask(planner, epic, 'Which shelf comes first?', { can_wait: tickets[1] });
    ask(planner, epic, 'Which label size fits?', { can_wait: 'later' });
    const steps = planningStepsOf(d.server.runtime.db, requireItem(d.server.runtime.db, epic));
    expect(steps[0]).toMatchObject({ key: 'clarified_spec' });
    expect(steps[0]!.state).not.toBe('blocked');
    expect(steps[0]!.evidence).not.toContain('open owner question');
    const state = evaluate(d.server.runtime.db, epic, d.clock.now().toISOString(), {
      config: d.server.runtime.config,
    });
    expect(state.next_owner).toBe('planner');
  });

  it('puts outcomes to the owner while only a waiting question is open', () => {
    const { epic, tickets } = planningEpic();
    ask(planner, epic, 'Which shelf comes first?', { can_wait: tickets[1] });
    d.write(planner, (w, s) => s.messages.askOwner(w, outcomes(planner, epic)));
  });

  it('does not put outcomes to the owner while a needed question is open', () => {
    const { epic } = planningEpic();
    const needed = ask(planner, epic, 'Which shelf comes first?');
    const refusal = d.fails(
      planner,
      (w, s) => s.messages.askOwner(w, outcomes(planner, epic)),
      'validation',
    );
    expect(refusal.message).toContain('Which shelf comes first?');
    expect(refusal.details).toMatchObject({ question_id: needed });
    answer(needed);
    d.write(planner, (w, s) => s.messages.askOwner(w, outcomes(planner, epic)));
  });
});

describe('a question that waits for "later"', () => {
  it('must be tied to a ticket or answered before the epic becomes Ready, and the refusal says so', () => {
    const { epic, tickets } = planningEpic();
    const later = ask(planner, epic, 'Which label size fits?', { can_wait: 'later' });
    const refusal = d.fails(
      OWNER_ACTOR,
      (w, s) => s.items.setStatus(w, { id: epic, status: 'ready' } as In<'set_status'>),
      'validation',
    );
    expect(refusal.message).toContain(later);
    expect(refusal.message).toContain('tie it to a ticket');
    expect(refusal.message).toContain('answer it');
    // Asked again with its ticket, it is tied, and no longer the reason.
    expect(ask(planner, epic, 'Which label size fits?', { can_wait: tickets[0] })).toBe(later);
    const after = d.fails(
      OWNER_ACTOR,
      (w, s) => s.items.setStatus(w, { id: epic, status: 'ready' } as In<'set_status'>),
      'validation',
    );
    expect(after.message).not.toContain(later);
  });
});

describe('Docket’s own questions among several', () => {
  it('known gaps: Docket asks beside an open question and finds its own question among several', () => {
    d = startDomain({ seed: false, env: { DOCKET_SEVERAL_QUESTIONS: 'on' } });
    addProject(d, 'TST');
    allowAgentReady(d, 'TST');
    planner = d.agent('claude', { label: 'planner' });
    const id = create({ type: 'Task', title: 'Synthetic task' });
    declareNone(d, id);
    d.write(planner, (w, s) =>
      s.items.update(w, {
        id,
        expected_version: requireItem(d.server.runtime.db, id).version,
        known_gaps: [{ gap: 'Which retry limit to use' }],
      }),
    );
    ask(planner, id, 'Which shelf comes first?');
    readinessPass(d, id);
    const propose = () => {
      const err = d.fails(
        planner,
        (w, s) => s.items.setStatus(w, { id, status: 'ready' }),
        'forbidden',
      );
      expect(err).toBeInstanceOf(GapsRefusal);
      d.write(planner, (w) => (err as GapsRefusal).recordRejection(w));
      return err;
    };
    propose();
    expect(count(id)).toBe(2);
    ask(planner, id, 'Which label size fits?');
    // The newest open question is another one; Docket's is still found.
    expect(propose().message).toContain('already asked');
    expect(count(id)).toBe(3);
  });

  it('scope: Docket asks beside an open question, and withdraws its own one when it is out of date', () => {
    d = startDomain({ env: { DOCKET_SEVERAL_QUESTIONS: 'on' } });
    planner = d.agent('codex', { label: 'producer' });
    planner = claim('RCP-1', planner);
    const other = ask(planner, 'RCP-1', 'Which shelf comes first?');
    const reasons = [Object.keys(SCOPE_REASONS)[0]] as ScopeReason[];
    d.write(planner, (w) => openScopeQuestion(w, 'RCP-22', reasons, d.server.runtime.config));
    const scope = d.rows<{ id: string; withdrawn_at: string | null }>(
      "SELECT id, withdrawn_at FROM questions WHERE item_id = 'RCP-1' AND id <> ?",
      other,
    );
    expect(scope).toHaveLength(1);
    d.write(planner, (w) => withdrawScopeQuestionAfterPass(w, d.server.runtime.config, 'RCP-22'));
    expect(
      d.row<{ withdrawn_at: string | null }>(
        'SELECT withdrawn_at FROM questions WHERE id = ?',
        scope[0]!.id,
      ).withdrawn_at,
    ).not.toBeNull();
    expect(
      d.row<{ withdrawn_at: string | null }>(
        'SELECT withdrawn_at FROM questions WHERE id = ?',
        other,
      ).withdrawn_at,
    ).toBeNull();
  });
});

describe('known gaps on a Planning epic its planner leads', () => {
  const deps = () => ({
    config: d.server.runtime.config,
    secrets: d.server.runtime.secrets,
    callLog: d.server.runtime.callLog,
    clock: d.server.runtime.clock,
    log: d.server.runtime.log,
    services: () => d.services,
  });
  /** The epic with one open gap; `planner` is its lead, with a run. */
  function gappedEpic(several: 'on' | 'off') {
    const { epic } = planningEpic(several);
    d.write(planner, (w, s) =>
      s.items.update(w, {
        id: epic,
        expected_version: requireItem(d.server.runtime.db, epic).version,
        known_gaps: [{ gap: 'Which retry limit to use' }],
        run_id: planner.run_id!,
      } as never),
    );
    return epic;
  }
  /** An agent's refused Ready move, with the question the MCP adapter writes. */
  const proposeReady = (by: Actor, id: string) =>
    d.write(by, (w) => {
      const err = new GapsRefusal(w, deps(), requireItem(w.db, id), gapsOf(w.db, id)!);
      err.recordRejection(w);
      return err;
    });

  it.each(['on', 'off'] as const)(
    'a lead without run_id is told to read its answer with run_id, not asked again (switch %s)',
    (several) => {
      const epic = gappedEpic(several);
      const session = { ...planner, run_id: null };
      proposeReady(session, epic);
      const q = d.row<{ id: string; run_id: string }>(
        'SELECT id, run_id FROM questions WHERE item_id = ?',
        epic,
      );
      // Docket's question is bound to the lead's run.
      expect(q.run_id).toBe(planner.run_id);
      answer(q.id, GAP_KEEP_OPTION);
      const again = proposeReady(session, epic);
      expect(again.message).toContain('Read the owner');
      expect(again.message).toContain(planner.run_id!);
      expect(count(epic)).toBe(1);
    },
  );

  it('approving on the item page answers Docket’s question as any answer does: its run goes on', () => {
    const epic = gappedEpic('on');
    proposeReady(planner, epic);
    const runState = () =>
      d.row<{ state: string }>('SELECT state FROM runs WHERE id = ?', planner.run_id).state;
    expect(runState()).toBe('needs_input');
    d.write(OWNER_ACTOR, (w) =>
      approveGaps(w, deps(), requireItem(w.db, epic), { via: 'item_page', move: false }),
    );
    expect(
      d.row<{ answer: string }>('SELECT answer FROM questions WHERE item_id = ?', epic).answer,
    ).toContain(GAP_APPROVE_OPTION);
    // FR-019: the owner answered the run's last needed question.
    expect(runState()).toBe('open');
  });
});

describe('with the switch off', () => {
  it('an open question holds planning, as today', () => {
    const { epic } = planningEpic('off');
    ask(planner, epic, 'Which shelf comes first?');
    const steps = planningStepsOf(d.server.runtime.db, requireItem(d.server.runtime.db, epic));
    expect(steps[0]).toMatchObject({ key: 'clarified_spec', state: 'blocked' });
    forceStatus(d, epic, 'planning');
  });
});
