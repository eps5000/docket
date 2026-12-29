/**
 * DKT-565: the agent that takes over an item decides whether the previous
 * agent's open question still matters (FR-001, FR-006, FR-018). It may withdraw
 * it once the asking run has ended, or leave it and get the answer. Nobody else
 * gains anything. Every claim, park, takeover and release goes through MCP or
 * the host route. All content is synthetic.
 */
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { computeFacts } from '../../src/domain/workflow/facts.js';
import { OWNER_ACTOR, SYSTEM_ACTOR } from '../../src/domain/write.js';
import { askForm } from '../helpers.js';
import { ORIGIN } from '../integration/harness.js';
import {
  expectConflict,
  expectForbidden,
  expectOk,
  expectToolError,
  expectValidation,
  startHarness,
  type ContractHarness,
} from './harness.js';
import { asRead } from '../integration/harness.js';

const KEY = 'test-host-capability-at-least-thirty-two-chars';
const EPIC = 'RCP-1';
const TICKET = 'RCP-16';
const OTHER = 'RCP-17';
const PRODUCER = 'rcp-1-producer';
const PATH = 'C:/w/dkt-565-question';
const BRANCH = 'u/rcp-16-question';
const SHA = 'b'.repeat(40);
const MIN = 60_000;
const ANSWER = 'Use the smaller scope.';
const REASON = 'The scope changed, so this no longer matters.';
const MAY_WITHDRAW = 'withdraw it with withdraw_decision (question_id, reason, run_id)';
const OTHERS =
  'have its coordinator withdraw it with withdraw_decision (question_id, reason, coordinator)';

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
afterEach(() => h.close());

const sql = () => h.server.runtime.db.sqlite;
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

const startChild = async (id: string, parent_run_id: string, client: Client) =>
  String(
    expectOk(await h.call('start_run', { id, parent_run_id, agent_label: 'helper' }, client))
      .structured.run_id,
  );

const ask = (
  id: string,
  run_id: string | undefined,
  client: Client,
  text = 'What comes next?',
  more: Record<string, unknown> = {},
) => h.call('ask_owner', { id, ...(run_id ? { run_id } : {}), ...askForm(text), ...more }, client);

/**
 * DKT-662: with several questions on, another question is asked beside an open one
 * (FR-001), so no refusal of `ask_owner` tells an agent what it may do with that one.
 * Replacing it is the right to withdraw it (DKT-666): that refusal says it.
 */
const replace = (id: string, questionId: string, run_id: string | undefined, client: Client) =>
  ask(id, run_id, client, 'What comes next?', { replaces: questionId });

const withdraw = (
  question_id: string,
  run_id: string | undefined,
  client: Client,
  more: Record<string, unknown> = {},
) =>
  h.call(
    'withdraw_decision',
    { question_id, reason: REASON, ...(run_id ? { run_id } : {}), ...more },
    client,
  );

const asked = async (id: string, run_id: string, client: Client) =>
  String(expectOk(await ask(id, run_id, client, 'Which scope?')).structured.question_id);

// DKT-623: the owner reappoints the same producer before it claims from
// a different connection. The name alone cannot transfer the session.
function reappointProducer() {
  const rt = h.server.runtime;
  const { version } = sql().prepare('SELECT version FROM items WHERE id = ?').get(EPIC) as {
    version: number;
  };
  rt.write.run({ actor: OWNER_ACTOR, operation: 'test_owner_producer', args: {} }, (w) =>
    rt.services.items.ownerPatch(w, { id: EPIC, expected_version: version, producer: PRODUCER }),
  );
}

/** Client b leads `id` and has asked the owner. */
async function askedOwner(id: string, label = 'old-worker') {
  if (id === EPIC && label === PRODUCER) reappointProducer();
  const oldRun = await claim(id, label, h.b);
  return { oldRun, questionId: await asked(id, oldRun, h.b) };
}

const finish = async (run_id: string, client: Client) =>
  expectOk(await h.call('finish_run', { run_id, result: 'finished', summary: 'Done.' }, client));

interface Stored {
  withdrawn_at: string | null;
  withdrawn_by: string | null;
  withdrawn_reason: string | null;
  answer: string | null;
  answered_at: string | null;
}
const stored = (id: string) =>
  sql()
    .prepare(
      'SELECT withdrawn_at, withdrawn_by, withdrawn_reason, answer, answered_at FROM questions WHERE id = ?',
    )
    .get(id) as Stored;
const runRow = (id: string) => sql().prepare('SELECT * FROM runs WHERE id = ?').get(id);
const runState = (id: string) => (runRow(id) as { state: string }).state;
const needsYou = async () =>
  JSON.stringify(await (await h.server.request('/api/needs-you?scope=all')).json());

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
        key: `tree:RCP:scan565:${PATH}`,
        kind: 'tree',
        project: 'RCP',
        scan_id: 'scan565',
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
        key: 'scan:RCP:scan565',
        kind: 'scan',
        project: 'RCP',
        scan_id: 'scan565',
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

/** The producer's own run takes the ticket from its silent agent, then hands over. */
async function takeOver(id: string, oldRun: string) {
  await goSilent(id, oldRun);
  const producer = await claim(EPIC, PRODUCER, h.a);
  expectOk(
    await h.call('release_lead', {
      id,
      run_id: producer,
      reason: 'Its worker is gone.',
      take_over: true,
    }),
  );
  return producer;
}

/** The next lead may withdraw the question, does so, and can ask its own. */
async function expectMayWithdraw(id: string, questionId: string, lead: string, client: Client) {
  // DKT-662: nothing refuses the lead first with several questions on (see `replace`).
  expectOk(await withdraw(questionId, lead, client));
  expectOk(await ask(id, lead, client));
}

/** The caller is not told that it may withdraw, and can't. */
async function expectMayNot(
  id: string,
  questionId: string,
  run: string | undefined,
  client: Client,
) {
  // DKT-662: with several questions on, the caller can't replace it either (DKT-666).
  const refused = await replace(id, questionId, run, client);
  expect(refused.isError, String(run)).toBe(true);
  expect(JSON.stringify(refused), String(run)).not.toContain(MAY_WITHDRAW);
  expectForbidden(await withdraw(questionId, run, client));
  expect(stored(questionId).withdrawn_at).toBeNull();
}

describe('DKT-565 the open question of an agent that has ended', () => {
  it('the next lead withdraws it: out of Needs you, with its name and reason in the history', async () => {
    const { oldRun, questionId } = await askedOwner(TICKET);
    expect(await needsYou()).toContain(questionId);
    expectOk(await h.call('release_lead', { id: TICKET, run_id: oldRun, reason: 'Handoff.' }, h.b));
    const before = runRow(oldRun);
    const lead = await claim(TICKET, 'new-worker', next);

    // DKT-662: with several questions on, nothing refuses the new lead's own question
    // while this one is open (FR-001), so no refusal tells it that it may withdraw it.
    // A reason is required, in words the owner can read.
    expectValidation(await withdraw(questionId, lead, next, { reason: '' }));
    expectValidation(await withdraw(questionId, lead, next, { reason: `See ${oldRun}.` }));
    expect(stored(questionId).withdrawn_at).toBeNull();

    expectOk(await withdraw(questionId, lead, next));
    expect(stored(questionId)).toMatchObject({
      withdrawn_at: expect.any(String),
      withdrawn_by: 'claude · new-worker',
      withdrawn_reason: REASON,
      answer: null,
      answered_at: null,
    });
    expect(await needsYou()).not.toContain(questionId);
    const activity = JSON.stringify(
      await (await h.server.request(`/api/items/${TICKET}/activity`)).json(),
    );
    expect(activity).toContain('claude · new-worker withdrew a question');
    expect(activity).toContain(REASON);
    // The ended run stays as it was, and the new lead never waited for this question.
    expect(runRow(oldRun)).toEqual(before);
    expect(runState(lead)).toBe('open');
    expectConflict(await withdraw(questionId, lead, next));
    expectOk(await ask(TICKET, lead, next));
  });

  it.each(['finishes', 'fails', 'is taken over', 'is released on the host', 'loses its lease'])(
    'the asking run %s: the next lead may withdraw its question',
    async (ending) => {
      const { oldRun, questionId } = await askedOwner(TICKET);
      if (ending === 'finishes') await finish(oldRun, h.b);
      else if (ending === 'fails')
        expectOk(
          await h.call(
            'finish_run',
            { run_id: oldRun, result: 'failed', summary: 'Stopped.', error: 'It broke.' },
            h.b,
          ),
        );
      else if (ending === 'is taken over') await takeOver(TICKET, oldRun);
      else if (ending === 'is released on the host') {
        await goSilent(TICKET, oldRun);
        const released = await h.server.app.request(`${ORIGIN}/agent/standalone-lead-release`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-docket-host-capability': KEY },
          body: JSON.stringify({ id: TICKET, reason: 'Lost MCP session.' }),
        });
        expect(released.status, await released.clone().text()).toBe(200);
      } else {
        // Nobody took over yet: the claim that comes now ends it.
        h.server.clock.advance(61 * MIN);
        expect(runState(oldRun)).toBe('needs_input');
      }
      const lead = await claim(TICKET, 'new-worker', next);
      expect(['finished', 'failed', 'interrupted']).toContain(runState(oldRun));
      await expectMayWithdraw(TICKET, questionId, lead, next);
    },
  );

  it('a claim that takes over a stale epic: its new lead may withdraw it', async () => {
    const { oldRun, questionId } = await askedOwner(EPIC, PRODUCER);
    await goSilent(EPIC, oldRun);
    reappointProducer();
    const lead = await claim(EPIC, PRODUCER, next);
    expect(runState(oldRun)).toBe('interrupted');
    await expectMayWithdraw(EPIC, questionId, lead, next);
  });

  it.each(['ticket', 'epic'])(
    'left open after a takeover of the %s: the answer goes to the new lead, once',
    async (kind) => {
      const id = kind === 'ticket' ? TICKET : EPIC;
      const { oldRun, questionId } = await askedOwner(
        id,
        kind === 'ticket' ? 'old-worker' : PRODUCER,
      );
      if (kind === 'ticket') {
        const producer = await takeOver(TICKET, oldRun);
        expectOk(
          await h.call('release_lead', { id: EPIC, run_id: producer, reason: 'Handing over.' }),
        );
      } else await goSilent(EPIC, oldRun);
      if (kind === 'epic') reappointProducer();
      const lead = await claim(id, kind === 'ticket' ? 'new-worker' : PRODUCER, next);
      const response = await post(
        `/api/items/${id}/answer`,
        asRead(h.server.runtime.db.sqlite, {
          question_id: questionId,
          text: ANSWER,
        }),
      );
      expect(response.status).toBe(200);
      expect(JSON.stringify(await h.call('get_item', { id, run_id: oldRun }, h.b))).not.toContain(
        ANSWER,
      );
      // Answered: the new lead reads it and can't withdraw it.
      expectConflict(await withdraw(questionId, lead, next));
      const read = async () =>
        JSON.stringify(expectOk(await h.call('get_item', { id, run_id: lead }, next)).structured);
      expect(await read()).toContain(ANSWER);
      expect(await read()).not.toContain(ANSWER);
      expectOk(await ask(id, lead, next));
    },
  );
});

describe('DKT-565 a question that is not the caller’s to withdraw', () => {
  it('the asking run only has to be silent, stale or parked: nobody but its own side may', async () => {
    const lead = await claim(TICKET, 'worker', next);
    const child = await startChild(TICKET, lead, h.b);
    const questionId = await asked(TICKET, child, h.b);
    // The lead of the item, while the run that asked waits for input.
    expect(runState(child)).toBe('needs_input');
    await expectMayNot(TICKET, questionId, lead, next);
    // Silent for a while, with the lead alive.
    h.server.clock.advance(50 * MIN);
    expectOk(await h.call('heartbeat', { run_id: lead, note: 'Still here.' }, next));
    h.server.clock.advance(30 * MIN);
    await expectMayNot(TICKET, questionId, lead, next);
    expectOk(await h.call('park_run', { run_id: child, reason: 'Waiting for the owner.' }, h.b));
    expect(runState(child)).toBe('parked');
    await expectMayNot(TICKET, questionId, lead, next);
    await finish(child, h.b);
    await expectMayWithdraw(TICKET, questionId, lead, next);
  });

  it('a lease that ran out without a takeover gives nobody else the right', async () => {
    const epicLead = await claim(EPIC, PRODUCER, h.a);
    const { oldRun, questionId } = await askedOwner(TICKET);
    h.server.clock.advance(50 * MIN);
    expectOk(await h.call('heartbeat', { run_id: epicLead, note: 'Still here.' }, h.a));
    h.server.clock.advance(15 * MIN);
    expect(runState(oldRun)).toBe('needs_input');
    await expectMayNot(TICKET, questionId, epicLead, h.a);
    expectForbidden(await withdraw(questionId, undefined, next));
    // Also once Docket has recorded the end: the ticket has no lead.
    const rt = h.server.runtime;
    rt.write.run({ actor: SYSTEM_ACTOR, operation: 'sweep', args: {} }, (w) =>
      rt.services.runs.expireLeases(w),
    );
    expect(runState(oldRun)).toBe('interrupted');
    await expectMayNot(TICKET, questionId, epicLead, h.a);
    expectConflict(await withdraw(questionId, oldRun, h.b));
    expect(stored(questionId).withdrawn_at).toBeNull();
  });

  it('refuses a subagent, another lead, an earlier lead, another session and no run', async () => {
    const epicLead = await claim(EPIC, PRODUCER, h.a);
    const { oldRun, questionId } = await askedOwner(TICKET);
    await finish(oldRun, h.b);
    const earlier = await claim(TICKET, 'second-worker', h.a);
    expectOk(
      await h.call('release_lead', { id: TICKET, run_id: earlier, reason: 'Handing over.' }),
    );
    const lead = await claim(TICKET, 'new-worker', next);
    const child = await startChild(TICKET, lead, next);
    const other = await claim(OTHER, 'other-worker', next);
    const strangers: [string | undefined, Client][] = [
      [epicLead, h.a],
      [child, next],
      [other, next],
      [undefined, next],
    ];
    for (const [run, client] of strangers) await expectMayNot(TICKET, questionId, run, client);
    // A run that ended can't come back for it.
    for (const [run, client] of [
      [earlier, h.a],
      [oldRun, h.b],
    ] as const) {
      expectConflict(await withdraw(questionId, run, client));
      expectConflict(await ask(TICKET, run, client));
    }
    // The right run, from a session that isn't its own.
    const elsewhere = await h.connect({ name: 'claude-code', version: '1.0.0' });
    expect((await withdraw(questionId, lead, elsewhere)).isError).toBe(true);
    expect(JSON.stringify(await ask(TICKET, lead, elsewhere))).not.toContain(MAY_WITHDRAW);
    expect(stored(questionId).withdrawn_at).toBeNull();
    await expectMayWithdraw(TICKET, questionId, lead, next);
  });

  it('the lead of a ticket can’t withdraw the question of its epic', async () => {
    const { oldRun, questionId } = await askedOwner(EPIC, PRODUCER);
    expectOk(
      await h.call('release_lead', { id: EPIC, run_id: oldRun, reason: 'Handing over.' }, h.b),
    );
    const ticketLead = await claim(TICKET, 'worker', next);
    await expectMayNot(EPIC, questionId, ticketLead, next);
  });

  it('an agent of another client that names the asking run isn’t told to withdraw', async () => {
    const { oldRun, questionId } = await askedOwner(TICKET);
    // A run from before Docket bound runs to their session.
    sql().prepare('UPDATE runs SET resume_token_digest = NULL WHERE id = ?').run(oldRun);
    await expectMayNot(TICKET, questionId, oldRun, next);
    // DKT-662: with several questions on, its own run is told when it asks the same
    // question another way: to replace it (DKT-666).
    const own = expectValidation(
      await ask(TICKET, oldRun, h.b, 'Which scope?', {
        context: 'The scope decides which screens the first release has.',
      }),
    );
    expect(own.message).toContain(`ask again with replaces: "${questionId}"`);
    expectOk(await withdraw(questionId, oldRun, h.b));
  });

  it('a registered coordinator still may, whether the run has ended or not', async () => {
    sql().prepare("UPDATE projects SET coordinators = ? WHERE key = 'RCP'").run('["orca-main"]');
    const first = await askedOwner(TICKET);
    expectOk(await withdraw(first.questionId, undefined, h.a, { coordinator: 'orca-main' }));
    expect(stored(first.questionId).withdrawn_by).toBe('orca-main (coordinator)');
    const second = await asked(TICKET, first.oldRun, h.b);
    await finish(first.oldRun, h.b);
    expectOk(await withdraw(second, undefined, h.a, { coordinator: 'orca-main' }));
    expect(stored(second).withdrawn_by).toBe('orca-main (coordinator)');
  });

  it('the call that the refusal names for a coordinator works as it says', async () => {
    sql().prepare("UPDATE projects SET coordinators = ? WHERE key = 'RCP'").run('["orca-main"]');
    const { questionId } = await askedOwner(TICKET);
    // DKT-662: with several questions on, the refusal to replace it names the call.
    const refused = expectForbidden(await replace(TICKET, questionId, undefined, h.a));
    expect(refused.message).toContain(OTHERS);
    const [, tool, fields] = /(withdraw_decision) \(([^)]*)\)/.exec(refused.message)!;
    const values: Record<string, unknown> = {
      question_id: refused.details!.question_id,
      reason: REASON,
      coordinator: 'orca-main',
    };
    const args = Object.fromEntries(fields!.split(', ').map((name) => [name, values[name]]));
    expectOk(await h.call(tool!, args, h.a));
    expect(stored(questionId).withdrawn_by).toBe('orca-main (coordinator)');
  });

  it('Undo of the owner’s own dismissal brings the question back for the new lead', async () => {
    const { oldRun, questionId } = await askedOwner(TICKET);
    await finish(oldRun, h.b);
    const lead = await claim(TICKET, 'new-worker', next);
    const before = [stored(questionId), runRow(oldRun), runRow(lead)];
    const dismissed = await post(`/api/questions/${questionId}/dismiss`, { reason: REASON });
    expect(dismissed.status).toBe(200);
    const { mutation_id } = (await dismissed.json()) as { mutation_id: string };
    expect(stored(questionId).withdrawn_by).toBe('owner');
    expect((await post(`/api/mutations/${mutation_id}/undo`, {})).status).toBe(200);
    expect([stored(questionId), runRow(oldRun), runRow(lead)]).toEqual(before);
    await expectMayWithdraw(TICKET, questionId, lead, next);
  });
});

describe('DKT-565 a planning request, a permission and Docket’s own question', () => {
  const planningForm = (kind: 'confirm_outcomes' | 'approve_planning_set') => ({
    ...askForm('Do you agree?'),
    options: [
      {
        label: kind === 'confirm_outcomes' ? 'Confirm outcomes' : 'Approve planning set',
        description: 'Agree.',
        consequences: 'Planning goes on.',
        recommended: true,
      },
      { label: 'Request changes', description: 'Not yet.', consequences: 'It goes back.' },
    ],
  });
  const facts = (id: string) =>
    computeFacts(h.server.runtime.db, id, h.server.runtime.clock().toISOString());

  /** An epic in Planning whose planner, client b, asked for the outcomes or the approval. */
  async function planned(kind: 'confirm_outcomes' | 'approve_planning_set') {
    const id = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'Synthetic planning',
          status: 'planning',
          outcome_md: 'Ship the board.',
          acceptance: ['The plan is approved.'],
        }),
      ).structured.item as { id: string }
    ).id;
    const run = await claim(id, 'planner', h.b);
    const outcomes = { kind: 'confirm_outcomes', outcomes: 'Ship the board.' };
    const request = async (form: object, name: typeof kind) =>
      String(
        expectOk(await h.call('ask_owner', { id, run_id: run, ...planningForm(name), form }, h.b))
          .structured.question_id,
      );
    const first = await request(outcomes, 'confirm_outcomes');
    if (kind === 'confirm_outcomes') return { id, run, questionId: first, form: outcomes };
    expect(
      (
        await post(
          `/api/items/${id}/answer`,
          asRead(h.server.runtime.db.sqlite, { question_id: first, option: 'Confirm outcomes' }),
        )
      ).status,
    ).toBe(200);
    expectOk(await h.call('get_item', { id, run_id: run }, h.b));
    const documents = [];
    for (const name of ['spec.md', 'plan.md', 'prototype.html']) {
      const put = await h.call(
        'put_document',
        { item_id: id, name, kind: 'planning', content_text: `# ${name}`, run_id: run },
        h.b,
      );
      documents.push({
        name,
        document_version_id: expectOk(put).structured.document_version_id as string,
      });
    }
    const form = { kind, documents };
    return { id, run, questionId: await request(form, kind), form };
  }

  it.each(['confirm_outcomes', 'approve_planning_set'] as const)(
    '%s: withdrawing it approves nothing and leaves planning as after an ordinary withdrawal',
    async (kind) => {
      const approvals = (id: string) =>
        sql()
          .prepare(
            `SELECT kind, approved_at IS NOT NULL AS approved, invalidated_at IS NOT NULL AS gone
             FROM planning_approvals WHERE epic_id = ? ORDER BY created_at, id`,
          )
          .all(id);
      const planningOf = (id: string) => {
        const { approval_current, outcomes_current, owner_waits } = facts(id) as unknown as Record<
          string,
          unknown
        >;
        const { status } = sql().prepare('SELECT status FROM items WHERE id = ?').get(id) as {
          status: string;
        };
        return { approval_current, outcomes_current, owner_waits, status, rows: approvals(id) };
      };
      const ordinary = await planned(kind);
      expectOk(await withdraw(ordinary.questionId, ordinary.run, h.b));

      const inherited = await planned(kind);
      await finish(inherited.run, h.b);
      const lead = await claim(inherited.id, 'planner', next);
      const refused = expectValidation(
        await h.call(
          'ask_owner',
          { id: inherited.id, run_id: lead, ...planningForm(kind), form: inherited.form },
          next,
        ),
      );
      // DKT-662: with several questions on, the advice is to replace it (DKT-666).
      expect(refused.message).toContain(`ask again with replaces: "${inherited.questionId}"`);
      expectOk(await withdraw(inherited.questionId, lead, next));

      expect(planningOf(inherited.id)).toEqual(planningOf(ordinary.id));
      expect(facts(inherited.id).approval_current).toBe(false);
      expect(stored(inherited.questionId).answered_at).toBeNull();
      // The owner's answer comes too late, and the new planner can ask again.
      const late = await post(
        `/api/items/${inherited.id}/answer`,
        asRead(h.server.runtime.db.sqlite, {
          question_id: inherited.questionId,
          option: planningForm(kind).options[0]!.label,
        }),
      );
      expect(late.status).toBe(409);
      expectOk(
        await h.call(
          'ask_owner',
          { id: inherited.id, run_id: lead, ...planningForm(kind), form: inherited.form },
          next,
        ),
      );
    },
  );

  it('a permission: withdrawing the request grants nothing', async () => {
    const action = {
      operation: 'apply_migration',
      target: 'shared-dev:rcp-16',
      environment: 'dev',
      role: 'agent',
    };
    const request = {
      ...askForm('May I apply the reviewed migration to shared Dev once?'),
      gap: { kind: 'action', ...action, uncovered_field: 'exact_grant' },
    };
    const grants = () => sql().prepare('SELECT * FROM owner_grants').all();
    const before = grants();
    const oldRun = await claim(TICKET, 'old-worker', h.b);
    const questionId = String(
      expectOk(await h.call('ask_owner', { id: TICKET, run_id: oldRun, ...request }, h.b))
        .structured.question_id,
    );
    await finish(oldRun, h.b);
    const lead = await claim(TICKET, 'new-worker', next);
    expectOk(await withdraw(questionId, lead, next));
    expect(grants()).toEqual(before);
    // It still isn't covered, so asking again is a new question.
    const again = expectOk(
      await h.call('ask_owner', { id: TICKET, run_id: lead, ...request }, next),
    ).structured;
    expect(again.question_id).toMatch(/^q_/);
    expect(again.question_id).not.toBe(questionId);
  });

  it.each(['scope_decision', 'ready_with_gaps'])(
    'Docket’s own question (%s) stays with the owner',
    async (kind) => {
      const { oldRun, questionId } = await askedOwner(EPIC, PRODUCER);
      // As Docket stores it: bound to the lead at that moment.
      const row = sql().prepare('SELECT form FROM questions WHERE id = ?').get(questionId) as {
        form: string;
      };
      const own =
        kind === 'scope_decision'
          ? { scope_decision: { ticket_id: TICKET, reasons: ['letter'] } }
          : { ready_with_gaps: { gaps: ['Check the capacity.'] } };
      sql()
        .prepare('UPDATE questions SET form = ? WHERE id = ?')
        .run(JSON.stringify({ ...JSON.parse(row.form), gap: undefined, ...own }), questionId);
      await finish(oldRun, h.b);
      reappointProducer();
      const lead = await claim(EPIC, PRODUCER, next);
      // DKT-662: with several questions on, the lead asks its own beside it (FR-001);
      // Docket's question can't be replaced, only answered by the owner (DKT-666).
      const refused = expectToolError(await replace(EPIC, questionId, lead, next), 'validation');
      expect(refused.message).toContain('only the owner answers it');
      await expectMayNot(EPIC, questionId, lead, next);
      expect((await post(`/api/questions/${questionId}/dismiss`, { reason: REASON })).status).toBe(
        200,
      );
    },
  );
});
