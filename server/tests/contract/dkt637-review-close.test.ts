import { afterEach, beforeEach, expect, it } from 'vitest';
import { ownerNeedsYouCount, type NeedsYouResponse } from '@docket/shared';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { computeFacts } from '../../src/domain/workflow/facts.js';
import { applyTransitions } from '../../src/domain/workflow/transitions.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { readContext } from '../../src/domain/contracts.js';
import { epicHeadlines } from '../../src/domain/epic-headline-read.js';
import { saveWorkflowEdit } from '../../src/domain/agent-files.js';
import { insertItem } from '../helpers.js';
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

it('DKT-549 closes an epic whose every review item moved to named later work', async () => {
  const { epic, runId } = await releaseFixture();
  const review = expectOk(
    await h.call('declare_human_review', {
      id: epic,
      run_id: runId,
      items: ['Check keyboard access', 'Check screen reader access'],
    }),
  ).structured.human_review as { id: string }[];
  expectOk(
    await h.call('set_checks', {
      id: epic,
      run_id: runId,
      checks: [
        {
          text: 'Integrated journey on disposable instance',
          state: 'pass',
          evidence: 'Fixture journey passed.',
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
  const response = await owner(`/api/review/${epic}/decisions`, {
    round: 1,
    verdicts: review.map((row) => ({
      hr_item_id: row.id,
      kind: 'defer',
      move: {
        reason: 'Complete in a dedicated accessibility ticket',
        destination: { create_ticket: true },
      },
    })),
  });
  expect(response.status).toBe(200);
  reconcile(epic);
  expect(storedStatus(epic)).toBe('done');
  expect(state(epic).next_action).toBeNull();
  expect(
    sql().prepare('SELECT count(*) AS n FROM release_promotions WHERE epic_id = ?').get(epic),
  ).toEqual({ n: 0 });
});

it('DKT-549 refuses an old tab bare Defer without changing the open review', async () => {
  const { epic, runId } = await releaseFixture();
  const [row] = expectOk(
    await h.call('declare_human_review', {
      id: epic,
      run_id: runId,
      items: ['Try the journey'],
    }),
  ).structured.human_review as { id: string }[];
  expectOk(
    await h.call('set_checks', {
      id: epic,
      run_id: runId,
      checks: [{ text: 'Disposable journey', state: 'pass', evidence: 'Passed in fixture.' }],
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
  const response = await owner(`/api/review/${epic}/decisions`, {
    round: 1,
    verdicts: [{ hr_item_id: row!.id, kind: 'defer', follow: 'none' }],
  });
  expect(response.status).toBe(400);
  expect((await response.text()).toLowerCase()).toContain('reload');
  expect(sql().prepare('SELECT state FROM hr_items WHERE id=?').get(row!.id)).toEqual({
    state: 'ready',
  });
  expect(
    sql().prepare('SELECT count(*) AS n FROM review_decisions WHERE hr_item_id=?').get(row!.id),
  ).toEqual({ n: 0 });
});

it('DKT-549 gives two earlier bare deferrals one owner placement action, then closes without another packet', async () => {
  const { epic, runId } = await releaseFixture();
  const review = expectOk(
    await h.call('declare_human_review', {
      id: epic,
      run_id: runId,
      items: ['Try one device', 'Try another device'],
    }),
  ).structured.human_review as { id: string }[];
  expectOk(
    await h.call('set_checks', {
      id: epic,
      run_id: runId,
      checks: [
        {
          text: 'Integrated journey on disposable instance',
          state: 'pass',
          evidence: 'Fixture journey passed.',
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
  // Production's earlier decisions are fixture history here. No transfer or
  // passed review is fabricated by the migration.
  const packet = sql().prepare('SELECT id FROM packets WHERE item_id = ?').get(epic) as {
    id: string;
  };
  const at = h.server.clock.now().toISOString();
  sql().prepare("UPDATE packets SET state='decided' WHERE id=?").run(packet.id);
  for (const [index, row] of review.entries()) {
    sql()
      .prepare('UPDATE hr_items SET state=?,last_decision=? WHERE id=?')
      .run(
        'deferred',
        JSON.stringify({ kind: 'defer', round: 1, at, note: null, result_ref: null }),
        row.id,
      );
    sql()
      .prepare(
        `INSERT INTO review_decisions
      (id,packet_id,hr_item_id,kind,follow,decided_at,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?)`,
      )
      .run(`rd_old_${index}`, packet.id, row.id, 'defer', 'none', at, at, at);
  }
  reconcile(epic);
  expect(state(epic).next_action).toMatch(/Owner: move the 2 deferred review items/);
  const ownerActions = async () => {
    const response = await h.server.request('/api/needs-you?scope=RCP');
    const body = (await response.json()) as { owner_actions: { item_id?: string; kind: string }[] };
    return body.owner_actions.filter((entry) => entry.item_id === epic);
  };
  expect(await ownerActions()).toMatchObject([{ kind: 'review' }]);
  const owner = await ownerApi();
  for (const [index, row] of review.entries()) {
    const response = await owner(`/api/deferred/${row.id}/follow-up`, {
      move: {
        reason: `Later device work ${index + 1}`,
        destination: { create_ticket: true },
      },
    });
    expect(response.status).toBe(200);
    if (index === 0) expect(await ownerActions()).toMatchObject([{ kind: 'review' }]);
  }
  reconcile(epic);
  expect(storedStatus(epic)).toBe('done');
  expect(await ownerActions()).toEqual([]);
  expect(sql().prepare('SELECT count(*) AS n FROM packets WHERE item_id=?').get(epic)).toEqual({
    n: 1,
  });
});

it('DKT-549 re-reviews only approved items after more Build work, leaving moved items resolved', async () => {
  const { epic, ticket, runId } = await releaseFixture();
  const review = expectOk(
    await h.call('declare_human_review', {
      id: epic,
      run_id: runId,
      items: ['Try the journey', 'Check keyboard access'],
    }),
  ).structured.human_review as { id: string }[];
  expectOk(
    await h.call('set_checks', {
      id: epic,
      run_id: runId,
      checks: [
        {
          text: 'Integrated journey on disposable instance',
          state: 'pass',
          evidence: 'Fixture journey passed.',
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
  // A later Build correction makes the first acceptance stale, but a durable move stays decided.
  sql().prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(ticket);
  const owner = await ownerApi();
  const decision = await owner(`/api/review/${epic}/decisions`, {
    round: 1,
    verdicts: [
      { hr_item_id: review[0]!.id, kind: 'approve' },
      {
        hr_item_id: review[1]!.id,
        kind: 'defer',
        move: { reason: 'Dedicated accessibility work', destination: { create_ticket: true } },
      },
    ],
  });
  expect(decision.status).toBe(200);
  sql()
    .prepare("UPDATE items SET status = 'done', closed_at = ? WHERE id = ?")
    .run(h.server.runtime.clock().toISOString(), ticket);
  sql()
    .prepare(
      "UPDATE packets SET created_at = '2020-01-01T00:00:00.000Z' WHERE item_id = ? AND round = 1",
    )
    .run(epic);
  reconcile(epic);
  expect(storedStatus(epic)).not.toBe('done');
  expect(state(epic).next_action).toContain('Try the journey');
  expect(state(epic).next_action).not.toContain(review[1]!.id);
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
  const included = sql()
    .prepare(
      'SELECT hr_item_id FROM packet_items WHERE packet_id = (SELECT id FROM packets WHERE item_id = ? AND round = 2)',
    )
    .all(epic) as { hr_item_id: string }[];
  expect(included.map((row) => row.hr_item_id)).toEqual([review[0]!.id]);
});

it('DKT-549 can re-review an approval from round one after a partial second round', async () => {
  const { epic, runId } = await releaseFixture();
  const review = expectOk(
    await h.call('declare_human_review', {
      id: epic,
      run_id: runId,
      items: ['Try the integrated journey', 'Try the export'],
    }),
  ).structured.human_review as { id: string }[];
  const packetArgs = {
    id: epic,
    run_id: runId,
    estimate: '5 min',
    built_from_commit: 'a'.repeat(40),
    how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
    checked: [],
  };
  expectOk(await h.call('submit_packet', packetArgs));
  const owner = await ownerApi();
  expect(
    (
      await owner(`/api/review/${epic}/decisions`, {
        round: 1,
        verdicts: [
          { hr_item_id: review[0]!.id, kind: 'approve' },
          { hr_item_id: review[1]!.id, kind: 'changes', into: 'bug', note: 'Fix export' },
        ],
      })
    ).status,
  ).toBe(200);
  const bug = sql()
    .prepare(
      "SELECT id FROM items WHERE epic_id = ? AND type = 'Bug' ORDER BY created_at DESC LIMIT 1",
    )
    .get(epic) as { id: string };
  h.server.clock.advance(1_000);
  sql()
    .prepare("UPDATE items SET status = 'done', closed_at = ? WHERE id = ?")
    .run(h.server.clock.now().toISOString(), bug.id);
  reconcile(epic);
  expectOk(
    await h.call('submit_packet', {
      ...packetArgs,
      built_from_commit: 'b'.repeat(40),
      hr_item_ids: [review[1]!.id],
    }),
  );
  const roundTwo = sql()
    .prepare(
      `SELECT pi.hr_item_id FROM packet_items pi JOIN packets p ON p.id = pi.packet_id
      WHERE p.item_id = ? AND p.round = 2`,
    )
    .all(epic) as { hr_item_id: string }[];
  expect(roundTwo.map((row) => row.hr_item_id)).toEqual([review[1]!.id]);
  expect(
    (
      await owner(`/api/review/${epic}/decisions`, {
        round: 2,
        verdicts: [{ hr_item_id: review[1]!.id, kind: 'approve' }],
      })
    ).status,
  ).toBe(200);
  reconcile(epic);
  expect(storedStatus(epic)).not.toBe('done');
  expect(state(epic).next_action).toContain('Try the integrated journey');
  expectOk(await h.call('submit_packet', { ...packetArgs, built_from_commit: 'c'.repeat(40) }));
  const roundThree = sql()
    .prepare(
      `SELECT pi.hr_item_id FROM packet_items pi JOIN packets p ON p.id = pi.packet_id
      WHERE p.item_id = ? AND p.round = 3`,
    )
    .all(epic) as { hr_item_id: string }[];
  expect(roundThree.map((row) => row.hr_item_id)).toEqual([review[0]!.id]);
});

it('DKT-549 names the after-review check after every review item moved', async () => {
  const { epic, runId } = await releaseFixture();
  const [review] = expectOk(
    await h.call('declare_human_review', {
      id: epic,
      run_id: runId,
      items: ['Try the mobile journey'],
    }),
  ).structured.human_review as { id: string }[];
  expectOk(
    await h.call('set_checks', {
      id: epic,
      run_id: runId,
      checks: [{ text: 'Record the follow-up journey', after_review: true }],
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
        verdicts: [
          {
            hr_item_id: review!.id,
            kind: 'defer',
            move: { reason: 'Separate work', destination: { create_ticket: true } },
          },
        ],
      })
    ).status,
  ).toBe(200);
  reconcile(epic);
  expect(storedStatus(epic)).not.toBe('done');
  expect(state(epic).next_owner).toBe('producer');
  expect(state(epic).next_action).toContain('Record the follow-up journey');
  expect(state(epic).next_action).not.toMatch(/send.*packet/i);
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
  expect(state(epic).next_action).toContain('After-review integrated check');
  expectOk(
    await h.call('set_checks', {
      id: epic,
      run_id: runId,
      mode: 'replace',
      checks: [
        {
          text: 'After-review integrated check',
          after_review: true,
          state: 'pass',
          evidence: 'Passed after the new Build.',
        },
      ],
    }),
  );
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
  'keeps a grandfathered Review epic above Planning when a %s is added during its open packet',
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
    expect(state(epic).status).not.toBe('planning');
    expect(state(epic).status).not.toBe('ready');
  },
);

it('replaces an outdated open round in one producer submission without an owner note', async () => {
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
  const stalePage = (await page.json()) as {
    packet: { stale: boolean };
    queue: { item_id: string }[];
  };
  expect(stalePage.packet.stale).toBe(true);
  expect(stalePage.queue.some((entry) => entry.item_id === epic)).toBe(false);
  expect(state(epic).next_owner).toBe('producer');
  expect(state(epic).next_action).toMatch(/replace.*round 1/i);
  expect(
    epicHeadlines(
      readContext(h.server.runtime.db, OWNER_ACTOR, h.server.runtime.clock().toISOString()),
      [epic],
      { config: h.server.runtime.config },
    ).get(epic)?.verdict,
  ).toBe('agents_on_it');
  const needs = await h.server.request('/api/needs-you?scope=all');
  const forYou = ((await needs.json()) as { for_you_now: { item_id: string; kind: string }[] })
    .for_you_now;
  expect(forYou.some((row) => row.item_id === epic && row.kind === 'packet')).toBe(false);
  const replacement = expectOk(
    await h.call('submit_packet', {
      id: epic,
      run_id: runId,
      estimate: '5 min',
      built_from_commit: 'b'.repeat(40),
      how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
      checked: [],
    }),
  );
  expect(replacement.structured.round).toBe(2);
  const current = await h.server.request(`/api/review/${epic}`);
  expect(current.status).toBe(200);
  expect(
    ((await current.json()) as { packet: { replaces_round?: number } }).packet.replaces_round,
  ).toBe(1);
  const previous = await h.server.request(`/api/review/${epic}?round=1`);
  expect(previous.status).toBe(200);
  expect(
    ((await previous.json()) as { packet: { withdrawn_reason?: string } }).packet.withdrawn_reason,
  ).toBe('replaced');
  expect(sql().prepare('SELECT state FROM packets WHERE id = ?').get(packet.id)).toMatchObject({
    state: 'withdrawn',
  });
  expect(
    sql().prepare('SELECT count(*) AS n FROM owner_notes WHERE item_id = ?').get(epic),
  ).toMatchObject({ n: 0 });
  expect(
    sql()
      .prepare(
        "SELECT json_extract(data, '$.reason') AS reason FROM events WHERE item_id = ? AND type = 'packet.withdrawn' ORDER BY seq DESC LIMIT 1",
      )
      .get(epic),
  ).toMatchObject({ reason: 'replaced' });
  expect(
    sql()
      .prepare(
        "SELECT summary FROM events WHERE item_id = ? AND type = 'packet.withdrawn' ORDER BY seq DESC LIMIT 1",
      )
      .get(epic),
  ).toMatchObject({ summary: expect.stringMatching(/^claude · producer replaced packet round 1/) });
  expect(
    sql()
      .prepare(
        "SELECT summary FROM events WHERE item_id = ? AND type = 'packet.submitted' ORDER BY seq DESC LIMIT 1",
      )
      .get(epic),
  ).toMatchObject({ summary: expect.stringMatching(/replaces round 1 because Build changed/i) });
  const owner = await ownerApi();
  expect(
    (
      await owner(`/api/review/${epic}/decisions`, {
        round: 1,
        verdicts: [{ hr_item_id: review[0]!.id, kind: 'approve' }],
      })
    ).status,
  ).toBe(409);
  const duplicate = await h.call('submit_packet', {
    id: epic,
    run_id: runId,
    estimate: '5 min',
    built_from_commit: 'b'.repeat(40),
    how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
    checked: [],
  });
  expect(duplicate.structuredContent).toMatchObject({
    code: 'validation',
    details: { reason: 'packet_open' },
  });
});

it('does not resubmit moved review items after later Build completion', async () => {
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
        verdicts: [
          {
            hr_item_id: review[0]!.id,
            kind: 'defer',
            move: {
              reason: 'Dedicated later work',
              destination: { create_ticket: true },
            },
          },
        ],
      })
    ).status,
  ).toBe(200);
  h.server.clock.advance(1_000);
  sql()
    .prepare('UPDATE items SET closed_at = ? WHERE id = ?')
    .run(h.server.clock.now().toISOString(), ticket);
  reconcile(epic);
  expect(state(epic).next_action ?? '').not.toMatch(/deferred.*hr_item_ids/i);
  const omitted = await h.call('submit_packet', {
    id: epic,
    run_id: runId,
    estimate: '5 min',
    built_from_commit: 'b'.repeat(40),
    how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
    checked: [],
  });
  expect(omitted.structuredContent).toMatchObject({ code: 'validation' });
  expect(sql().prepare('SELECT state FROM hr_items WHERE id = ?').get(review[0]!.id)).toMatchObject(
    { state: 'deferred' },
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
  sql()
    .prepare(
      'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    )
    .run('q_dkt637_both', epic, 'Which review path should we use?', 'producer', now, now);
  expectOk(
    await h.call('set_checks', {
      id: epic,
      run_id: runId,
      checks: [{ text: 'Disposable journey', state: 'todo' }],
    }),
  );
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

it('names an unfinished Build ticket instead of offering its open epic packet as the headline', async () => {
  const { epic, runId } = await releaseFixture();
  expectOk(
    await h.call('declare_human_review', {
      id: epic,
      items: ['Try the release on the review environment'],
      run_id: runId,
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
  const open = `${epic}-OPEN`;
  insertItem(h.server.runtime.db, { id: open, status: 'progress' });
  sql().prepare('UPDATE items SET epic_id=? WHERE id=?').run(epic, open);
  reconcile(epic);
  expect(state(epic).next_owner).toBe('implementer');
  const headline = epicHeadlines(
    readContext(h.server.runtime.db, OWNER_ACTOR, h.server.runtime.clock().toISOString()),
    [epic],
    { config: h.server.runtime.config },
  ).get(epic)!;
  expect(headline.verdict).toBe('agents_on_it');
  expect(headline.state).not.toBe('review');
});

it('shows a stalled agent headline when an open round survives after its producer stops', async () => {
  const { epic, runId } = await releaseFixture();
  expectOk(
    await h.call('declare_human_review', {
      id: epic,
      items: ['Try the release on the review environment'],
      run_id: runId,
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
  const open = `${epic}-OPEN`;
  insertItem(h.server.runtime.db, { id: open, status: 'progress' });
  sql().prepare('UPDATE items SET epic_id=? WHERE id=?').run(epic, open);
  sql()
    .prepare(
      "INSERT INTO agent_checks (id,item_id,position,text,state,after_review,added_by,created_at,updated_at) VALUES (?,?,0,'Review environment check','fail',0,'producer',?,?)",
    )
    .run(
      `chk_${epic}`,
      epic,
      h.server.clock.now().toISOString(),
      h.server.clock.now().toISOString(),
    );
  sql().prepare("UPDATE runs SET state='finished' WHERE id=?").run(runId);
  h.server.clock.advance(48 * 60 * 60_000);
  reconcile(epic);
  expect(state(epic).next_owner).toBe('implementer');
  const headline = epicHeadlines(
    readContext(h.server.runtime.db, OWNER_ACTOR, h.server.runtime.clock().toISOString()),
    [epic],
    { config: h.server.runtime.config },
  ).get(epic)!;
  expect(headline.state).toBe('alone');
  expect(headline.text).toBe('No agent is working on this.');
});

it('names the missing mid-flight reason before advising an out-of-date round replacement', async () => {
  const { epic, ticket, runId } = await releaseFixture();
  expectOk(
    await h.call('declare_human_review', {
      id: epic,
      items: ['Try the release on the review environment'],
      run_id: runId,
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
  h.server.clock.advance(1_000);
  const now = h.server.clock.now().toISOString();
  sql().prepare('UPDATE items SET closed_at=? WHERE id=?').run(now, ticket);
  sql()
    .prepare(
      'INSERT INTO workflow_event_summary (item_id, first_progress_at, last_join_at, last_join_epic_id) VALUES (?,?,?,?) ON CONFLICT(item_id) DO UPDATE SET first_progress_at=excluded.first_progress_at, last_join_at=excluded.last_join_at, last_join_epic_id=excluded.last_join_epic_id',
    )
    .run(ticket, '2026-11-06T11:00:00.000Z', '2026-11-07T11:00:00.000Z', epic);
  reconcile(epic);
  expect(state(epic).next_action).toMatch(/mid-flight reason/i);
  expect(state(epic).next_action).not.toMatch(/replace.*round/i);
});

it('crosses Review history, packet, Build and concurrent hold states without losing the next actor', async () => {
  type Packet = 'none' | 'open' | 'outdated' | 'approved' | 'deferred' | 'withdrawn';
  type Build = 'done' | 'open' | 'canceled';
  type Check = 'none' | 'before_review' | 'after_review' | 'without_evidence';
  const packets: Packet[] = ['none', 'open', 'outdated', 'approved', 'deferred', 'withdrawn'];
  const builds: Build[] = ['done', 'open', 'canceled'];
  const checks: Check[] = ['none', 'before_review', 'after_review', 'without_evidence'];
  const rows: {
    id: string;
    child: string;
    packet: Packet;
    build: Build;
    check: Check;
    midflight: boolean;
    question: boolean;
    step: boolean;
    gap: boolean;
  }[] = [];
  let n = 0;
  // Outdated plus all canceled cannot exist: no Build ticket closed after that packet.
  // A canceled ticket cannot be the open, unclassified mid-flight work.
  const skipped = ['outdated / all canceled', 'mid-flight reason missing / all canceled'];
  for (const grandfathered of [false, true])
    for (const packet of packets)
      for (const build of builds)
        for (const check of checks)
          for (const midflight of [false, true])
            for (const gap of [false, true])
              for (const question of [false, true])
                for (const step of [false, true]) {
                  if ((packet === 'outdated' || midflight) && build === 'canceled') continue;
                  const id = `RCP-${10000 + ++n}`;
                  const child = `RCP-${30000 + n}`;
                  const packetAt = '2026-11-04T10:00:00.000Z';
                  const closeAt =
                    packet === 'outdated' ? '2026-11-05T10:00:00.000Z' : '2026-11-03T10:00:00.000Z';
                  insertItem(h.server.runtime.db, { id, status: 'review' });
                  sql()
                    .prepare(
                      "UPDATE items SET type='Epic', outcome_md='Review the build', status='review' WHERE id=?",
                    )
                    .run(id);
                  insertItem(h.server.runtime.db, {
                    id: child,
                    status: build === 'canceled' ? 'canceled' : 'done',
                  });
                  sql()
                    .prepare('UPDATE items SET epic_id=?, closed_at=? WHERE id=?')
                    .run(id, build === 'canceled' ? null : closeAt, child);
                  if (build === 'open') {
                    const other = `RCP-${50000 + n}`;
                    insertItem(h.server.runtime.db, { id: other, status: 'progress' });
                    sql().prepare('UPDATE items SET epic_id=? WHERE id=?').run(id, other);
                  }
                  if (midflight) {
                    sql()
                      .prepare(
                        'INSERT INTO workflow_event_summary (item_id, first_progress_at, last_join_at, last_join_epic_id) VALUES (?,?,?,?) ON CONFLICT(item_id) DO UPDATE SET first_progress_at=excluded.first_progress_at, last_join_at=excluded.last_join_at, last_join_epic_id=excluded.last_join_epic_id',
                      )
                      .run(child, '2026-11-14T11:00:00.000Z', '2026-11-15T11:00:00.000Z', id);
                  }
                  if (grandfathered)
                    sql()
                      .prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)')
                      .run(id);
                  const hr = `hr_${id}`;
                  const hrState =
                    packet === 'open' || packet === 'outdated'
                      ? 'ready'
                      : packet === 'approved'
                        ? 'approved'
                        : packet === 'deferred'
                          ? 'deferred'
                          : 'declared';
                  sql()
                    .prepare(
                      'INSERT INTO hr_items (id,item_id,position,text,state,added_by,created_at,updated_at) VALUES (?,?,0,?,?,?, ?,?)',
                    )
                    .run(hr, id, 'Owner review', hrState, 'producer', packetAt, packetAt);
                  if (packet !== 'none') {
                    const state =
                      packet === 'open' || packet === 'outdated'
                        ? 'open'
                        : packet === 'withdrawn'
                          ? 'withdrawn'
                          : 'decided';
                    sql()
                      .prepare(
                        "INSERT INTO packets (id,item_id,round,content_hash,created_by,state,created_at,updated_at) VALUES (?,?,1,'matrix','producer',?,?,?)",
                      )
                      .run(`pkt_${id}`, id, state, packetAt, packetAt);
                    if (packet === 'approved' || packet === 'deferred') {
                      sql()
                        .prepare(
                          'INSERT INTO review_decisions (id,packet_id,hr_item_id,kind,decided_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
                        )
                        .run(
                          `rd_${id}`,
                          `pkt_${id}`,
                          hr,
                          packet === 'approved' ? 'approve' : 'defer',
                          packetAt,
                          packetAt,
                          packetAt,
                        );
                      sql()
                        .prepare('UPDATE hr_items SET last_decision = ? WHERE id = ?')
                        .run(
                          JSON.stringify({
                            kind: packet === 'approved' ? 'approve' : 'defer',
                            note: null,
                            round: 1,
                            at: packetAt,
                            result_ref: null,
                          }),
                          hr,
                        );
                    }
                  }
                  if (gap)
                    sql()
                      .prepare('UPDATE items SET known_gaps=? WHERE id=?')
                      .run(JSON.stringify({ gaps: [{ gap: 'Review gap', settled: null }] }), id);
                  if (question)
                    sql()
                      .prepare(
                        'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
                      )
                      .run(`q_${id}`, id, 'Which review path?', 'producer', packetAt, packetAt);
                  if (step)
                    sql()
                      .prepare(
                        "INSERT INTO work_steps (id,item_id,plan_version_no,position,text,state,added_by,created_at,updated_at) VALUES (?,?,0,0,'Finish review work','todo','producer',?,?)",
                      )
                      .run(`wst_${id}`, id, packetAt, packetAt);
                  if (check !== 'none')
                    sql()
                      .prepare(
                        "INSERT INTO agent_checks (id,item_id,position,text,state,after_review,added_by,created_at,updated_at) VALUES (?,?,0,?,?,?,'producer',?,?)",
                      )
                      .run(
                        `chk_${id}`,
                        id,
                        `${check} journey`,
                        check === 'without_evidence' ? 'pass' : 'todo',
                        check === 'after_review' ? 1 : 0,
                        packetAt,
                        packetAt,
                      );
                  rows.push({ id, child, packet, build, check, midflight, gap, question, step });
                }
  expect(skipped).toEqual(['outdated / all canceled', 'mid-flight reason missing / all canceled']);
  expect(rows).toHaveLength(2 * (6 * 2 * 2 + 5) * checks.length * 2 * 2 * 2);
  for (const row of rows) reconcile(row.id);
  const needsResponse = await h.server.request('/api/needs-you?scope=RCP');
  expect(needsResponse.status).toBe(200);
  const needs = (await needsResponse.json()) as {
    for_you_now: { item_id: string; kind: string }[];
    owner_actions: { item_id?: string; kind: string }[];
  };
  const dkt549: string[] = [];
  const initialStates = new Map<string, ReturnType<typeof state>>();
  for (const row of rows) {
    const next = state(row.id);
    initialStates.set(row.id, next);
    const entries = needs.for_you_now.filter((entry) => entry.item_id === row.id);
    const actions = needs.owner_actions.filter((entry) => entry.item_id === row.id);
    if (row.packet === 'deferred') expect(actions.length, row.id).toBeLessThanOrEqual(1);
    expect(storedStatus(row.id), row.id).not.toMatch(/^(planning|ready)$/);
    expect(next.status, row.id).not.toMatch(/^(planning|ready)$/);
    if (next.status === 'done') {
      expect(storedStatus(row.id), row.id).toBe('done');
      expect(next.next_owner, row.id).not.toBe('owner');
      expect(next.next_action ?? '', row.id).not.toMatch(/packet|review|release/i);
      expect(entries, row.id).toEqual([]);
      expect(actions, row.id).toEqual([]);
      continue;
    }
    expect(next.next_owner, row.id).toBeTruthy();
    expect(next.next_action, row.id).toBeTruthy();
    if (row.question) {
      expect(
        entries.some((entry) => entry.kind === 'question'),
        row.id,
      ).toBe(true);
      if (next.next_owner !== 'owner')
        expect(next.next_action, row.id).toContain('Which review path?');
    }
    if (next.next_owner === 'owner')
      expect(
        entries.some((entry) => entry.kind === 'packet' || entry.kind === 'question') ||
          (row.packet === 'deferred' && actions.some((entry) => entry.kind === 'review')),
        JSON.stringify({ row, entries, actions, next }),
      ).toBe(true);
    if (next.next_owner === 'producer')
      expect(
        entries.some((entry) => entry.kind === 'packet'),
        row.id,
      ).toBe(false);
    if (row.midflight && !row.gap && row.build === 'done' && next.next_owner === 'producer')
      expect(next.next_action, row.id).toMatch(/mid-flight reason/i);
    if (
      row.check === 'after_review' &&
      row.packet !== 'approved' &&
      row.build === 'done' &&
      !row.gap &&
      !row.midflight &&
      !row.step
    )
      expect(next.next_action, row.id).not.toContain('after_review journey');
    if (
      row.packet === 'deferred' &&
      row.build === 'done' &&
      (row.check === 'none' || row.check === 'after_review') &&
      !row.midflight &&
      !row.gap &&
      !row.step &&
      !row.question
    )
      dkt549.push(row.id);
  }
  for (let offset = 0; offset < rows.length; offset += 100) {
    const chunk = rows.slice(offset, offset + 100);
    const headlines = epicHeadlines(
      readContext(h.server.runtime.db, OWNER_ACTOR, h.server.runtime.clock().toISOString()),
      chunk.map((row) => row.id),
      { config: h.server.runtime.config },
    );
    for (const row of chunk) {
      const next = initialStates.get(row.id)!;
      const headline = headlines.get(row.id)!;
      expect(headline.text.trim().toLowerCase(), row.id).not.toBe(storedStatus(row.id));
      expect(headline.text.trim().toLowerCase(), row.id).not.toBe(next.substatus);
      if (
        row.build === 'open' &&
        !row.question &&
        !row.gap &&
        !row.step &&
        !row.midflight &&
        row.check === 'none' &&
        next.next_owner !== 'owner'
      )
        expect(headline.state, row.id).toBe('alone');
      const ownerHasPacket = needs.for_you_now.some(
        (entry) => entry.item_id === row.id && entry.kind === 'packet',
      );
      if (
        !row.question &&
        !row.gap &&
        !row.step &&
        !row.midflight &&
        row.check === 'none' &&
        (row.packet === 'open' || row.packet === 'outdated')
      )
        expect(headline.verdict === 'needs_you', row.id).toBe(
          next.next_owner === 'owner' && ownerHasPacket,
        );
    }
  }
  // DKT-549 owns the real all-deferred/no-new-Build trap. These four rows keep
  // status and routing assertions; the current refusal is explicit until fixed.
  expect(dkt549).toHaveLength(4);
  for (const id of dkt549) {
    const refused = await h.call('submit_packet', {
      id,
      estimate: '5 min',
      built_from_commit: 'a'.repeat(40),
      how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
      checked: [],
    });
    expect(refused.structuredContent, id).toMatchObject({
      code: 'validation',
      details: { reason: 'nothing_declared' },
    });
  }
  const staleWithOpenBuild = rows.find(
    (row) =>
      row.packet === 'outdated' && row.build === 'open' && !row.gap && !row.question && !row.step,
  )!;
  expect(state(staleWithOpenBuild.id).next_action).toContain('Build tickets');
  const refused = await h.call('submit_packet', {
    id: staleWithOpenBuild.id,
    estimate: '5 min',
    built_from_commit: 'b'.repeat(40),
    how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
    checked: [],
  });
  expect(refused.structuredContent).toMatchObject({ code: 'validation' });
  const sendRows = rows.filter(
    (row) =>
      !dkt549.includes(row.id) &&
      initialStates.get(row.id)?.next_owner === 'producer' &&
      /send.*packet/i.test(initialStates.get(row.id)?.next_action ?? ''),
  );
  expect(sendRows.length).toBeGreaterThan(0);
  for (const row of sendRows)
    expectOk(
      await h.call('submit_packet', {
        id: row.id,
        estimate: '5 min',
        built_from_commit: 'a'.repeat(40),
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
        checked: [],
        ...(row.packet === 'deferred' ? { hr_item_ids: [`hr_${row.id}`] } : {}),
      }),
    );
  const gapRows = rows.filter(
    (row) =>
      row.gap &&
      initialStates.get(row.id)?.next_owner === 'producer' &&
      /settle.*gap/i.test(initialStates.get(row.id)?.next_action ?? ''),
  );
  expect(gapRows.length).toBeGreaterThan(0);
  for (const row of gapRows) {
    const version = (
      sql().prepare('SELECT version FROM items WHERE id=?').get(row.id) as { version: number }
    ).version;
    expectOk(
      await h.call('update_item', {
        id: row.id,
        expected_version: version,
        known_gaps: [{ gap: 'Review gap', settled: 'Resolved on the review environment.' }],
      }),
    );
    expect(
      computeFacts(h.server.runtime.db, row.id, h.server.runtime.clock().toISOString(), {
        config: h.server.runtime.config,
      }).release_unsettled_none,
    ).toBe(true);
  }
  const stepRows = rows.filter(
    (row) =>
      !row.gap &&
      row.step &&
      initialStates.get(row.id)?.next_owner === 'producer' &&
      /complete work step/i.test(initialStates.get(row.id)?.next_action ?? ''),
  );
  expect(stepRows.length).toBeGreaterThan(0);
  for (const row of stepRows)
    expectOk(
      await h.call('update_step', {
        id: row.id,
        step_id: `wst_${row.id}`,
        state: 'done',
      }),
    );
  const midflightRows = rows.filter(
    (row) =>
      !row.gap &&
      row.midflight &&
      initialStates.get(row.id)?.next_owner === 'producer' &&
      /mid-flight reason/i.test(initialStates.get(row.id)?.next_action ?? ''),
  );
  for (const row of midflightRows) {
    const version = (
      sql().prepare('SELECT version FROM items WHERE id=?').get(row.child) as {
        version: number;
      }
    ).version;
    expectOk(
      await h.call('update_item', {
        id: row.child,
        expected_version: version,
        midflight_reason: 'planning_miss',
        midflight_note: 'The planned review journey missed this late ticket.',
      }),
    );
  }
  const checkRows = rows.filter(
    (row) =>
      row.check !== 'none' &&
      initialStates.get(row.id)?.next_owner === 'producer' &&
      /complete.*check|record.*evidence/i.test(initialStates.get(row.id)?.next_action ?? ''),
  );
  for (const row of checkRows)
    expectOk(
      await h.call('update_check', {
        id: row.id,
        check_id: `chk_${row.id}`,
        state: 'pass',
        evidence: 'Journey passed on the disposable review instance.',
      }),
    );
  const addWorkRows = rows.filter(
    (row) =>
      row.build === 'canceled' &&
      initialStates.get(row.id)?.next_owner === 'producer' &&
      /cancel the epic or add work/i.test(initialStates.get(row.id)?.next_action ?? ''),
  );
  expect(addWorkRows.length).toBeGreaterThan(0);
  for (const row of addWorkRows)
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Implementation',
        epic: row.id,
        title: 'Replacement Build work',
        status: 'planning',
        outcome_md: 'Build the replacement.',
        acceptance: ['Checked on review.'],
        shared: 'none',
      }),
    );
  const acted = new Set(
    [...sendRows, ...gapRows, ...stepRows, ...midflightRows, ...checkRows, ...addWorkRows].map(
      (row) => row.id,
    ),
  );
  for (const row of rows) {
    const initial = initialStates.get(row.id)!;
    if (initial.next_owner === 'producer' && initial.status !== 'done' && !dkt549.includes(row.id))
      expect(acted.has(row.id), `${row.id}: ${initial.next_action}`).toBe(true);
  }
  for (const grandfathered of [false, true]) {
    const id = `RCP-MDONE-${grandfathered}`;
    insertItem(h.server.runtime.db, { id, status: 'done' });
    sql().prepare("UPDATE items SET type='Epic' WHERE id=?").run(id);
    if (grandfathered)
      sql().prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)').run(id);
    expect(state(id).status).toBe('done');
    expect(state(id).next_action ?? '').not.toMatch(/packet|review/i);
  }
}, 120_000);
