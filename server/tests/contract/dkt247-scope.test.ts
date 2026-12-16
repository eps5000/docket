import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import { computeFacts, pageTicketFacts } from '../../src/domain/workflow/facts.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { scopeChangeSeq } from '../../src/domain/workflow/scope-currency.js';
import { SCOPE_REASONS, SCOPE_TIE_BREAK } from '@docket/shared';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { asRead } from '../integration/harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'build' } });
});
afterEach(async () => h.close());

const sql = () => h.server.runtime.db.sqlite;

async function addedTicket(
  type: 'Bug' | 'Implementation' | 'Design' | 'Exploration' = 'Implementation',
) {
  const item = expectOk(
    await h.call('create_item', {
      project: 'RCP',
      type,
      title: `Mid-build ${type}`,
      epic: 'RCP-1',
      status: 'planning',
      outcome_md: 'Deliver the approved outcome.',
      acceptance:
        type === 'Bug'
          ? ['The approved outcome works.', 'Regression test: mid-build-bug.test.ts']
          : ['The approved outcome works.'],
      shared: 'none',
    }),
  ).structured.item as { id: string; version: number };
  expect(item).toMatchObject({ id: expect.any(String) });
  if (type === 'Bug')
    expectOk(
      await h.call('set_checks', {
        id: item.id,
        checks: [{ text: 'Regression test: mid-build-bug.test.ts' }],
      }),
    );
  return item.id;
}

async function triage(id: string) {
  const version = (
    sql().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }
  ).version;
  expectOk(
    await h.call('update_item', {
      id,
      expected_version: version,
      midflight_reason: 'planning_miss',
      midflight_note: 'The approved plan omitted this needed detail.',
    }),
  );
}

async function verifierRun() {
  const existing = sql()
    .prepare(
      "SELECT id FROM runs WHERE item_id = 'RCP-1' AND is_lead = 1 AND state IN ('open', 'needs_input', 'parked') LIMIT 1",
    )
    .get() as { id: string } | undefined;
  const lead =
    existing?.id ??
    (expectOk(await h.call('claim_lead', { id: 'RCP-1', agent_label: 'producer' })).structured
      .run_id as string);
  return expectOk(
    await h.call(
      'start_run',
      { id: 'RCP-1', parent_run_id: lead, agent_label: 'scope-verifier' },
      h.b,
    ),
  ).structured.run_id as string;
}

const status = (id: string) =>
  (sql().prepare('SELECT status FROM items WHERE id = ?').get(id) as { status: string }).status;

async function failScope(id: string) {
  await triage(id);
  const run_id = await verifierRun();
  expectOk(
    await h.call(
      'add_note',
      {
        id,
        run_id,
        text: 'This ticket contradicts the approved deliverable.',
        scope: 'fail',
        scope_reasons: ['letter'],
      },
      h.b,
    ),
  );
  return sql()
    .prepare(
      "SELECT id, form FROM questions WHERE item_id = 'RCP-1' AND withdrawn_at IS NULL AND answered_at IS NULL",
    )
    .get() as { id: string; form: string };
}

async function ownerAnswer(question_id: string, option: string, note?: string) {
  const unlock = await h.server.app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  const response = await h.server.app.request(`${ORIGIN}/api/items/RCP-1/answer`, {
    method: 'POST',
    headers: {
      cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`,
      'x-docket-csrf': cookies.docket_csrf!.value,
      'content-type': 'application/json',
    },
    body: JSON.stringify(
      asRead(h.server.runtime.db.sqlite, { question_id, option, ...(note ? { note } : {}) }),
    ),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function ownerUndo(mutationId: string) {
  const unlock = await h.server.app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  return h.server.app.request(`${ORIGIN}/api/mutations/${mutationId}/undo`, {
    method: 'POST',
    headers: {
      cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`,
      'x-docket-csrf': cookies.docket_csrf!.value,
    },
  });
}

async function ownerCancel(id: string) {
  const unlock = await h.server.app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  const version = (
    sql().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }
  ).version;
  const response = await h.server.app.request(`${ORIGIN}/api/items/${id}/cancel`, {
    method: 'POST',
    headers: {
      cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`,
      'x-docket-csrf': cookies.docket_csrf!.value,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ expected_version: version, reason: 'Owner dropped this ticket.' }),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function ownerDeleteProject() {
  const unlock = await h.server.app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  return h.server.app.request(`${ORIGIN}/api/projects/RCP`, {
    method: 'DELETE',
    headers: {
      cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`,
      'x-docket-csrf': cookies.docket_csrf!.value,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ confirm_key: 'RCP' }),
  });
}

describe('DKT-261 mid-build scope', () => {
  it('reconciles a mid-flight Bug when its final shared declaration completes shaping', async () => {
    const id = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Bug',
          title: 'Queue crashes when empty',
          epic: 'RCP-1',
          outcome_md: 'Keep the queue running.',
          acceptance: ['An empty queue does not crash.', 'Regression test: empty-queue.test.ts'],
        }),
      ).structured.item as { id: string }
    ).id;
    expect(status(id)).toBe('inbox');
    await triage(id);
    expect(status(id)).toBe('inbox');
    expectOk(
      await h.call('set_checks', {
        id,
        checks: [{ text: 'Regression test: empty-queue.test.ts' }],
      }),
    );
    expectOk(await h.call('declare_shared_changes', { id, none: true }));
    expect(status(id)).toBe('ready');
  });
  it('ships guidance for each reason and the ordered owner tie-break', () => {
    expect(Object.keys(SCOPE_REASONS)).toEqual([
      'letter',
      'spirit',
      'clarity',
      'pain',
      'liberties',
    ]);
    for (const guidance of Object.values(SCOPE_REASONS)) {
      expect(guidance.use_when.length).toBeGreaterThan(20);
      expect(guidance.dont_use_when.length).toBeGreaterThan(20);
    }
    expect(SCOPE_TIE_BREAK[0]).toContain('letter');
    expect(SCOPE_TIE_BREAK[1]).toContain('spirit');
    expect(SCOPE_TIE_BREAK[2]).toContain('agent-reversible');
    expect(SCOPE_TIE_BREAK[3]).toContain('ask the owner');
  });
  it('stores an independent scope pass on the current ticket version', async () => {
    const id = await addedTicket();
    await triage(id);
    const run_id = await verifierRun();
    expectOk(
      await h.call(
        'add_note',
        {
          id,
          text: 'The ticket serves the approved outcome and preserves future options.',
          scope: 'pass',
          scope_reasons: ['spirit', 'liberties'],
          run_id,
        },
        h.b,
      ),
    );
    const result = sql()
      .prepare('SELECT result, reasons_json, item_version FROM scope_results WHERE item_id = ?')
      .get(id) as { result: string; reasons_json: string; item_version: number };
    expect(result.result).toBe('pass');
    expect(JSON.parse(result.reasons_json)).toEqual(['spirit', 'liberties']);
    expect(result.item_version).toBeGreaterThan(0);
    expect(status(id)).toBe('ready');
  });

  it.each(['task-contract.md', 'workplan.md'])(
    'keeps a mid-flight scope pass current after %s is stored',
    async (name) => {
      const id = await addedTicket();
      await triage(id);
      const run_id = await verifierRun();
      expectOk(
        await h.call(
          'add_note',
          {
            id,
            text: 'Within the approved outcome.',
            scope: 'pass',
            scope_reasons: ['spirit'],
            run_id,
          },
          h.b,
        ),
      );
      expect(status(id)).toBe('ready');
      expectOk(
        await h.call('put_document', {
          item_id: id,
          name,
          kind: 'planning',
          mime: 'text/markdown',
          content_text: '# Execution details\nNo change to the approved outcome.',
        }),
      );
      expect(pageTicketFacts(h.server.runtime.db, [id]).get(id)?.facts.scope_passed).toBe(true);
      expect(
        computeFacts(h.server.runtime.db, id, h.server.runtime.clock().toISOString()).scope_passed,
      ).toBe(true);
      expect(status(id)).toBe('ready');
      expectOk(await h.call('claim_lead', { id, agent_label: 'ticket-implementer' }));
    },
  );

  it('keeps a failed scope result current when execution details are stored', async () => {
    const id = await addedTicket();
    const question = await failScope(id);
    expect(pageTicketFacts(h.server.runtime.db, [id]).get(id)?.facts.scope_failed).toBe(true);
    expectOk(
      await h.call('put_document', {
        item_id: id,
        name: 'task-contract.md',
        kind: 'planning',
        mime: 'text/markdown',
        content_text: '# Execution details\nThe scope failure still needs an owner choice.',
      }),
    );
    expect(pageTicketFacts(h.server.runtime.db, [id]).get(id)?.facts.scope_failed).toBe(true);
    expect(
      computeFacts(h.server.runtime.db, id, h.server.runtime.clock().toISOString()).scope_failed,
    ).toBe(true);
    expect(
      sql()
        .prepare('SELECT answered_at, withdrawn_at FROM questions WHERE id = ?')
        .get(question.id),
    ).toMatchObject({ answered_at: null, withdrawn_at: null });
  });

  it('keeps a scope pass current across ticket bookkeeping changes', async () => {
    const id = await addedTicket();
    await triage(id);
    const run_id = await verifierRun();
    expectOk(
      await h.call(
        'add_note',
        { id, text: 'Within approved scope.', scope: 'pass', scope_reasons: ['spirit'], run_id },
        h.b,
      ),
    );
    const version = (
      sql().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }
    ).version;
    expectOk(
      await h.call('update_item', {
        id,
        expected_version: version,
        title: 'Mid-build implementation with clearer title',
        description_md: 'Execution notes only.',
      }),
    );
    expectOk(await h.call('set_checks', { id, checks: [{ text: 'Run focused tests' }] }));
    expect(pageTicketFacts(h.server.runtime.db, [id]).get(id)?.facts.scope_passed).toBe(true);
    expect(
      computeFacts(h.server.runtime.db, id, h.server.runtime.clock().toISOString()).scope_passed,
    ).toBe(true);
  });

  it('keeps a scope pass through human review, gaps, effort, rollout, questions and block links', async () => {
    const id = await addedTicket();
    await triage(id);
    const verifier = await verifierRun();
    expectOk(
      await h.call(
        'add_note',
        {
          id,
          text: 'Within approved scope.',
          scope: 'pass',
          scope_reasons: ['spirit'],
          run_id: verifier,
        },
        h.b,
      ),
    );
    const noteSeq = (
      sql().prepare('SELECT note_event_seq FROM scope_results WHERE item_id = ?').get(id) as {
        note_event_seq: number;
      }
    ).note_event_seq;
    const stillScoped = () => {
      expect(scopeChangeSeq(h.server.runtime.db, id, 'RCP-1')).toBeLessThan(noteSeq);
      expect(pageTicketFacts(h.server.runtime.db, [id]).get(id)?.facts.scope_passed).toBe(true);
    };
    const run_id = expectOk(await h.call('claim_lead', { id, agent_label: 'ticket-implementer' }))
      .structured.run_id as string;
    const version = (
      sql().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }
    ).version;
    expectOk(
      await h.call('update_item', {
        id,
        expected_version: version,
        known_gaps: [
          {
            gap: 'An unrelated deployment caveat.',
            reason: 'The review environment differs from production.',
            settlement_plan: 'Confirm during production smoke.',
          },
        ],
        effort: 2,
        rollout: true,
        run_id,
      }),
    );
    stillScoped();
    expectOk(
      await h.call('declare_human_review', {
        id,
        run_id,
        items: ['Inspect the staged result'],
      }),
    );
    stillScoped();
    const sibling = await addedTicket();
    expectOk(await h.call('link_items', { from: sibling, to: id, type: 'blocks', run_id }));
    stillScoped();
    expectOk(
      await h.call('ask_owner', {
        id,
        run_id,
        question: 'Which staged window is preferred?',
        context: 'The delivery window is undecided.',
        why_it_matters: 'The owner chooses the window.',
        gap: {
          kind: 'non_action',
          category: 'priority',
          choice: 'Delivery window',
          boundary: 'Owner selects the window.',
        },
        recommendation_reason: 'Morning leaves the day for observation.',
        options: [
          {
            label: 'Morning',
            description: 'Use morning.',
            consequences: 'Run before noon.',
            recommended: true,
          },
          { label: 'Evening', description: 'Use evening.', consequences: 'Run after noon.' },
        ],
      }),
    );
    stillScoped();
  });

  it('voids a passing scope result when a split moves acceptance off the ticket', async () => {
    const id = await addedTicket();
    await triage(id);
    const version = (
      sql().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }
    ).version;
    expectOk(
      await h.call('update_item', {
        id,
        expected_version: version,
        acceptance: ['The approved outcome works.', 'The second requirement works.'],
      }),
    );
    const run_id = await verifierRun();
    expectOk(
      await h.call(
        'add_note',
        {
          id,
          text: 'Both criteria are in scope.',
          scope: 'pass',
          scope_reasons: ['spirit'],
          run_id,
        },
        h.b,
      ),
    );
    const splitVersion = (
      sql().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }
    ).version;
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Implementation',
        title: 'Split-off criterion',
        split_from: { id, expected_version: splitVersion, move: [2], relation: 'none' },
      }),
    );
    expect(pageTicketFacts(h.server.runtime.db, [id]).get(id)?.facts.scope_passed).toBe(false);
    expect(
      computeFacts(h.server.runtime.db, id, h.server.runtime.clock().toISOString()).scope_passed,
    ).toBe(false);
    expect(
      evaluate(h.server.runtime.db, id, h.server.runtime.clock().toISOString()).next_action,
    ).toMatch(/Scope pass voided by a change to acceptance at .+; re-check scope/);
  });

  it('keeps a passing scope result when a split only copies acceptance', async () => {
    const id = await addedTicket();
    await triage(id);
    const run_id = await verifierRun();
    expectOk(
      await h.call(
        'add_note',
        { id, text: 'Within approved scope.', scope: 'pass', scope_reasons: ['spirit'], run_id },
        h.b,
      ),
    );
    const version = (
      sql().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }
    ).version;
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Implementation',
        title: 'Copied criterion',
        split_from: { id, expected_version: version, move: [], copy: [1], relation: 'none' },
      }),
    );
    expect(pageTicketFacts(h.server.runtime.db, [id]).get(id)?.facts.scope_passed).toBe(true);
  });

  it('names an epic move when it voids a passing scope result', async () => {
    const id = await addedTicket();
    await triage(id);
    const run_id = await verifierRun();
    expectOk(
      await h.call(
        'add_note',
        { id, text: 'Within approved scope.', scope: 'pass', scope_reasons: ['spirit'], run_id },
        h.b,
      ),
    );
    const version = () =>
      (sql().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number })
        .version;
    expectOk(await h.call('update_item', { id, expected_version: version(), epic: null }));
    expectOk(await h.call('update_item', { id, expected_version: version(), epic: 'RCP-1' }));
    expect(pageTicketFacts(h.server.runtime.db, [id]).get(id)?.facts.scope_passed).toBe(false);
    expect(
      evaluate(h.server.runtime.db, id, h.server.runtime.clock().toISOString()).next_action,
    ).toMatch(/Scope pass voided by a change to epic at .+; re-check scope/);
  });

  it.each(['outcome', 'acceptance', 'type', 'shared'] as const)(
    'invalidates a passing scope result after the %s changes',
    async (change) => {
      const id = await addedTicket();
      await triage(id);
      const run_id = await verifierRun();
      expectOk(
        await h.call(
          'add_note',
          { id, text: 'Within approved scope.', scope: 'pass', scope_reasons: ['spirit'], run_id },
          h.b,
        ),
      );
      expect(status(id)).toBe('ready');
      if (change === 'shared') {
        expectOk(
          await h.call('declare_shared_changes', {
            id,
            changes: [{ part: 'file:scope-fixture', change: 'add' }],
            new_parts: [{ key: 'file:scope-fixture', kind: 'file', paths: ['scope-fixture.ts'] }],
          }),
        );
      } else {
        const version = (
          sql().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }
        ).version;
        expectOk(
          await h.call('update_item', {
            id,
            expected_version: version,
            ...(change === 'outcome'
              ? { outcome_md: 'A revised outcome.' }
              : change === 'acceptance'
                ? { acceptance: ['A revised acceptance criterion.'] }
                : { type: 'Design' }),
          }),
        );
      }
      expect(pageTicketFacts(h.server.runtime.db, [id]).get(id)?.facts.scope_passed).toBe(false);
      expect(
        computeFacts(h.server.runtime.db, id, h.server.runtime.clock().toISOString()).scope_passed,
      ).toBe(false);
      const refused = expectToolError(
        await h.call('claim_lead', { id, agent_label: 'ticket-implementer' }),
        'epic_not_ready',
      );
      const label =
        change === 'shared' ? 'shared parts' : change === 'outcome' ? 'outcome' : change;
      const action = evaluate(
        h.server.runtime.db,
        id,
        h.server.runtime.clock().toISOString(),
      ).next_action;
      expect(action).toMatch(
        new RegExp(`Scope pass voided by a change to ${label} at .+; re-check scope`),
      );
      expect(refused.message).toContain(action!);
    },
  );

  it('moves a written-up mid-build Bug directly to Ready', async () => {
    const id = await addedTicket('Bug');
    expect(status(id)).toBe('inbox');
    await triage(id);
    expect(status(id)).toBe('ready');
    expect(
      sql().prepare('SELECT count(*) AS n FROM scope_results WHERE item_id = ?').get(id),
    ).toMatchObject({ n: 0 });
  });

  it('moves a Bug to Ready when the owner records its triage reason', async () => {
    const id = await addedTicket('Bug');
    const unlock = await h.server.app.request(`${ORIGIN}/api/session/unlock`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
    });
    const cookies = parseSetCookies(unlock);
    const version = (
      sql().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }
    ).version;
    const response = await h.server.app.request(`${ORIGIN}/api/items/${id}`, {
      method: 'PATCH',
      headers: {
        cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`,
        'x-docket-csrf': cookies.docket_csrf!.value,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        expected_version: version,
        midflight_reason: 'planning_miss',
        midflight_note: 'Owner confirmed the Bug was missed in planning.',
      }),
    });
    expect(response.status).toBe(200);
    expect(status(id)).toBe('ready');
  });

  it('moves a release-review Bug to Ready without scope or readiness', async () => {
    const id = await addedTicket('Bug');
    sql()
      .prepare("UPDATE items SET from_review = json_object('item_id', 'RCP-1') WHERE id = ?")
      .run(id);
    sql().prepare("UPDATE items SET status = 'review' WHERE id = 'RCP-1'").run();
    await triage(id);
    expect(status(id)).toBe('ready');
  });

  it('rejects the creator recording scope even with a run label', async () => {
    const id = await addedTicket();
    await triage(id);
    const lead = expectOk(await h.call('claim_lead', { id: 'RCP-1', agent_label: 'producer' }))
      .structured.run_id as string;
    const error = expectToolError(
      await h.call('add_note', {
        id,
        run_id: lead,
        text: 'I verified my own ticket.',
        scope: 'pass',
        scope_reasons: ['spirit'],
      }),
      'validation',
    );
    expect(error.details).toMatchObject({ fields: { scope: 'same_actor' } });
  });

  it('requires a recorded triage reason before a scope result', async () => {
    const id = await addedTicket();
    const run_id = await verifierRun();
    expectToolError(
      await h.call(
        'add_note',
        { id, run_id, text: 'Within scope.', scope: 'pass', scope_reasons: ['spirit'] },
        h.b,
      ),
      'validation',
    );
    expect(
      sql().prepare('SELECT count(*) AS n FROM scope_results WHERE item_id = ?').get(id),
    ).toMatchObject({ n: 0 });
  });

  it('requires both passes before a release finding is Ready, then keeps them after an execution document', async () => {
    const id = await addedTicket();
    sql()
      .prepare("UPDATE items SET from_review = json_object('item_id', 'RCP-1') WHERE id = ?")
      .run(id);
    await triage(id);
    const run_id = await verifierRun();
    expectOk(
      await h.call(
        'add_note',
        { id, run_id, text: 'Within approved scope.', scope: 'pass', scope_reasons: ['spirit'] },
        h.b,
      ),
    );
    expect(status(id)).toBe('planning');
    expectOk(
      await h.call('add_note', { id, run_id, text: 'Ready to build.', readiness: 'pass' }, h.b),
    );
    expect(status(id)).toBe('ready');
    expectOk(
      await h.call('put_document', {
        item_id: id,
        name: 'task-contract.md',
        kind: 'planning',
        content_text: '# Release finding execution',
      }),
    );
    const facts = pageTicketFacts(h.server.runtime.db, [id]).get(id)?.facts;
    expect(facts?.scope_passed).toBe(true);
    expect(facts?.readiness_current).toBe(true);
    expect(status(id)).toBe('ready');
    expect(evaluate(h.server.runtime.db, id, h.server.runtime.clock().toISOString()).phase).toBe(
      'build',
    );
  });

  it.each(['Design', 'Exploration'] as const)(
    'requires readiness for a mid-build %s ticket, then keeps it after an execution document',
    async (type) => {
      const id = await addedTicket(type);
      await triage(id);
      const run_id = await verifierRun();
      expectOk(
        await h.call(
          'add_note',
          { id, run_id, text: 'Within approved scope.', scope: 'pass', scope_reasons: ['spirit'] },
          h.b,
        ),
      );
      expect(status(id)).toBe('planning');
      expect(
        evaluate(h.server.runtime.db, id, h.server.runtime.clock().toISOString()).next_action,
      ).toBe(`Check readiness for ${id}`);
      expectOk(
        await h.call(
          'add_note',
          { id, run_id, text: 'The ticket can start.', readiness: 'pass' },
          h.b,
        ),
      );
      expect(status(id)).toBe('ready');
      expectOk(
        await h.call('put_document', {
          item_id: id,
          name: 'task-contract.md',
          kind: 'planning',
          content_text: '# Execution details',
        }),
      );
      const facts = pageTicketFacts(h.server.runtime.db, [id]).get(id)?.facts;
      expect(facts?.scope_passed).toBe(true);
      expect(facts?.readiness_current).toBe(true);
      expect(status(id)).toBe('ready');
      const state = evaluate(h.server.runtime.db, id, h.server.runtime.clock().toISOString());
      expect(state.phase).toBe('build');
    },
  );

  it('keeps legacy triage behavior when engine writes are disabled', async () => {
    await h.close();
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: '' } });
    const id = await addedTicket('Bug');
    await triage(id);
    expect(status(id)).toBe('inbox');
    const other = await addedTicket();
    await triage(other);
    const run_id = await verifierRun();
    expectOk(
      await h.call(
        'add_note',
        {
          id: other,
          run_id,
          text: 'Outside the approved outcome.',
          scope: 'fail',
          scope_reasons: ['spirit'],
        },
        h.b,
      ),
    );
    expect(status(other)).toBe('inbox');
    expect(
      sql()
        .prepare(
          "SELECT count(*) AS n FROM questions WHERE item_id = 'RCP-1' AND answered_at IS NULL AND withdrawn_at IS NULL",
        )
        .get(),
    ).toMatchObject({ n: 0 });
  });

  it('opens exactly one owner scope question on the epic and leaves Build running', async () => {
    const id = await addedTicket();
    const question = await failScope(id);
    expect(status(id)).toBe('planning');
    expect(status('RCP-1')).toBe('progress');
    expect(JSON.parse(question.form).scope_decision).toMatchObject({ ticket_id: id });
    expect(JSON.parse(question.form).options.map((o: { label: string }) => o.label)).toEqual([
      'Add',
      'Defer',
      'Drop',
    ]);
    const retryRun = await verifierRun();
    expectOk(
      await h.call(
        'add_note',
        {
          id,
          run_id: retryRun,
          text: 'The letter still fails.',
          scope: 'fail',
          scope_reasons: ['letter'],
        },
        h.b,
      ),
    );
    expect(
      sql()
        .prepare(
          "SELECT count(*) AS n, min(id) AS id FROM questions WHERE item_id = 'RCP-1' AND withdrawn_at IS NULL AND answered_at IS NULL",
        )
        .get(),
    ).toMatchObject({ n: 1, id: question.id });
  });

  it('withdraws a stale owner question when a newer independent scope check passes', async () => {
    const id = await addedTicket();
    const question = await failScope(id);
    const run_id = await verifierRun();
    expectOk(
      await h.call(
        'add_note',
        {
          id,
          run_id,
          text: 'The corrected ticket now fits the approved deliverable.',
          scope: 'pass',
          scope_reasons: ['spirit'],
        },
        h.b,
      ),
    );
    expect(status(id)).toBe('ready');
    expect(
      sql()
        .prepare('SELECT withdrawn_at, withdrawn_reason FROM questions WHERE id = ?')
        .get(question.id),
    ).toMatchObject({ withdrawn_at: expect.any(String), withdrawn_reason: expect.any(String) });
    expect((await ownerAnswer(question.id, 'Add')).status).toBe(409);
    expect(status(id)).toBe('ready');
  });

  it('releases queued scope failures after withdrawal and after an owner answer', async () => {
    const first = await addedTicket();
    const firstQuestion = await failScope(first);
    const second = await addedTicket();
    await failScope(second);
    const third = await addedTicket();
    await failScope(third);
    const lead = sql()
      .prepare('SELECT run_id FROM questions WHERE id = ?')
      .get(firstQuestion.id) as { run_id: string };
    expectOk(
      await h.call('withdraw_decision', {
        question_id: firstQuestion.id,
        run_id: lead.run_id,
        reason: 'The first scope question is out of date.',
      }),
    );
    const secondQuestion = sql()
      .prepare(
        "SELECT id, form FROM questions WHERE item_id = 'RCP-1' AND answered_at IS NULL AND withdrawn_at IS NULL",
      )
      .get() as { id: string; form: string };
    expect(JSON.parse(secondQuestion.form).scope_decision.ticket_id).toBe(second);
    expect((await ownerAnswer(secondQuestion.id, 'Defer')).status).toBe(200);
    const thirdQuestion = sql()
      .prepare(
        "SELECT id, form FROM questions WHERE item_id = 'RCP-1' AND answered_at IS NULL AND withdrawn_at IS NULL",
      )
      .get() as { id: string; form: string };
    expect(JSON.parse(thirdQuestion.form).scope_decision.ticket_id).toBe(third);
    expect((await ownerAnswer(thirdQuestion.id, 'Defer')).status).toBe(200);
    expect(
      sql()
        .prepare(
          "SELECT count(*) AS n FROM questions WHERE item_id = 'RCP-1' AND answered_at IS NULL AND withdrawn_at IS NULL",
        )
        .get(),
    ).toMatchObject({ n: 0 });
    const run_id = await verifierRun();
    expectOk(
      await h.call(
        'add_note',
        {
          id: first,
          run_id,
          text: 'A new independent check still finds a scope failure.',
          scope: 'fail',
          scope_reasons: ['letter'],
        },
        h.b,
      ),
    );
    const renewed = sql()
      .prepare(
        "SELECT form FROM questions WHERE item_id = 'RCP-1' AND answered_at IS NULL AND withdrawn_at IS NULL",
      )
      .get() as { form: string };
    expect(JSON.parse(renewed.form).scope_decision.ticket_id).toBe(first);
  });

  it('skips a queued failed ticket canceled before its owner question opens', async () => {
    const first = await addedTicket();
    const firstQuestion = await failScope(first);
    const queued = await addedTicket();
    await failScope(queued);
    expectOk(
      await h.call('set_status', {
        id: queued,
        status: 'canceled',
        reason: 'This ticket is no longer needed.',
      }),
    );
    expect((await ownerAnswer(firstQuestion.id, 'Defer')).status).toBe(200);
    expect(
      sql()
        .prepare(
          "SELECT count(*) AS n FROM questions WHERE item_id = 'RCP-1' AND answered_at IS NULL AND withdrawn_at IS NULL",
        )
        .get(),
    ).toMatchObject({ n: 0 });
  });

  it('withdraws the open scope question when its ticket is canceled', async () => {
    const id = await addedTicket();
    const question = await failScope(id);
    expectOk(
      await h.call('set_status', {
        id,
        status: 'canceled',
        reason: 'This ticket is no longer needed.',
      }),
    );
    expect(
      sql().prepare('SELECT withdrawn_at FROM questions WHERE id = ?').get(question.id),
    ).toMatchObject({ withdrawn_at: expect.any(String) });
    expect((await ownerAnswer(question.id, 'Add')).status).toBe(409);
  });

  it('drains after owner cancellation and restores the prior question on undo', async () => {
    const first = await addedTicket();
    const firstQuestion = await failScope(first);
    const second = await addedTicket();
    await failScope(second);
    const canceled = await ownerCancel(first);
    expect(canceled.status).toBe(200);
    const next = sql()
      .prepare(
        "SELECT id, form FROM questions WHERE item_id = 'RCP-1' AND answered_at IS NULL AND withdrawn_at IS NULL",
      )
      .get() as { id: string; form: string };
    expect(JSON.parse(next.form).scope_decision.ticket_id).toBe(second);
    expect((await ownerUndo(canceled.body.mutation_id as string)).status).toBe(200);
    expect(status(first)).toBe('planning');
    expect(
      sql().prepare('SELECT withdrawn_at FROM questions WHERE id = ?').get(firstQuestion.id),
    ).toMatchObject({ withdrawn_at: null });
    expect(
      sql()
        .prepare(
          'SELECT id FROM questions WHERE item_id = ? AND answered_at IS NULL AND withdrawn_at IS NULL',
        )
        .get('RCP-1'),
    ).toMatchObject({ id: firstQuestion.id });
  });

  it('withdraws the open scope question when its ticket leaves the epic', async () => {
    const id = await addedTicket();
    const question = await failScope(id);
    const result = sql()
      .prepare(
        'SELECT note_event_seq FROM scope_results WHERE item_id = ? ORDER BY note_event_seq DESC LIMIT 1',
      )
      .get(id) as { note_event_seq: number };
    const version = (
      sql().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }
    ).version;
    expectOk(await h.call('update_item', { id, expected_version: version, epic: null }));
    expect(scopeChangeSeq(h.server.runtime.db, id, null)).toBeGreaterThan(result.note_event_seq);
    expect(
      sql().prepare('SELECT withdrawn_at FROM questions WHERE id = ?').get(question.id),
    ).toMatchObject({ withdrawn_at: expect.any(String) });
    expect((await ownerAnswer(question.id, 'Add')).status).toBe(409);
  });

  it('retires the open question and queue when the epic is canceled', async () => {
    const first = await addedTicket();
    const firstQuestion = await failScope(first);
    const queued = await addedTicket();
    await failScope(queued);
    // Exercise the common write path: the normal status route refuses an epic
    // cancellation while its children are open, but undo/import can restore it.
    const canceled = h.server.runtime.write.run(
      { actor: OWNER_ACTOR, operation: 'scope_epic_cancel_probe', args: {} },
      (w) => {
        const inverse = w.update('items', 'RCP-1', { status: 'canceled' });
        w.event({
          type: 'item.status_changed',
          summary: 'Owner canceled this epic.',
          item_id: 'RCP-1',
          project_key: 'RCP',
          inverse: [inverse],
        });
      },
    );
    expect(
      sql().prepare('SELECT withdrawn_at FROM questions WHERE id = ?').get(firstQuestion.id),
    ).toMatchObject({ withdrawn_at: expect.any(String) });
    expect(
      sql()
        .prepare(
          "SELECT count(*) AS n FROM questions WHERE item_id = 'RCP-1' AND answered_at IS NULL AND withdrawn_at IS NULL",
        )
        .get(),
    ).toMatchObject({ n: 0 });
    expect((await ownerUndo(canceled.mutation_id)).status).toBe(200);
    expect(status('RCP-1')).toBe('progress');
    expect(
      sql().prepare('SELECT withdrawn_at FROM questions WHERE id = ?').get(firstQuestion.id),
    ).toMatchObject({ withdrawn_at: null });
  });

  // DKT-662: with several questions on, Docket asks its scope question beside the open one
  // (DKT-654) instead of queueing it behind.
  it('asks a scope failure beside an existing epic question without losing the failure', async () => {
    const id = await addedTicket();
    await triage(id);
    const lead = expectOk(await h.call('claim_lead', { id: 'RCP-1', agent_label: 'producer' }))
      .structured.run_id as string;
    const existing = expectOk(
      await h.call('ask_owner', {
        id: 'RCP-1',
        run_id: lead,
        question: 'Choose the board title?',
        context: 'The title remains open during Build.',
        why_it_matters: 'The owner chooses the title.',
        options: [
          {
            label: 'Short',
            description: 'Short title.',
            consequences: 'The title is short.',
            recommended: true,
          },
          { label: 'Long', description: 'Long title.', consequences: 'The title is long.' },
        ],
        recommendation_reason: 'A short title is clearer.',
        gap: {
          kind: 'non_action',
          category: 'product_behavior',
          choice: 'Title',
          boundary: 'Owner',
        },
      }),
    ).structured.question_id as string;
    const run_id = await verifierRun();
    expectOk(
      await h.call(
        'add_note',
        {
          id,
          run_id,
          text: 'The ticket changes the approved outcome.',
          scope: 'fail',
          scope_reasons: ['spirit'],
        },
        h.b,
      ),
    );
    expect(
      sql().prepare('SELECT result FROM scope_results WHERE item_id = ?').get(id),
    ).toMatchObject({ result: 'fail' });
    expect(
      sql()
        .prepare(
          "SELECT count(*) AS n FROM questions WHERE item_id = 'RCP-1' AND answered_at IS NULL AND withdrawn_at IS NULL",
        )
        .get(),
    ).toMatchObject({ n: 2 });
    expect((await ownerAnswer(existing, 'Short')).status).toBe(200);
    const queued = sql()
      .prepare(
        "SELECT form FROM questions WHERE item_id = 'RCP-1' AND answered_at IS NULL AND withdrawn_at IS NULL",
      )
      .get() as { form: string };
    expect(JSON.parse(queued.form).scope_decision).toMatchObject({ ticket_id: id });
  });

  it.each([
    ['Add', 'ready', 'RCP-1'],
    ['Defer', 'inbox', null],
    ['Drop', 'canceled', 'RCP-1'],
  ])('applies the owner %s scope answer', async (option, expected, epic) => {
    const id = await addedTicket();
    const question = await failScope(id);
    const answer = await ownerAnswer(question.id, option!, 'Owner chose the scope boundary.');
    expect(answer.status).toBe(200);
    expect(sql().prepare('SELECT status, epic_id FROM items WHERE id = ?').get(id)).toMatchObject({
      status: expected,
      epic_id: epic,
    });
  });

  it.each([
    ['Defer', 'inbox'],
    ['Drop', 'canceled'],
  ])('replaces a prior pin on owner scope %s and restores it on Undo', async (option, expected) => {
    const id = await addedTicket();
    const question = await failScope(id);
    sql()
      .prepare(
        "UPDATE items SET status_pin = 'planning', status_pin_at = ?, status_pin_by = 'owner' WHERE id = ?",
      )
      .run(new Date().toISOString(), id);
    const answer = await ownerAnswer(question.id, option, 'Owner chose the scope boundary.');
    expect(answer.status).toBe(200);
    expect(sql().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(id)).toEqual({
      status: expected,
      status_pin: null,
    });
    expect((await ownerUndo(String(answer.body.mutation_id))).status).toBe(200);
    expect(sql().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(id)).toEqual({
      status: 'planning',
      status_pin: 'planning',
    });
  });

  it('undoes a scope Add answer and its Ready transition', async () => {
    const id = await addedTicket();
    const question = await failScope(id);
    const answer = await ownerAnswer(question.id, 'Add');
    expect(answer.status).toBe(200);
    expect(status(id)).toBe('ready');
    expect((await ownerUndo(answer.body.mutation_id as string)).status).toBe(200);
    expect(status(id)).toBe('planning');
    expect(
      sql().prepare('SELECT owner_choice FROM scope_results WHERE item_id = ?').get(id),
    ).toMatchObject({ owner_choice: null });
  });

  it('rejects an owner scope answer after its ticket leaves the epic', async () => {
    const id = await addedTicket();
    const question = await failScope(id);
    sql().prepare('UPDATE items SET epic_id = NULL WHERE id = ?').run(id);
    const answer = await ownerAnswer(question.id, 'Add');
    expect(answer.status).toBe(409);
    expect(sql().prepare('SELECT status, epic_id FROM items WHERE id = ?').get(id)).toMatchObject({
      status: 'planning',
      epic_id: null,
    });
    expect(
      sql().prepare('SELECT owner_choice FROM scope_results WHERE item_id = ?').get(id),
    ).toMatchObject({ owner_choice: null });
  });

  it('rejects a scope Add after the ticket outcome changes', async () => {
    const id = await addedTicket();
    const question = await failScope(id);
    const version = (
      sql().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }
    ).version;
    expectOk(
      await h.call('update_item', {
        id,
        expected_version: version,
        outcome_md: 'A different outcome now needs review.',
      }),
    );
    const answer = await ownerAnswer(question.id, 'Add');
    expect(answer.status).toBe(409);
    expect(status(id)).toBe('planning');
    expect(
      sql().prepare('SELECT owner_choice FROM scope_results WHERE item_id = ?').get(id),
    ).toMatchObject({ owner_choice: null });
  });

  it('removes scope results when the owner deletes the project', async () => {
    const id = await addedTicket();
    await triage(id);
    const run_id = await verifierRun();
    expectOk(
      await h.call(
        'add_note',
        {
          id,
          run_id,
          text: 'The approved outcome still holds.',
          scope: 'pass',
          scope_reasons: ['spirit'],
        },
        h.b,
      ),
    );
    expect(
      sql().prepare('SELECT count(*) AS n FROM scope_results WHERE item_id = ?').get(id),
    ).toMatchObject({ n: 1 });
    expect((await ownerDeleteProject()).status).toBe(200);
    expect(
      sql().prepare('SELECT count(*) AS n FROM scope_results WHERE item_id = ?').get(id),
    ).toMatchObject({ n: 0 });
  });

  it('does not mistake an imported historical ticket for a new mid-build addition', async () => {
    const id = 'RCP-99999';
    const now = h.server.runtime.clock().toISOString();
    sql()
      .prepare(
        `INSERT INTO items (id, project_key, type, title, description_md, outcome_md,
      status, priority, epic_id, imported, version, created_at, updated_at)
      VALUES (?, 'RCP', 'Implementation', 'Imported history', '', 'Historic outcome',
      'planning', 2, 'RCP-1', 1, 1, ?, ?)`,
      )
      .run(id, now, now);
    expect(pageTicketFacts(h.server.runtime.db, [id]).get(id)?.facts.added_mid_flight).toBe(false);
    const run_id = await verifierRun();
    expectToolError(
      await h.call(
        'add_note',
        {
          id,
          run_id,
          text: 'Imported ticket needs no scope result.',
          scope: 'pass',
          scope_reasons: ['spirit'],
        },
        h.b,
      ),
      'validation',
    );
    expect(
      sql().prepare('SELECT count(*) AS n FROM scope_results WHERE item_id = ?').get(id),
    ).toMatchObject({ n: 0 });
  });

  it('keeps only the next spec and plan versions that cite the Add decision approved', async () => {
    const lead = expectOk(await h.call('claim_lead', { id: 'RCP-1', agent_label: 'producer' }))
      .structured.run_id as string;
    const outcomes = expectOk(
      await h.call('ask_owner', {
        id: 'RCP-1',
        run_id: lead,
        question: 'Confirm the intended outcome?',
        context: 'The plan will implement the stated outcome.',
        why_it_matters: 'Planning needs the owner boundary.',
        options: [
          {
            label: 'Confirm outcomes',
            description: 'Confirm.',
            consequences: 'Planning continues.',
            recommended: true,
          },
          { label: 'Request changes', description: 'Revise.', consequences: 'Planning waits.' },
        ],
        recommendation_reason: 'The outcome is stated.',
        gap: { kind: 'non_action', category: 'work_scope', choice: 'Confirm', boundary: 'Owner' },
        form: { kind: 'confirm_outcomes', outcomes: 'Deliver the approved outcome.' },
      }),
    ).structured.question_id as string;
    expect((await ownerAnswer(outcomes, 'Confirm outcomes')).status).toBe(200);
    expectOk(await h.call('get_item', { id: 'RCP-1', run_id: lead }));
    const documents: { name: string; document_version_id: string }[] = [];
    for (const name of ['spec.md', 'plan.md']) {
      const put = expectOk(
        await h.call('put_document', {
          item_id: 'RCP-1',
          name,
          kind: 'planning',
          content_text: `# ${name}\nOriginal`,
          run_id: lead,
        }),
      );
      documents.push({ name, document_version_id: put.structured.document_version_id as string });
    }
    const question = expectOk(
      await h.call('ask_owner', {
        id: 'RCP-1',
        run_id: lead,
        question: 'Approve this planning set?',
        context: 'The spec and plan define the build.',
        why_it_matters: 'The owner approves exact versions.',
        options: [
          {
            label: 'Approve planning set',
            description: 'Approve.',
            consequences: 'Build follows it.',
            recommended: true,
          },
          { label: 'Request changes', description: 'Revise.', consequences: 'Planning continues.' },
        ],
        recommendation_reason: 'The outcome matches.',
        gap: { kind: 'non_action', category: 'work_scope', choice: 'Approve', boundary: 'Owner' },
        form: { kind: 'approve_planning_set', documents },
      }),
    ).structured.question_id as string;
    expect((await ownerAnswer(question, 'Approve planning set')).status).toBe(200);
    expectOk(await h.call('get_item', { id: 'RCP-1', run_id: lead }));
    const id = await addedTicket();
    const scopeQuestion = await failScope(id);
    const firstAdd = await ownerAnswer(scopeQuestion.id, 'Add');
    expect(firstAdd.status).toBe(200);
    const firstApproval = sql()
      .prepare(
        "SELECT id FROM planning_approvals WHERE epic_id = 'RCP-1' AND kind = 'set' ORDER BY created_at DESC, id DESC LIMIT 1",
      )
      .get() as { id: string };
    expect((await ownerUndo(firstAdd.body.mutation_id as string)).status).toBe(200);
    expect(status(id)).toBe('planning');
    expect(
      sql().prepare('SELECT id FROM planning_approvals WHERE id = ?').get(firstApproval.id),
    ).toBeUndefined();
    expect((await ownerAnswer(scopeQuestion.id, 'Add')).status).toBe(200);
    const approval = sql()
      .prepare(
        "SELECT id, decision_id, documents_json, invalidated_at FROM planning_approvals WHERE epic_id = 'RCP-1' AND kind = 'set' ORDER BY created_at DESC, id DESC LIMIT 1",
      )
      .get() as {
      id: string;
      decision_id: string;
      documents_json: string;
      invalidated_at: string | null;
    };
    expect(approval.decision_id).toEqual(expect.any(String));
    for (const name of ['spec.md', 'plan.md']) {
      const put = expectOk(
        await h.call('put_document', {
          item_id: 'RCP-1',
          name,
          kind: 'planning',
          content_text: `# ${name}\nScope decision ${approval.decision_id}`,
          reopen_approval: true,
          reason: 'Incorporate the owner-approved Add scope decision.',
          run_id: lead,
        }),
      );
      expect(put.structured.document_version_id).toEqual(expect.any(String));
      const row = sql()
        .prepare('SELECT documents_json, invalidated_at FROM planning_approvals WHERE id = ?')
        .get(approval.id) as { documents_json: string; invalidated_at: string | null };
      expect(row.invalidated_at).toBeNull();
      expect(JSON.parse(row.documents_json)).toContainEqual({
        name,
        document_version_id: put.structured.document_version_id,
      });
      expect(pageTicketFacts(h.server.runtime.db, [id]).get(id)?.facts.scope_passed).toBe(true);
    }
    expectOk(
      await h.call('put_document', {
        item_id: 'RCP-1',
        name: 'spec.md',
        kind: 'planning',
        content_text: '# spec.md\nNo decision citation',
        reopen_approval: true,
        reason: 'Change the approved design beyond the Add decision.',
        run_id: lead,
      }),
    );
    expect(
      sql().prepare('SELECT invalidated_at FROM planning_approvals WHERE id = ?').get(approval.id),
    ).toMatchObject({ invalidated_at: expect.any(String) });
    expect(pageTicketFacts(h.server.runtime.db, [id]).get(id)?.facts.scope_passed).toBe(false);
    expect(
      evaluate(h.server.runtime.db, id, h.server.runtime.clock().toISOString()).next_action,
    ).toContain('Scope pass voided by a change to approved epic design');
  });

  it.each([
    ['planning_gap', 'planning_gap'],
    ['execution_miss', 'execution_miss'],
    [undefined, 'planning_gap'],
  ] as const)('tags and counts a mid-epic %s owner question', async (cause, expectedCause) => {
    const lead = expectOk(await h.call('claim_lead', { id: 'RCP-1', agent_label: 'producer' }))
      .structured.run_id as string;
    const asked = expectOk(
      await h.call('ask_owner', {
        id: 'RCP-1',
        run_id: lead,
        question: 'Should the board include this detail?',
        context: 'The epic is being built and the plan did not settle this detail.',
        why_it_matters: 'The owner must decide the boundary.',
        options: [
          {
            label: 'Include',
            description: 'Include the detail.',
            consequences: 'The build proceeds.',
            recommended: true,
          },
          {
            label: 'Defer',
            description: 'Defer the detail.',
            consequences: 'The build proceeds without it.',
          },
        ],
        recommendation_reason: 'This stays within the outcome.',
        gap: {
          kind: 'non_action',
          category: 'work_scope',
          choice: 'Include the detail',
          boundary: 'Owner choice',
        },
        ...(cause ? { mid_epic_cause: cause } : {}),
      }),
    ).structured.question_id as string;
    expect(
      sql().prepare('SELECT mid_epic_cause FROM questions WHERE id = ?').get(asked),
    ).toMatchObject({ mid_epic_cause: expectedCause });
    expectOk(
      await h.call('update_item', {
        id: 'RCP-1',
        expected_version: (
          sql().prepare("SELECT version FROM items WHERE id = 'RCP-1'").get() as {
            version: number;
          }
        ).version,
        postmortem: {},
      }),
    );
    const summary = sql()
      .prepare("SELECT signals FROM epic_postmortems WHERE epic_id = 'RCP-1'")
      .get() as { signals: string };
    expect(JSON.parse(summary.signals)[`owner_questions.${expectedCause}`]).toBe(1);
  });
});
