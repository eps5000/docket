import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GAP_APPROVE_OPTION } from '@docket/shared';
import { approveGaps, gapsQuestion } from '../../src/domain/epic-readiness.js';
import { epicPlanningOf } from '../../src/domain/epic-planning.js';
import { readContext } from '../../src/domain/contracts.js';
import type { ItemRow } from '../../src/domain/model.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';
import { asRead } from '../integration/harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: '' } });
});
afterEach(() => h.close());

const sql = () => h.server.runtime.db.sqlite;
const planning = (id: string) =>
  epicPlanningOf(
    h.server.runtime.db,
    sql().prepare('SELECT * FROM items WHERE id = ?').get(id) as ItemRow,
  )!;
const readyAction = (id: string) =>
  h.server.runtime.services.views
    .needsYou(readContext(h.server.runtime.db, OWNER_ACTOR, h.server.runtime.clock()), {
      scope: 'RCP',
    })
    .owner_actions?.find((action) => action.sources.includes(`epic-planning:${id}`));
const owner = (id: string, status: 'ready') =>
  h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
    h.server.runtime.services.items.setStatus(w, { id, status }),
  );
const create = async (type: string, extra: Record<string, unknown> = {}) => {
  const id = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type,
        title: `Planning ${type}`,
        status: 'planning',
        outcome_md: 'One bounded outcome.',
        acceptance:
          type === 'Bug'
            ? ['The outcome is proven.', 'Regression test: planning-bug.test.ts']
            : ['The outcome is proven.'],
        ...(type === 'Epic' ? {} : { shared: 'none' }),
        ...extra,
      }),
    ).structured.item as { id: string }
  ).id;
  if (type === 'Epic')
    sql().prepare('INSERT INTO planning_approval_legacy_epics (epic_id) VALUES (?)').run(id);
  if (type === 'Bug')
    expectOk(
      await h.call('set_checks', {
        id,
        checks: [{ text: 'Regression test: planning-bug.test.ts' }],
      }),
    );
  return id;
};

describe('DKT-188 fixed epic planning', () => {
  it('keeps one independent pass current while each ticket moves to Ready', async () => {
    const epic = await create('Epic');
    const lead = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }))
      .structured.run_id as string;
    for (const name of ['spec.md', 'plan.md'])
      expectOk(
        await h.call('put_document', {
          item_id: epic,
          name,
          kind: 'planning',
          content_text: `# ${name}`,
          run_id: lead,
        }),
      );
    const tickets = [await create('Implementation', { epic }), await create('Bug', { epic })];
    const verifier = expectOk(
      await h.call('start_run', { id: epic, parent_run_id: lead, agent_label: 'verifier' }, h.b),
    ).structured.run_id as string;
    expectOk(
      await h.call(
        'add_note',
        { id: epic, run_id: verifier, text: 'Both tickets checked.', readiness: 'pass', tickets },
        h.b,
      ),
    );
    for (const ticket of tickets) owner(ticket, 'ready');
    expect(planning(epic).readiness!.tickets.every((ticket) => ticket.current)).toBe(true);
    expect(planning(epic).steps[3]).toMatchObject({ state: 'done' });
    const context = expectOk(await h.call('get_context', { id: epic, budget: 'large' })).structured
      .context as {
      workflow_state: { substatus: string; next_owner: string };
    };
    expect(context.workflow_state.next_owner).toBe('owner');
    expect(context.workflow_state.substatus).toBe('awaiting_approval');
    owner(epic, 'ready');
    const ready = expectOk(await h.call('get_item', { id: epic })).structured.item as {
      workflow_state: { substatus: string };
    };
    expect(ready.workflow_state.substatus).toBe('clarify');
    expect(planning(epic).readiness!.tickets.every((ticket) => ticket.current)).toBe(true);
    expect(planning(epic).steps[3]).toMatchObject({ state: 'done' });
  });

  it('keeps the Ready pass as historical Planning evidence after DKT-292 build changes', async () => {
    const epic = await create('Epic');
    const lead = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }))
      .structured.run_id as string;
    for (const name of ['spec.md', 'plan.md'])
      expectOk(
        await h.call('put_document', {
          item_id: epic,
          name,
          kind: 'planning',
          content_text: `# ${name}`,
          run_id: lead,
        }),
      );
    const ticket = await create('Implementation', { epic });
    owner(ticket, 'ready');
    const verifier = expectOk(
      await h.call('start_run', { id: epic, parent_run_id: lead, agent_label: 'verifier' }, h.b),
    ).structured.run_id as string;
    expectOk(
      await h.call(
        'add_note',
        { id: epic, run_id: verifier, text: 'Ready pass.', readiness: 'pass', tickets: [ticket] },
        h.b,
      ),
    );
    const checked = planning(epic).readiness!;
    owner(epic, 'ready');
    expectOk(
      await h.call('update_item', {
        id: ticket,
        expected_version: (
          sql().prepare('SELECT version FROM items WHERE id = ?').get(ticket) as { version: number }
        ).version,
        outcome_md: 'Build contract revised after Ready.',
      }),
    );
    expectOk(
      await h.call('put_document', {
        item_id: ticket,
        name: 'build.md',
        kind: 'planning',
        content_text: '# Build-time document',
      }),
    );
    expectOk(
      await h.call('put_document', {
        item_id: epic,
        name: 'plan.md',
        kind: 'planning',
        content_text: '# Revised after Ready',
        run_id: lead,
      }),
    );
    expect(planning(epic).readiness!.tickets[0]!.current).toBe(false);
    expect(planning(epic).steps.map((step) => step.state)).toEqual([
      'done',
      'done',
      'done',
      'done',
    ]);
    const verification = planning(epic).steps[3]!;
    expect(verification.evidence).toContain(verifier);
    expect(verification.evidence).toContain(
      new Intl.DateTimeFormat('en-US', {
        timeZone: 'UTC',
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
        timeZoneName: 'short',
      }).format(new Date(checked.at)),
    );
    expect(verification.evidence).toContain('1 ticket version checked');
    expect(verification.evidence).not.toContain(`${ticket} v${checked.tickets[0]!.version}`);
    expect(planning(epic).readiness!.tickets[0]).toMatchObject({
      id: ticket,
      version: checked.tickets[0]!.version,
      current: false,
    });
    expect(planning(epic).steps[1]!.evidence).toContain('plan.md v1');
    expect(planning(epic).steps[1]!.evidence).toContain('recorded at Ready');

    // A move back to Planning must restore live currency even if archived.
    sql()
      .prepare("UPDATE items SET status = 'planning', archived_at = ? WHERE id = ?")
      .run(new Date().toISOString(), epic);
    expect(planning(epic).steps[3]!.state).toBe('blocked');
  });

  it('uses substantive ticket changes, and ignores a relates reason, in epic Verification', async () => {
    const epic = await create('Epic');
    const lead = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }))
      .structured.run_id as string;
    for (const name of ['spec.md', 'plan.md'])
      expectOk(
        await h.call('put_document', {
          item_id: epic,
          name,
          kind: 'planning',
          content_text: `# ${name}`,
          run_id: lead,
        }),
      );
    const ticket = await create('Implementation', { epic });
    owner(ticket, 'ready');
    const verifier = expectOk(
      await h.call('start_run', { id: epic, parent_run_id: lead, agent_label: 'verifier' }, h.b),
    ).structured.run_id as string;
    const pass = async () =>
      expectOk(
        await h.call(
          'add_note',
          {
            id: epic,
            run_id: verifier,
            text: 'Ticket shape checked.',
            readiness: 'pass',
            tickets: [ticket],
          },
          h.b,
        ),
      );
    const version = () =>
      (sql().prepare('SELECT version FROM items WHERE id = ?').get(ticket) as { version: number })
        .version;
    const review = () =>
      sql().prepare('SELECT id, version FROM hr_items WHERE item_id = ? LIMIT 1').get(ticket) as {
        id: string;
        version: number;
      };
    const edits: [string, () => void][] = [
      [
        'description',
        () =>
          h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
            h.server.runtime.services.items.update(w, {
              id: ticket,
              expected_version: version(),
              description_md: 'Revised failure behavior.',
            }),
          ),
      ],
      [
        'effort',
        () =>
          h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
            h.server.runtime.services.items.update(w, {
              id: ticket,
              expected_version: version(),
              effort: 4,
            }),
          ),
      ],
      [
        'rollout',
        () =>
          h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
            h.server.runtime.services.items.update(w, {
              id: ticket,
              expected_version: version(),
              rollout: true,
            }),
          ),
      ],
      [
        'human review declared',
        () =>
          h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
            h.server.runtime.services.humanReview.ownerAdd(w, {
              id: ticket,
              text: 'Judge the walkthrough',
            }),
          ),
      ],
      [
        'human review updated',
        () =>
          h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
            h.server.runtime.services.humanReview.ownerUpdate(w, {
              id: ticket,
              hrId: review().id,
              expected_version: review().version,
              text: 'Judge the revised walkthrough',
            }),
          ),
      ],
      [
        'human review removed',
        () =>
          h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
            h.server.runtime.services.humanReview.ownerRemove(w, {
              id: ticket,
              hrId: review().id,
              expected_version: review().version,
            }),
          ),
      ],
    ];
    await pass();
    for (const [name, edit] of edits) {
      expect(planning(epic).steps[3]!.state, name).toBe('done');
      edit();
      expect(planning(epic).readiness!.tickets[0]!.current, name).toBe(false);
      expect(planning(epic).steps[3]!.state, name).toBe('blocked');
      await pass();
    }
    expectOk(
      await h.call('put_document', {
        item_id: ticket,
        name: 'ticket-plan.md',
        kind: 'planning',
        content_text: '# Revised ticket plan',
      }),
    );
    expect(planning(epic).readiness!.tickets[0]!.current).toBe(true);
    expect(planning(epic).steps[3]!.state).toBe('done');
    expectOk(
      await h.call('ask_owner', {
        id: ticket,
        question: 'Which export format is required?',
        context: 'The ticket leaves the format open.',
        why_it_matters: 'Acceptance depends on the answer.',
        options: [
          {
            label: 'CSV',
            description: 'Use CSV.',
            consequences: 'A tabular export.',
            recommended: true,
          },
          { label: 'JSON', description: 'Use JSON.', consequences: 'A structured export.' },
        ],
        recommendation_reason: 'The current consumers use CSV.',
        gap: {
          kind: 'non_action',
          category: 'product_behavior',
          choice: 'Export format',
          boundary: 'Ticket acceptance',
        },
      }),
    );
    expect(planning(epic).readiness!.tickets[0]!.current).toBe(true);
    expect(planning(epic).steps[3]!.state).toBe('done');
    const related = await create('Implementation');
    h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
      h.server.runtime.services.links.link(w, {
        from: related,
        to: ticket,
        type: 'relates',
        reason: 'Original context',
      }),
    );
    h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
      h.server.runtime.services.links.link(w, {
        from: related,
        to: ticket,
        type: 'relates',
        reason: 'Clarified context',
      }),
    );
    expect(planning(epic).readiness!.tickets[0]!.current).toBe(true);
    expect(planning(epic).steps[3]!.state).toBe('done');
    const context = expectOk(await h.call('get_context', { id: epic, budget: 'large' })).structured
      .context as { workflow_state: { substatus: string } };
    expect(context.workflow_state.substatus).toBe('awaiting_approval');
  });

  it('owner approval of a Ready-with-gaps question keeps completed verification current', async () => {
    const epic = await create('Epic');
    const lead = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }))
      .structured.run_id as string;
    for (const name of ['spec.md', 'plan.md']) {
      expectOk(
        await h.call('put_document', {
          item_id: epic,
          name,
          kind: 'planning',
          content_text: `# ${name}`,
          run_id: lead,
        }),
      );
    }
    const ticket = await create('Implementation', { epic });
    owner(ticket, 'ready');
    expectOk(
      await h.call('update_item', {
        id: epic,
        expected_version: (
          sql().prepare('SELECT version FROM items WHERE id = ?').get(epic) as { version: number }
        ).version,
        known_gaps: [{ gap: 'Check capacity' }],
        run_id: lead,
      }),
    );
    const check = expectOk(
      await h.call('start_run', { id: epic, parent_run_id: lead, agent_label: 'verifier' }, h.b),
    ).structured.run_id as string;
    expectOk(
      await h.call(
        'add_note',
        {
          id: epic,
          run_id: check,
          text: 'Spec, plan, ticket and gap checked.',
          readiness: 'pass',
          tickets: [ticket],
        },
        h.b,
      ),
    );
    expect(planning(epic).steps[3]!.state).toBe('done');

    // The question uses the same form as Docket's Ready-with-gaps refusal.
    // ask_owner records the real question.asked event; the owner answer below
    // runs through messages.answer, including onGapsAnswer and the Ready gate.
    const asked = expectOk(
      await h.call('ask_owner', {
        id: epic,
        run_id: lead,
        question: `Approve moving ${epic} to Ready with these gaps?`,
        context: 'One gap remains to settle during implementation.',
        why_it_matters: 'The epic can start after approval.',
        options: [
          {
            label: GAP_APPROVE_OPTION,
            description: 'Approve the gap.',
            consequences: 'Move to Ready.',
            recommended: true,
          },
          { label: 'Keep it in Planning', description: 'Keep planning.', consequences: 'Wait.' },
        ],
        recommendation_reason: 'The gap is bounded.',
        gap: {
          kind: 'non_action',
          category: 'product_behavior',
          choice: 'Approve the gap',
          boundary: 'Epic Ready',
        },
      }),
    ).structured.question_id as string;
    const row = sql().prepare('SELECT * FROM items WHERE id = ?').get(epic) as ItemRow;
    sql()
      .prepare('UPDATE questions SET form = ? WHERE id = ?')
      .run(JSON.stringify(gapsQuestion(row, ['Check capacity'], 'producer').form), asked);
    expect(planning(epic).steps[0]!.state).toBe('blocked');

    expect(() =>
      h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
        h.server.runtime.services.messages.answer(
          w,
          asRead(w.db.sqlite, {
            id: epic,
            question_id: asked,
            option: GAP_APPROVE_OPTION,
          }),
        ),
      ),
    ).not.toThrow();
    expect(planning(epic).steps[3]!.state).toBe('done');
    expect(
      (sql().prepare('SELECT status FROM items WHERE id = ?').get(epic) as ItemRow).status,
    ).toBe('ready');
  });

  it.each(['answered', 'withdrawn'] as const)(
    'an ordinary owner question %s after verification keeps the pass',
    async (resolution) => {
      const epic = await create('Epic');
      const lead = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }))
        .structured.run_id as string;
      for (const name of ['spec.md', 'plan.md']) {
        expectOk(
          await h.call('put_document', {
            item_id: epic,
            name,
            kind: 'planning',
            content_text: `# ${name}`,
            run_id: lead,
          }),
        );
      }
      const ticket = await create('Implementation', { epic });
      owner(ticket, 'ready');
      const check = expectOk(
        await h.call('start_run', { id: epic, parent_run_id: lead, agent_label: 'verifier' }, h.b),
      ).structured.run_id as string;
      expectOk(
        await h.call(
          'add_note',
          {
            id: epic,
            run_id: check,
            text: 'Current planning checked.',
            readiness: 'pass',
            tickets: [ticket],
          },
          h.b,
        ),
      );
      expect(planning(epic).steps[3]!.state).toBe('done');

      const question = expectOk(
        await h.call('ask_owner', {
          id: epic,
          run_id: lead,
          question: 'Which export format should this epic use?',
          context: 'The format is a planning choice.',
          why_it_matters: 'It affects the implementation and verification.',
          options: [
            {
              label: 'CSV',
              description: 'Use CSV.',
              consequences: 'Tabular export.',
              recommended: true,
            },
            { label: 'JSON', description: 'Use JSON.', consequences: 'Structured export.' },
          ],
          recommendation_reason: 'Current consumers use CSV.',
          gap: {
            kind: 'non_action',
            category: 'product_behavior',
            choice: 'Format',
            boundary: 'Export',
          },
        }),
      ).structured.question_id as string;
      expect(planning(epic).steps[0]!.state).toBe('blocked');
      if (resolution === 'answered') {
        h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
          h.server.runtime.services.messages.answer(
            w,
            asRead(w.db.sqlite, {
              id: epic,
              question_id: question,
              option: 'CSV',
            }),
          ),
        );
      } else {
        expectOk(
          await h.call('withdraw_decision', {
            question_id: question,
            reason: 'The choice is no longer needed.',
            run_id: lead,
          }),
        );
      }
      expect(planning(epic).steps[0]!.state).toBe('done');
      expect(planning(epic).steps[3]!.state).toBe('done');
      owner(epic, 'ready');
      expect(
        (sql().prepare('SELECT status FROM items WHERE id = ?').get(epic) as ItemRow).status,
      ).toBe('ready');
    },
  );

  it('does not let a known-gaps answer move an incomplete epic to Ready', async () => {
    const epic = await create('Epic');
    sql()
      .prepare('UPDATE items SET known_gaps = ? WHERE id = ?')
      .run(
        JSON.stringify({ gaps: [{ gap: 'Check capacity', settled: null }], approved: null }),
        epic,
      );
    const row = sql().prepare('SELECT * FROM items WHERE id = ?').get(epic) as ItemRow;
    const runtime = h.server.runtime;
    expect(() =>
      runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
        approveGaps(
          w,
          {
            config: runtime.config,
            secrets: runtime.secrets,
            callLog: runtime.callLog,
            clock: runtime.clock,
            log: runtime.log,
            services: () => runtime.services,
          },
          row,
          { via: 'question', move: true },
        ),
      ),
    ).toThrow(/cannot move to Ready: Write spec\.md/);
    expect(
      (sql().prepare('SELECT status FROM items WHERE id = ?').get(epic) as ItemRow).status,
    ).toBe('planning');
  });

  it('keeps clarification blocked while an owner question is open', async () => {
    const epic = await create('Epic');
    const lead = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }))
      .structured.run_id as string;
    expectOk(
      await h.call('put_document', {
        item_id: epic,
        name: 'spec.md',
        kind: 'planning',
        content_text: '# Spec',
        run_id: lead,
      }),
    );
    expect(planning(epic).steps[0]!.state).toBe('done');
    expectOk(
      await h.call('ask_owner', {
        id: epic,
        run_id: lead,
        question: 'Which export format should this epic use?',
        context: 'The spec leaves export format open.',
        why_it_matters: 'It changes the implementation and verification.',
        options: [
          {
            label: 'CSV',
            description: 'Use CSV.',
            consequences: 'A tabular export.',
            recommended: true,
          },
          { label: 'JSON', description: 'Use JSON.', consequences: 'A structured export.' },
        ],
        recommendation_reason: 'The current consumers use CSV.',
        gap: {
          kind: 'non_action',
          category: 'product_behavior',
          choice: 'Format',
          boundary: 'Export',
        },
      }),
    );
    expect(planning(epic).steps[0]).toMatchObject({
      state: 'blocked',
      evidence: expect.stringContaining('open owner question'),
    });
  });

  it('follows documents, tickets, an independent pass, and a changed ticket', async () => {
    const epic = await create('Epic');
    const lead = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }))
      .structured.run_id as string;
    const states = () => planning(epic).steps.map((s) => s.state);
    expect(planning(epic).steps.map((s) => s.key)).toEqual([
      'clarified_spec',
      'technical_plan',
      'ticket_breakdown',
      'verification',
    ]);
    expect(states()).toEqual(['current', 'todo', 'todo', 'todo']);
    expect(readyAction(epic)).toBeUndefined();

    const doc = async (name: string, text: string) =>
      expectOk(
        await h.call('put_document', {
          item_id: epic,
          name,
          kind: 'planning',
          content_text: text,
          run_id: lead,
        }),
      );
    await doc('spec.md', '# Spec');
    expect(states()).toEqual(['done', 'current', 'todo', 'todo']);
    await doc('plan.md', '# Plan');
    expect(states()).toEqual(['done', 'done', 'current', 'todo']);

    const ticket = await create('Implementation', { epic });
    expect(states()).toEqual(['done', 'done', 'done', 'current']);
    expect(() => owner(epic, 'ready')).toThrow(
      /Move these shaped tickets to Ready, then verify again.*Tickets still in Inbox or Planning.*planning/,
    );
    owner(ticket, 'ready');
    const check = expectOk(
      await h.call(
        'start_run',
        {
          id: epic,
          parent_run_id: lead,
          agent_label: 'verifier',
        },
        h.b,
      ),
    ).structured.run_id as string;
    const pass = async () =>
      expectOk(
        await h.call(
          'add_note',
          {
            id: epic,
            run_id: check,
            text: 'Current spec, plan and ticket checked.',
            readiness: 'pass',
            tickets: [ticket],
          },
          h.b,
        ),
      );
    await pass();
    expect(states()).toEqual(['done', 'done', 'done', 'done']);
    expect(readyAction(epic)).toMatchObject({ item_id: epic, kind: 'review' });
    await doc('plan.md', '# Revised plan');
    expect(states()[3]).toBe('blocked');
    expect(readyAction(epic)).toBeUndefined();
    await pass();
    expect(states()[3]).toBe('done');
    expect(readyAction(epic)).toBeDefined();
    expectOk(
      await h.call('update_item', {
        id: ticket,
        expected_version: (
          sql().prepare('SELECT version FROM items WHERE id = ?').get(ticket) as { version: number }
        ).version,
        outcome_md: 'Changed outcome after the readiness pass.',
      }),
    );
    expect(states()[3]).toBe('blocked');
    expect(readyAction(epic)).toBeUndefined();
    expect(planning(epic).readiness!.tickets[0]!.current).toBe(false);
    await pass();
    expect(states()[3]).toBe('done');
    expect(readyAction(epic)).toBeDefined();
    const added = await create('Implementation', { epic, title: 'Later slice' });
    expect(states()[3]).toBe('blocked');
    owner(added, 'ready');
    expectOk(
      await h.call(
        'add_note',
        {
          id: epic,
          run_id: check,
          text: 'Both final tickets checked.',
          readiness: 'pass',
          tickets: [ticket, added],
        },
        h.b,
      ),
    );
    expect(states()[3]).toBe('done');
    expect(() => owner(epic, 'ready')).not.toThrow();
    expect(readyAction(epic)).toBeUndefined();
  });
});
