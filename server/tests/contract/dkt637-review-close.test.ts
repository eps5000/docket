import { afterEach, beforeEach, expect, it } from 'vitest';
import { ownerNeedsYouCount, type NeedsYouResponse } from '@docket/shared';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { computeFacts } from '../../src/domain/workflow/facts.js';
import { applyTransitions } from '../../src/domain/workflow/transitions.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { saveWorkflowEdit } from '../../src/domain/agent-files.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning,build,release' } });
});
afterEach(async () => h.close());

const sql = () => h.server.runtime.db.sqlite;
const state = (id: string) =>
  evaluate(h.server.runtime.db, id, h.server.runtime.clock().toISOString(), {
    config: h.server.runtime.config,
  });
const storedStatus = (id: string) =>
  (sql().prepare('SELECT status FROM items WHERE id = ?').get(id) as { status: string }).status;

async function releaseFixture() {
  const epic = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: 'Review environment closes this epic',
        status: 'planning',
        outcome_md: 'Complete the integrated release on the review environment.',
        acceptance: ['Integrated journey passes on a disposable instance.'],
      }),
    ).structured.item as { id: string }
  ).id;
  const ticket = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Implementation',
        title: 'Finished build',
        epic,
        status: 'planning',
        outcome_md: 'Build the feature.',
        acceptance: ['Build is checked.'],
        shared: 'none',
      }),
    ).structured.item as { id: string }
  ).id;
  const runId = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }))
    .structured.run_id as string;
  sql().prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)').run(epic);
  sql().prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(epic);
  sql().prepare("UPDATE items SET status = 'done' WHERE id = ?").run(ticket);
  return { epic, ticket, runId };
}

function reconcile(id: string) {
  h.server.runtime.write.run(
    { actor: OWNER_ACTOR, operation: 'review evidence arrived', args: {} },
    (w) => {
      const event_seq = w.event({
        type: 'note.added',
        summary: 'Review evidence arrived',
        item_id: id,
        project_key: 'RCP',
      });
      return applyTransitions(w, [id], { event_seq }, w.now, h.server.runtime.config);
    },
  );
}

async function ownerApi() {
  const unlock = await h.server.app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  const cookie = `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`;
  return async (path: string, body: unknown) =>
    h.server.app.request(`${ORIGIN}${path}`, {
      method: 'POST',
      headers: {
        cookie,
        'x-docket-csrf': cookies.docket_csrf!.value,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
}

it('closes a no-review epic after evidenced review-environment checks with no production proof', async () => {
  const { epic, runId } = await releaseFixture();
  const packet = await h.call('submit_packet', {
    id: epic,
    run_id: runId,
    estimate: '5 min',
    built_from_commit: 'a'.repeat(40),
    how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
    checked: [],
  });
  expect(packet.structuredContent).toMatchObject({ code: 'validation' });
  expect(packet.content.find((part) => part.type === 'text')?.text).toContain(
    'review environment or a disposable instance',
  );
  expect(packet.content.find((part) => part.type === 'text')?.text).not.toContain(
    'Production smoke',
  );
  sql()
    .prepare('UPDATE items SET owner_steps = ? WHERE id = ?')
    .run(
      JSON.stringify([
        {
          kind: 'host_install',
          target: 'tools/docket-chats',
          text: 'Install runner after a later Update.',
          source: 'declared',
        },
      ]),
      epic,
    );
  expectOk(
    await h.call('set_checks', {
      id: epic,
      run_id: runId,
      checks: [
        {
          text: 'Integrated journey on disposable instance',
          state: 'pass',
          evidence: 'Disposable instance: journey passed.',
        },
      ],
    }),
  );
  reconcile(epic);
  expect(storedStatus(epic)).toBe('done');
  expect(state(epic).pending_steps ?? []).toEqual([]);
  expect(sql().prepare('SELECT owner_steps FROM items WHERE id = ?').get(epic)).toMatchObject({
    owner_steps: expect.stringContaining('tools/docket-chats'),
  });
});

it('closes an accepted epic on the review environment without promotion or production smoke', async () => {
  const { epic, runId } = await releaseFixture();
  const review = expectOk(
    await h.call('declare_human_review', {
      id: epic,
      items: ['Walk the integrated journey'],
      run_id: runId,
    }),
  ).structured.human_review as { id: string }[];
  expectOk(
    await h.call('set_checks', {
      id: epic,
      run_id: runId,
      checks: [
        {
          text: 'Integrated journey on docket-dev',
          state: 'pass',
          evidence: 'docket-dev: journey passed.',
        },
      ],
    }),
  );
  expectOk(
    await h.call('submit_packet', {
      id: epic,
      run_id: runId,
      estimate: '5 min',
      built_from_commit: 'a'.repeat(40),
      how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
      checked: [],
    }),
  );
  const owner = await ownerApi();
  const answer = await owner(`/api/review/${epic}/decisions`, {
    round: 1,
    verdicts: [{ hr_item_id: review[0]!.id, kind: 'approve' }],
  });
  expect(answer.status).toBe(200);
  reconcile(epic);
  expect(storedStatus(epic)).toBe('done');
  expect(state(epic).substatus).not.toBe('promoting');
});

it('moves an epic waiting only on historical Production smoke without passing that check', async () => {
  const { epic, runId } = await releaseFixture();
  const check = (
    expectOk(
      await h.call('set_checks', {
        id: epic,
        run_id: runId,
        checks: [
          {
            text: 'Integrated journey on shared Dev',
            state: 'pass',
            evidence: 'Shared Dev journey passed.',
          },
          { text: 'Production smoke', state: 'todo' },
        ],
      }),
    ).structured.checks as { id: string; text: string }[]
  ).find((row) => row.text === 'Production smoke')!;
  reconcile(epic);
  expect(storedStatus(epic)).toBe('done');
  expect(
    sql().prepare('SELECT state, evidence FROM agent_checks WHERE id = ?').get(check.id),
  ).toEqual({
    state: 'todo',
    evidence: null,
  });
});

it('shows no production wait or Docket Update ask in Needs you, its count, or the epic state', async () => {
  const { epic, runId } = await releaseFixture();
  sql()
    .prepare('UPDATE items SET owner_steps = ? WHERE id = ?')
    .run(
      JSON.stringify([
        {
          kind: 'release_review',
          target: 'production_smoke',
          text: 'Update production and verify there.',
          source: 'declared',
        },
      ]),
      epic,
    );
  h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test_notes', args: {} }, (w) =>
    saveWorkflowEdit(w, {
      project: 'RCP',
      content_md: '# Workflow\n\n## Switches\n- Production updates: owner\n',
      note: null,
      author: 'owner',
      how: 'You saved',
    }),
  );
  expectOk(
    await h.call('set_checks', {
      id: epic,
      run_id: runId,
      checks: [{ text: 'Production smoke', state: 'todo' }],
    }),
  );
  const response = await h.server.request('/api/needs-you?scope=all');
  expect(response.status).toBe(200);
  const body = (await response.json()) as NeedsYouResponse;
  expect(
    body.owner_actions?.filter(
      (action) =>
        String(action.kind) === 'production' || /update production/i.test(action.action_text),
    ),
  ).toEqual([]);
  expect(ownerNeedsYouCount(body)).toBe(body.owner_actions?.length);
  const digest = expectOk(await h.call('get_digest', { project: 'RCP' })).structured as {
    owner: { rows: { kind: string; text: string }[] };
  };
  expect(
    digest.owner.rows.filter(
      (row) => row.kind === 'production' || /update production/i.test(row.text),
    ),
  ).toEqual([]);
  expect(state(epic).owner_step?.text ?? '').not.toMatch(/update production/i);
  expect(state(epic).pending_steps ?? []).not.toEqual(
    expect.arrayContaining([expect.objectContaining({ kind: 'production_smoke' })]),
  );
  const overview = await h.server.request('/api/overview?scope=RCP');
  expect(overview.status).toBe(200);
  const ahead = ((await overview.json()) as { owner_steps_ahead: { rows: { target: string }[] } })
    .owner_steps_ahead;
  expect(ahead.rows.some((row) => row.target === 'production_smoke')).toBe(false);
});

it('keeps an open owner question in Needs you while release checks pass', async () => {
  const { epic, runId } = await releaseFixture();
  const now = h.server.runtime.clock().toISOString();
  sql()
    .prepare(
      'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    )
    .run('q_dkt637_open', epic, 'Choose the review path', 'producer', now, now);
  expectOk(
    await h.call('set_checks', {
      id: epic,
      run_id: runId,
      checks: [
        { text: 'Disposable journey', state: 'pass', evidence: 'Passed in disposable container.' },
      ],
    }),
  );
  reconcile(epic);
  expect(storedStatus(epic)).not.toBe('done');
  expect(
    computeFacts(h.server.runtime.db, epic, now, { config: h.server.runtime.config })
      .owner_question_open,
  ).toBe(true);
  const response = await h.server.request('/api/needs-you?scope=all');
  expect(JSON.stringify(await response.json())).toContain('Choose the review path');
});

it('does not finish when a later declared review item is undecided', async () => {
  const { epic, runId } = await releaseFixture();
  const review = expectOk(
    await h.call('declare_human_review', {
      id: epic,
      items: ['Review packet A'],
      run_id: runId,
    }),
  ).structured.human_review as { id: string }[];
  expectOk(
    await h.call('submit_packet', {
      id: epic,
      run_id: runId,
      estimate: '5 min',
      built_from_commit: 'a'.repeat(40),
      how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
      checked: [],
    }),
  );
  const now = h.server.runtime.clock().toISOString();
  sql()
    .prepare(
      "INSERT INTO hr_items (id,item_id,position,text,state,added_by,created_at,updated_at) VALUES (?,?,1,'Review packet B','declared','owner',?,?)",
    )
    .run('hr_dkt637_later', epic, now, now);
  const owner = await ownerApi();
  expect(
    (
      await owner(`/api/review/${epic}/decisions`, {
        round: 1,
        verdicts: [{ hr_item_id: review[0]!.id, kind: 'approve' }],
      })
    ).status,
  ).toBe(200);
  reconcile(epic);
  expect(storedStatus(epic)).not.toBe('done');
  expect(
    computeFacts(h.server.runtime.db, epic, now, { config: h.server.runtime.config })
      .no_undecided_human_review,
  ).toBe(false);
  expect(state(epic)).toMatchObject({ substatus: 'release_checks', next_owner: 'producer' });
  expect(state(epic).next_action).toContain('Review packet B');
  expectOk(
    await h.call('submit_packet', {
      id: epic,
      run_id: runId,
      estimate: '5 min',
      built_from_commit: 'a'.repeat(40),
      how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
      checked: [],
    }),
  );
});

it('requires a completed Build ticket even when all other tickets were canceled', async () => {
  const { epic, ticket, runId } = await releaseFixture();
  sql().prepare("UPDATE items SET status = 'canceled' WHERE id = ?").run(ticket);
  expectOk(
    await h.call('set_checks', {
      id: epic,
      run_id: runId,
      checks: [
        { text: 'Disposable journey', state: 'pass', evidence: 'Passed on the disposable copy.' },
      ],
    }),
  );
  reconcile(epic);
  expect(storedStatus(epic)).not.toBe('done');
  expect(state(epic).next_action).toMatch(/cancel the epic or add work/i);
});

it('names every remaining epic work step before closing on a review environment', async () => {
  const { epic, runId } = await releaseFixture();
  const names = [
    'Recheck the first journey',
    'Record the second result',
    'Finish the third follow-up',
  ];
  expectOk(
    await h.call('set_plan', {
      id: epic,
      run_id: runId,
      steps: names.map((text) => ({ text })),
    }),
  );
  const next = state(epic);
  expect(next).toMatchObject({ status: 'progress', next_owner: 'producer' });
  for (const name of names) expect(next.next_action).toContain(name);
  reconcile(epic);
  expect(storedStatus(epic)).not.toBe('done');
});

it('does not turn an old planning pass fresh by renaming or moving its check', async () => {
  const { epic, ticket, runId } = await releaseFixture();
  sql().prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(ticket);
  const check = (
    expectOk(
      await h.call('set_checks', {
        id: epic,
        run_id: runId,
        checks: [
          { text: 'Planning journey', state: 'pass', evidence: 'Passed before Build finished.' },
        ],
      }),
    ).structured.checks as { id: string }[]
  )[0]!;
  h.server.clock.advance(1_000);
  sql()
    .prepare("UPDATE items SET status = 'done', closed_at = ? WHERE id = ?")
    .run(h.server.clock.now().toISOString(), ticket);
  reconcile(epic);
  expect(storedStatus(epic)).not.toBe('done');
  expectOk(
    await h.call('set_checks', {
      id: epic,
      run_id: runId,
      checks: [{ id: check.id, text: 'Planning journey renamed' }],
    }),
  );
  reconcile(epic);
  expect(storedStatus(epic)).not.toBe('done');
  expect(state(epic).next_action).toContain('Planning journey renamed');
  expect(state(epic).next_action).toMatch(/fresh.*evidence/i);
  expectOk(
    await h.call('update_check', {
      id: epic,
      run_id: runId,
      check_id: check.id,
      state: 'pass',
      evidence: 'Rechecked after Build on the disposable copy.',
    }),
  );
  reconcile(epic);
  expect(storedStatus(epic)).toBe('done');
});

it('names an evidence-free pass and gives the producer a precise way to clear it', async () => {
  const { epic, runId } = await releaseFixture();
  const check = (
    expectOk(
      await h.call('set_checks', {
        id: epic,
        run_id: runId,
        checks: [{ text: 'Integrated disposable journey', state: 'pass' }],
      }),
    ).structured.checks as { id: string }[]
  )[0]!;
  expect(state(epic).next_owner).toBe('producer');
  expect(state(epic).next_action).toContain('Integrated disposable journey');
  expect(state(epic).next_action).toMatch(/record.*evidence/i);
  const refusal = await h.call('set_status', { id: epic, run_id: runId, status: 'done' });
  expect(refusal.structuredContent).toMatchObject({ code: 'release_gates' });
  expect(refusal.content.find((part) => part.type === 'text')?.text).toContain(
    'Integrated disposable journey',
  );
  expectOk(
    await h.call('update_check', {
      id: epic,
      run_id: runId,
      check_id: check.id,
      state: 'pass',
      evidence: 'Passed on the review environment.',
    }),
  );
  reconcile(epic);
  expect(storedStatus(epic)).toBe('done');
});

it('reopens approved review items after new Build work changes an accepted epic', async () => {
  const { epic, ticket, runId } = await releaseFixture();
  const review = expectOk(
    await h.call('declare_human_review', {
      id: epic,
      items: ['Review the integrated journey'],
      run_id: runId,
    }),
  ).structured.human_review as { id: string }[];
  // Keep the epic in Release after acceptance while an after-review check is
  // open. The newly completed Build work then needs a replacement owner round.
  expectOk(
    await h.call('set_checks', {
      id: epic,
      run_id: runId,
      checks: [{ text: 'After-review integrated check', after_review: true }],
    }),
  );
  expectOk(
    await h.call('submit_packet', {
      id: epic,
      run_id: runId,
      estimate: '5 min',
      built_from_commit: 'a'.repeat(40),
      how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
      checked: [],
    }),
  );
  const owner = await ownerApi();
  expect(
    (
      await owner(`/api/review/${epic}/decisions`, {
        round: 1,
        verdicts: [{ hr_item_id: review[0]!.id, kind: 'approve' }],
      })
    ).status,
  ).toBe(200);
  sql().prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(ticket);
  reconcile(epic);
  h.server.clock.advance(1_000);
  sql()
    .prepare("UPDATE items SET status = 'done', closed_at = ? WHERE id = ?")
    .run(h.server.clock.now().toISOString(), ticket);
  reconcile(epic);
  expect(state(epic).next_action).toMatch(/review.*again.*Build/i);
  expectOk(
    await h.call('submit_packet', {
      id: epic,
      run_id: runId,
      estimate: '5 min',
      built_from_commit: 'b'.repeat(40),
      how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
      checked: [],
    }),
  );
  expect(sql().prepare('SELECT state FROM hr_items WHERE id = ?').get(review[0]!.id)).toMatchObject(
    { state: 'ready' },
  );
});

it('does not treat an approval recorded before the last Build close as final acceptance', async () => {
  const { epic, ticket, runId } = await releaseFixture();
  const review = expectOk(
    await h.call('declare_human_review', {
      id: epic,
      items: ['Review the final build'],
      run_id: runId,
    }),
  ).structured.human_review as { id: string }[];
  expectOk(
    await h.call('submit_packet', {
      id: epic,
      run_id: runId,
      estimate: '5 min',
      built_from_commit: 'a'.repeat(40),
      how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
      checked: [],
    }),
  );
  const afterAcceptance = new Date(h.server.clock.now().getTime() + 1_000).toISOString();
  sql().prepare('UPDATE items SET closed_at = ? WHERE id = ?').run(afterAcceptance, ticket);
  const owner = await ownerApi();
  expect(
    (
      await owner(`/api/review/${epic}/decisions`, {
        round: 1,
        verdicts: [{ hr_item_id: review[0]!.id, kind: 'approve' }],
      })
    ).status,
  ).toBe(200);
  reconcile(epic);
  expect(storedStatus(epic)).not.toBe('done');
  expect(
    computeFacts(h.server.runtime.db, epic, h.server.runtime.clock().toISOString(), {
      config: h.server.runtime.config,
    }).owner_accepted,
  ).toBe(false);
});

it.each(['Implementation', 'Bug'] as const)(
  'keeps a grandfathered Review epic in Review when a %s is added during its open packet',
  async (type) => {
    const { epic, runId } = await releaseFixture();
    const review = expectOk(
      await h.call('declare_human_review', {
        id: epic,
        items: ['Review integrated release'],
        run_id: runId,
      }),
    ).structured.human_review as { id: string }[];
    expectOk(
      await h.call('set_checks', {
        id: epic,
        run_id: runId,
        checks: [{ text: 'Disposable journey', state: 'pass', evidence: 'Passed in container.' }],
      }),
    );
    expectOk(
      await h.call('submit_packet', {
        id: epic,
        run_id: runId,
        estimate: '5 min',
        built_from_commit: 'a'.repeat(40),
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
        checked: [],
      }),
    );
    expect(storedStatus(epic)).toBe('review');
    const now = h.server.runtime.clock().toISOString();
    sql()
      .prepare(
        "INSERT INTO items (id,project_key,type,title,status,priority,version,epic_id,created_at,updated_at) VALUES (?,'RCP',?,'New work','planning',2,1,?,?,?)",
      )
      .run(`RCP-new-${type}`, type, epic, now, now);
    reconcile(epic);
    expect(storedStatus(epic)).toBe('review');
    const owner = await ownerApi();
    expect(
      (
        await owner(`/api/review/${epic}/decisions`, {
          round: 1,
          verdicts: [{ hr_item_id: review[0]!.id, kind: 'approve' }],
        })
      ).status,
    ).toBe(200);
    reconcile(epic);
    expect(storedStatus(epic)).toBe('progress');
    expect(state(epic).substatus).toBe('building');
  },
);

it('replaces an outdated open round in one producer submission without an owner note', async () => {
  const { epic, ticket, runId } = await releaseFixture();
  expectOk(
    await h.call('declare_human_review', {
      id: epic,
      items: ['Review the final Build'],
      run_id: runId,
    }),
  );
  expectOk(
    await h.call('set_checks', {
      id: epic,
      run_id: runId,
      checks: [{ text: 'Disposable journey', state: 'pass', evidence: 'Passed in container.' }],
    }),
  );
  expectOk(
    await h.call('submit_packet', {
      id: epic,
      run_id: runId,
      estimate: '5 min',
      built_from_commit: 'a'.repeat(40),
      how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
      checked: [],
    }),
  );
  const packet = sql().prepare('SELECT id FROM packets WHERE item_id = ?').get(epic) as {
    id: string;
  };
  h.server.clock.advance(1_000);
  sql()
    .prepare('UPDATE items SET closed_at = ? WHERE id = ?')
    .run(h.server.clock.now().toISOString(), ticket);
  reconcile(epic);
  const page = await h.server.request(`/api/review/${epic}`);
  expect(page.status).toBe(200);
  expect(((await page.json()) as { packet: { stale: boolean } }).packet.stale).toBe(true);
  expect(state(epic).next_owner).toBe('producer');
  expect(state(epic).next_action).toMatch(/replace.*round 1/i);
  const replacement = expectOk(await h.call('submit_packet', {
    id: epic,
    run_id: runId,
    estimate: '5 min',
    built_from_commit: 'b'.repeat(40),
    how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
    checked: [],
  }));
  expect(replacement.structured.round).toBe(2);
  expect(sql().prepare('SELECT state FROM packets WHERE id = ?').get(packet.id)).toMatchObject({
    state: 'withdrawn',
  });
  expect(sql().prepare('SELECT count(*) AS n FROM owner_notes WHERE item_id = ?').get(epic)).toMatchObject({ n: 0 });
  expect(sql().prepare("SELECT json_extract(data, '$.reason') AS reason FROM events WHERE item_id = ? AND type = 'packet.withdrawn' ORDER BY seq DESC LIMIT 1").get(epic)).toMatchObject({ reason: 'replaced' });
  expect(sql().prepare("SELECT summary FROM events WHERE item_id = ? AND type = 'packet.submitted' ORDER BY seq DESC LIMIT 1").get(epic)).toMatchObject({ summary: expect.stringMatching(/replaces round 1 because Build changed/i) });
  const owner = await ownerApi();
  expect((await owner(`/api/review/${epic}/decisions`, { round: 1, verdicts: [] })).status).toBe(409);
});

it('resubmits deferred review items after later Build completion without redeclaring them', async () => {
  const { epic, ticket, runId } = await releaseFixture();
  const review = expectOk(
    await h.call('declare_human_review', {
      id: epic,
      items: ['Review the final Build'],
      run_id: runId,
    }),
  ).structured.human_review as { id: string }[];
  expectOk(
    await h.call('set_checks', {
      id: epic,
      run_id: runId,
      checks: [{ text: 'Disposable journey', state: 'pass', evidence: 'Passed in container.' }],
    }),
  );
  expectOk(
    await h.call('submit_packet', {
      id: epic,
      run_id: runId,
      estimate: '5 min',
      built_from_commit: 'a'.repeat(40),
      how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
      checked: [],
    }),
  );
  const owner = await ownerApi();
  expect(
    (
      await owner(`/api/review/${epic}/decisions`, {
        round: 1,
        verdicts: [{ hr_item_id: review[0]!.id, kind: 'defer' }],
      })
    ).status,
  ).toBe(200);
  h.server.clock.advance(1_000);
  sql()
    .prepare('UPDATE items SET closed_at = ? WHERE id = ?')
    .run(h.server.clock.now().toISOString(), ticket);
  reconcile(epic);
  expect(state(epic).next_action).toMatch(/deferred.*hr_item_ids/i);
  const omitted = await h.call('submit_packet', {
    id: epic, run_id: runId, estimate: '5 min', built_from_commit: 'b'.repeat(40),
    how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'], checked: [],
  });
  expect(omitted.structuredContent).toMatchObject({ code: 'validation' });
  expectOk(
    await h.call('submit_packet', {
      id: epic,
      run_id: runId,
      estimate: '5 min',
      built_from_commit: 'b'.repeat(40),
      how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
      checked: [],
      hr_item_ids: [review[0]!.id],
    }),
  );
  expect(sql().prepare('SELECT state FROM hr_items WHERE id = ?').get(review[0]!.id)).toMatchObject(
    { state: 'ready' },
  );
});

it('never reopens a Done epic for a child completed afterward', async () => {
  const { epic, ticket, runId } = await releaseFixture();
  const review = expectOk(
    await h.call('declare_human_review', {
      id: epic,
      items: ['Review final Build'],
      run_id: runId,
    }),
  ).structured.human_review as { id: string }[];
  expectOk(
    await h.call('set_checks', {
      id: epic,
      run_id: runId,
      checks: [{ text: 'Disposable journey', state: 'pass', evidence: 'Passed in container.' }],
    }),
  );
  expectOk(
    await h.call('submit_packet', {
      id: epic,
      run_id: runId,
      estimate: '5 min',
      built_from_commit: 'a'.repeat(40),
      how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
      checked: [],
    }),
  );
  const owner = await ownerApi();
  expect(
    (
      await owner(`/api/review/${epic}/decisions`, {
        round: 1,
        verdicts: [{ hr_item_id: review[0]!.id, kind: 'approve' }],
      })
    ).status,
  ).toBe(200);
  reconcile(epic);
  expect(storedStatus(epic)).toBe('done');
  h.server.clock.advance(1_000);
  sql()
    .prepare('UPDATE items SET closed_at = ? WHERE id = ?')
    .run(h.server.clock.now().toISOString(), ticket);
  reconcile(epic);
  expect(storedStatus(epic)).toBe('done');
  expect(state(epic).status).toBe('done');
  expect(
    computeFacts(h.server.runtime.db, epic, h.server.runtime.clock().toISOString(), {
      config: h.server.runtime.config,
    }).review_bug_closed_since_packet,
  ).toBe(false);
  const needs = await h.server.request('/api/needs-you?scope=all');
  expect(JSON.stringify(await needs.json())).not.toContain(epic);
  const refused = await h.call('submit_packet', {
    id: epic,
    run_id: runId,
    estimate: '5 min',
    built_from_commit: 'b'.repeat(40),
    how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
    checked: [],
  });
  expect(refused.structuredContent).toMatchObject({ code: 'validation' });
  expect(refused.content.find((part) => part.type === 'text')?.text).toMatch(/already done/i);
});

it('names the owner and exact question when that is the only remaining release hold', async () => {
  const { epic, runId } = await releaseFixture();
  const now = h.server.runtime.clock().toISOString();
  sql()
    .prepare(
      'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    )
    .run('q_dkt637_only', epic, 'Which review path should we use?', 'producer', now, now);
  expectOk(
    await h.call('set_checks', {
      id: epic,
      run_id: runId,
      checks: [{ text: 'Disposable journey', state: 'pass', evidence: 'Passed in container.' }],
    }),
  );
  const next = state(epic);
  expect(next.next_owner).toBe('owner');
  expect(next.next_action).toContain('Which review path should we use?');
});

it('keeps producer check work primary while an owner question remains visible', async () => {
  const { epic, runId } = await releaseFixture();
  const now = h.server.runtime.clock().toISOString();
  sql().prepare(
    'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
  ).run('q_dkt637_both', epic, 'Which review path should we use?', 'producer', now, now);
  expectOk(await h.call('set_checks', {
    id: epic, run_id: runId, checks: [{ text: 'Disposable journey', state: 'todo' }],
  }));
  const next = state(epic);
  expect(next.next_owner).toBe('producer');
  expect(next.next_action).toContain('Disposable journey');
  expect(next.next_action).toContain('Which review path should we use?');
  const needs = await h.server.request('/api/needs-you?scope=all');
  expect(JSON.stringify(await needs.json())).toContain('Which review path should we use?');
});

it('needs every pass evidenced and a no-review pass after the last Build ticket', async () => {
  const { epic, ticket, runId } = await releaseFixture();
  expectOk(
    await h.call('set_checks', {
      id: epic,
      run_id: runId,
      checks: [
        { text: 'Planning check', state: 'pass', evidence: 'Earlier disposable check.' },
        { text: 'Second journey', state: 'pass' },
      ],
    }),
  );
  sql()
    .prepare("UPDATE agent_checks SET updated_at = '2000-01-01T00:00:00.000Z' WHERE item_id = ?")
    .run(epic);
  sql().prepare("UPDATE items SET closed_at = '2000-02-01T00:00:00.000Z' WHERE id = ?").run(ticket);
  reconcile(epic);
  expect(storedStatus(epic)).not.toBe('done');
  expectOk(
    await h.call('set_checks', {
      id: epic,
      run_id: runId,
      mode: 'replace',
      checks: [
        { text: 'Planning check', state: 'pass', evidence: 'Earlier disposable check.' },
        {
          text: 'Second journey',
          state: 'pass',
          evidence: 'Second journey on disposable container.',
        },
      ],
    }),
  );
  reconcile(epic);
  expect(storedStatus(epic)).toBe('done');
});

it('does not mistake a disposable-copy check for the canonical production check', async () => {
  const { epic, runId } = await releaseFixture();
  expectOk(
    await h.call('set_checks', {
      id: epic,
      run_id: runId,
      checks: [
        { text: 'Disposable journey', state: 'pass', evidence: 'Passed on disposable copy.' },
        { text: 'Production smoke tests pass on the disposable copy', state: 'fail' },
      ],
    }),
  );
  reconcile(epic);
  expect(storedStatus(epic)).not.toBe('done');
});

it('names unfinished after-review work and its agent after acceptance', async () => {
  const { epic, runId } = await releaseFixture();
  const review = expectOk(
    await h.call('declare_human_review', {
      id: epic,
      items: ['Walk the integrated journey'],
      run_id: runId,
    }),
  ).structured.human_review as { id: string }[];
  expectOk(
    await h.call('set_checks', {
      id: epic,
      run_id: runId,
      checks: [{ text: 'Post-acceptance review-environment check', after_review: true }],
    }),
  );
  expectOk(
    await h.call('submit_packet', {
      id: epic,
      run_id: runId,
      estimate: '5 min',
      built_from_commit: 'a'.repeat(40),
      how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
      checked: [],
    }),
  );
  const owner = await ownerApi();
  expect(
    (
      await owner(`/api/review/${epic}/decisions`, {
        round: 1,
        verdicts: [{ hr_item_id: review[0]!.id, kind: 'approve' }],
      })
    ).status,
  ).toBe(200);
  const next = state(epic);
  expect(next.status).not.toBe('done');
  expect(next.next_owner).not.toBe('owner');
  expect(next.next_action).toContain('Post-acceptance review-environment check');
  expect(next.next_action).not.toContain('packet');
});
