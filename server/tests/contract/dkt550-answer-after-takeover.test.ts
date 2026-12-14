/**
 * DKT-550: after any takeover the new agent reads the owner's answer. The
 * answer goes to the recorded successor while that run is live, otherwise to
 * the item's current lead: each answer once, and to nobody else (FR-018,
 * SC-004). Every claim, park, takeover and release here goes through MCP or the
 * host route. All content is synthetic.
 */
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { askForm } from '../helpers.js';
import { ORIGIN } from '../integration/harness.js';
import { expectConflict, expectOk, startHarness, type ContractHarness } from './harness.js';

const KEY = 'test-host-capability-at-least-thirty-two-chars';
const EPIC = 'RCP-1';
const TICKET = 'RCP-16';
const PRODUCER = 'rcp-1-producer';
const PATH = 'C:/w/dkt-550-answer';
const BRANCH = 'u/rcp-16-answer';
const SHA = 'a'.repeat(40);
const MIN = 60_000;
const ANSWER = 'Use the smaller scope.';
const APPROVE = 'Approve one Dev apply';

let h: ContractHarness;
let next: Client;

beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_HOST_RECEIPT_KEY: KEY } });
  next = await h.connect({ name: 'claude-code', version: '1.0.0' });
  sql().prepare("DELETE FROM links WHERE to_id = ? AND type = 'blocks'").run(TICKET);
  sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(TICKET);
  const { version } = sql().prepare('SELECT version FROM items WHERE id = ?').get(EPIC) as {
    version: number;
  };
  expectOk(
    await h.call('update_item', { id: EPIC, expected_version: version, producer: PRODUCER }),
  );
});
afterEach(async () => {
  await h.close();
});

const sql = () => h.server.runtime.db.sqlite;
const now = () => h.server.clock.now();
const post = (path: string, body: unknown) =>
  h.server.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

async function claim(id: string, agent_label: string, client: Client): Promise<string> {
  const result = await h.call(
    'claim_lead',
    {
      id,
      agent_label,
      branch: BRANCH,
      workspace: { path: PATH, branch: BRANCH, base_ref: 'origin/main' },
    },
    client,
  );
  return String(expectOk(result).structured.run_id);
}

/** Client b leads `id`, has asked the owner. */
async function askedOwner(id: string, label: string, form: object = askForm('Which scope?')) {
  const oldRun = await claim(id, label, h.b);
  const asked = await h.call('ask_owner', { id, run_id: oldRun, ...form }, h.b);
  const questionId = String(expectOk(asked).structured.question_id);
  return { oldRun, questionId };
}

async function answer(id: string, question_id: string) {
  const response = await post(`/api/items/${id}/answer`, { question_id, text: ANSWER });
  expect(response.status).toBe(200);
}

/** The old agent parks with its work pushed and clean, then is silent past the takeover time. */
async function goSilent(id: string, run_id: string) {
  expectOk(
    await h.call('report_commit', { id, sha: SHA, branch: BRANCH, pushed: true, run_id }, h.b),
  );
  expectOk(await h.call('heartbeat', { run_id, workspace: { dirty: false } }, h.b));
  expectOk(await h.call('park_run', { run_id, reason: 'Waiting for the owner.' }, h.b));
  h.server.clock.advance(120 * MIN + MIN);
  const rt = h.server.runtime;
  sql()
    .prepare("UPDATE projects SET repo_path = 'C:/repo', main_branch = 'main' WHERE key = 'RCP'")
    .run();
  rt.services.sync.ingest(rt.write, 'worktrees', {
    records: [
      {
        key: `tree:RCP:scan550:${PATH}`,
        kind: 'tree',
        project: 'RCP',
        scan_id: 'scan550',
        path: PATH,
        branch: BRANCH,
        head: SHA,
        is_main: false,
        locked: false,
        read: 'ok',
        uncommitted_files: 0,
        unpushed_commits: 0,
        merged: false,
        last_git_at: null,
      },
      {
        key: 'scan:RCP:scan550',
        kind: 'scan',
        project: 'RCP',
        scan_id: 'scan550',
        repo_path: 'C:/repo',
        main_branch: 'main',
        status: 'ok',
        complete: true,
        tree_count: 1,
        checked_at: rt.clock().toISOString(),
        main_path: null,
      },
    ] as unknown as { key: string }[],
    run: { ok: true, interval_ms: 180_000 },
  });
}

/** What one agent gets from `get_item`: the answer, null when it is withheld or gone. */
async function read(id: string, run_id: string | undefined, client: Client) {
  const result = expectOk(await h.call('get_item', { id, ...(run_id ? { run_id } : {}) }, client));
  return (
    (result.structured.item as { open_question: { answer: string | null } | null }).open_question
      ?.answer ?? null
  );
}

const readAt = (questionId: string) =>
  (
    sql().prepare('SELECT read_by_agent_at FROM questions WHERE id = ?').get(questionId) as {
      read_by_agent_at: string | null;
    }
  ).read_by_agent_at;

const takeovers = (id: string) =>
  (
    sql()
      .prepare("SELECT data FROM events WHERE item_id = ? AND type = 'claim.released'")
      .all(id) as { data: string }[]
  )
    .map((e) => JSON.parse(e.data) as { run_id: string; takeover?: boolean; by_run_id?: string })
    .filter((e) => e.takeover);

/** The owner sees where the answer goes; the lead gets it once; then it may ask again. */
async function expectOnlyReader(id: string, questionId: string, run: string, client: Client) {
  const route = await h.server.request(`/api/questions/${questionId}/successor`);
  expect(await route.json()).toMatchObject({
    status: 'routed_to_lead',
    note: expect.stringContaining(run),
    candidates: [],
  });
  expect(readAt(questionId)).toBeNull();
  // Two reads at the same moment: one gets it.
  const both = await Promise.all([read(id, run, client), read(id, run, client)]);
  expect(both.filter((a) => a === ANSWER)).toHaveLength(1);
  expect(readAt(questionId)).toEqual(expect.any(String));
  expect(await read(id, run, client)).toBeNull();
  expectOk(
    await h.call('ask_owner', { id, run_id: run, ...askForm('What comes after this?') }, client),
  );
}

/** The producer's own run takes the ticket from its silent agent (`release_lead take_over`). */
async function takenOverByProducer() {
  const { oldRun, questionId } = await askedOwner(TICKET, 'old-worker');
  await answer(TICKET, questionId);
  await goSilent(TICKET, oldRun);
  const producer = await claim(EPIC, PRODUCER, h.a);
  expectOk(
    await h.call('release_lead', {
      id: TICKET,
      run_id: producer,
      reason: 'Its worker is gone.',
      take_over: true,
    }),
  );
  expect(takeovers(TICKET)).toEqual([
    expect.objectContaining({ run_id: oldRun, by_run_id: producer }),
  ]);
  return { oldRun, questionId, producer };
}

describe('DKT-550 the answer after a takeover', () => {
  it('a claim that takes over a stale epic: its new lead reads the answer', async () => {
    const { oldRun, questionId } = await askedOwner(EPIC, PRODUCER);
    await answer(EPIC, questionId);
    await goSilent(EPIC, oldRun);
    const lead = await claim(EPIC, PRODUCER, next);
    expect(takeovers(EPIC)).toEqual([expect.objectContaining({ run_id: oldRun })]);
    expect(takeovers(EPIC)[0]).not.toHaveProperty('by_run_id');
    expect(await read(EPIC, oldRun, h.b)).toBeNull();
    await expectOnlyReader(EPIC, questionId, lead, next);
  });

  it('the host lead release: the next lead reads the answer', async () => {
    const { oldRun, questionId } = await askedOwner(TICKET, 'old-worker');
    await answer(TICKET, questionId);
    await goSilent(TICKET, oldRun);
    const released = await h.server.app.request(`${ORIGIN}/agent/standalone-lead-release`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-docket-host-capability': KEY },
      body: JSON.stringify({ id: TICKET, reason: 'Lost MCP session.' }),
    });
    expect(released.status, await released.clone().text()).toBe(200);
    const waiting = await h.server.request(`/api/questions/${questionId}/successor`);
    expect(await waiting.json()).toMatchObject({
      status: 'not_session_bound',
      note: `Delivered to the next agent who claims ${TICKET}.`,
    });
    const lead = await claim(TICKET, 'new-worker', next);
    await expectOnlyReader(TICKET, questionId, lead, next);
  });

  it.each(['releases', 'finishes', 'loses its lease', 'parks'])(
    'the run that took over %s before it read the answer: the current lead reads it',
    async (ending) => {
      const { questionId, producer } = await takenOverByProducer();
      if (ending === 'releases') {
        expectOk(
          await h.call('release_lead', { id: EPIC, run_id: producer, reason: 'Handing over.' }),
        );
      } else if (ending === 'finishes') {
        expectOk(
          await h.call('finish_run', { run_id: producer, result: 'finished', summary: 'Done.' }),
        );
      } else if (ending === 'parks') {
        expectOk(await h.call('park_run', { run_id: producer, reason: 'Waiting for workers.' }));
      } else {
        h.server.clock.advance(61 * MIN);
      }
      const lead = await claim(TICKET, 'new-worker', next);
      if (ending === 'loses its lease') {
        // It comes back too late, with its own run and session.
        expect(await read(TICKET, producer, h.a)).toBeNull();
      }
      await expectOnlyReader(TICKET, questionId, lead, next);
      expect(await read(TICKET, producer, h.a)).toBeNull();
    },
  );

  it('a producer that took over from its run on another epic reads it as the new lead', async () => {
    const { oldRun, questionId } = await askedOwner(EPIC, PRODUCER);
    await answer(EPIC, questionId);
    await goSilent(EPIC, oldRun);
    const elsewhere = await claim('RCP-2', PRODUCER, h.a);
    expectOk(
      await h.call('release_lead', {
        id: EPIC,
        run_id: elsewhere,
        reason: 'The old producer is gone.',
        take_over: true,
      }),
    );
    expect(takeovers(EPIC)[0]).toMatchObject({ by_run_id: elsewhere });
    expect(await read(EPIC, elsewhere, h.a)).toBeNull();
    const lead = await claim(EPIC, PRODUCER, next);
    expect(await read(EPIC, elsewhere, h.a)).toBeNull();
    await expectOnlyReader(EPIC, questionId, lead, next);
  });

  it('a live run that took over keeps the answer to itself', async () => {
    const { questionId, producer } = await takenOverByProducer();
    const lead = await claim(TICKET, 'new-worker', next);
    expect(await read(TICKET, lead, next)).toBeNull();
    expect(readAt(questionId)).toBeNull();
    const all = await Promise.all([
      read(TICKET, lead, next),
      read(TICKET, producer, h.a),
      read(TICKET, producer, h.a),
      read(TICKET, lead, next),
    ]);
    expect(all.filter((a) => a === ANSWER)).toHaveLength(1);
    expect([all[0], all[3]]).toEqual([null, null]);
  });

  it('gives nothing to the old run, a subagent, another lead, another session or no run', async () => {
    const { oldRun, questionId, producer } = await takenOverByProducer();
    expectOk(await h.call('release_lead', { id: EPIC, run_id: producer, reason: 'Handing over.' }));
    const epicLead = await claim(EPIC, PRODUCER, h.a);
    // No lead yet: the answer waits, also for the epic's new lead.
    expect(await read(TICKET, epicLead, h.a)).toBeNull();
    const lead = await claim(TICKET, 'new-worker', next);
    const child = String(
      expectOk(
        await h.call('start_run', { id: TICKET, parent_run_id: lead, agent_label: 'helper' }, next),
      ).structured.run_id,
    );
    const other = await claim('RCP-17', 'other-worker', next);
    const attempts: [string | undefined, Client][] = [
      [oldRun, h.b],
      [producer, h.a],
      [epicLead, h.a],
      [child, next],
      [other, next],
      [undefined, next],
      [undefined, h.b],
      [lead, h.b], // The right run, from a session that isn't its own.
    ];
    for (const [run, client] of attempts) {
      const result = await h.call(
        'get_item',
        { id: TICKET, ...(run ? { run_id: run } : {}) },
        client,
      );
      expect(JSON.stringify(result), String(run)).not.toContain(ANSWER);
    }
    expect(readAt(questionId)).toBeNull();
    // The old agent can't act through its ended run either.
    expectConflict(await h.call('heartbeat', { run_id: oldRun }, h.b));
    await expectOnlyReader(TICKET, questionId, lead, next);
    expect(await read(TICKET, oldRun, h.b)).toBeNull();
  });

  it('reading an answer that gave a permission leaves the permission as it was', async () => {
    const grant = {
      project: 'RCP',
      scope: { kind: 'item', id: TICKET },
      descendants: [],
      operation: 'apply_migration',
      target: 'shared-dev:rcp-16',
      environment: 'dev',
      role: 'agent',
      required_outcome: 'Apply the reviewed migration once on shared Dev.',
      red_lines: [{ operation: 'drop_database' }],
      delegated_choices: [],
      owner_only_choices: ['rollback_migration'],
      max_uses: 1,
      expires_at: new Date(now().getTime() + 24 * 60 * MIN).toISOString(),
    };
    const { oldRun, questionId } = await askedOwner(TICKET, 'old-worker', {
      ...askForm('May I apply the reviewed migration to shared Dev once?'),
      options: [
        {
          label: APPROVE,
          description: 'Allow one migration apply.',
          consequences: 'The agent can apply it once.',
          recommended: true,
        },
        { label: 'Do not apply', description: 'Leave it.', consequences: 'Nothing changes.' },
      ],
      gap: {
        kind: 'action',
        operation: grant.operation,
        target: grant.target,
        environment: grant.environment,
        role: grant.role,
        uncovered_field: 'exact_grant',
      },
      proposed_grant: { approve_option: APPROVE, grant },
    });
    const approved = await post(`/api/items/${TICKET}/answer`, {
      question_id: questionId,
      option: APPROVE,
      grant,
    });
    expect(approved.status, await approved.clone().text()).toBe(200);
    // Its one use goes to the agent that asked, before it disappears.
    const action = {
      item_id: TICKET,
      operation: grant.operation,
      target: grant.target,
      environment: grant.environment,
      role: grant.role,
    };
    sql().prepare("UPDATE runs SET state = 'open' WHERE id = ?").run(oldRun);
    expectOk(
      await h.call('reserve_grant_action', { ...action, run_id: oldRun, action_key: 'once' }, h.b),
    );
    await goSilent(TICKET, oldRun);
    expectOk(
      await h.call('release_lead', {
        id: TICKET,
        run_id: await claim(EPIC, PRODUCER, h.a),
        reason: 'Its worker is gone.',
        take_over: true,
      }),
    );
    h.server.clock.advance(61 * MIN);
    const lead = await claim(TICKET, 'new-worker', next);
    const permissions = () => ({
      grants: sql().prepare('SELECT * FROM owner_grants ORDER BY id').all(),
      uses: sql().prepare('SELECT * FROM owner_grant_uses ORDER BY id').all(),
    });
    const before = permissions();
    expect(before.grants).toHaveLength(1);
    expect(before.uses).toEqual([expect.objectContaining({ run_id: oldRun })]);

    expect(await read(TICKET, lead, next)).toContain(`Chose: ${APPROVE}`);

    expect(permissions()).toEqual(before);
    const again = await h.call(
      'reserve_grant_action',
      { ...action, run_id: lead, action_key: 'again' },
      next,
    );
    expect(again.isError).toBe(true);
    expect(permissions()).toEqual(before);
  });
});
