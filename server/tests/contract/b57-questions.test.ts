/**
 * Questions the owner can read (owner decision 47; MCP_SPEC §5.7), over MCP
 * and the UI API: the old call teaches the new shape, the one-open-question
 * rule holds, and the answer reaches text-only and structured clients, once.
 * All content is synthetic.
 */
import { TOOL_DESCRIPTIONS, getTool, inputJsonSchema } from '@docket/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { askForm } from '../helpers.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import {
  PRODUCT_RESULT_MODES,
  expectOk,
  expectValidation,
  startHarness,
  textOf,
  tokens,
  type ContractHarness,
} from './harness.js';
import { asRead } from '../integration/harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

type S = Record<string, unknown>;

const RUN_ID = /\brun_(?!id\b)[0-9A-Za-z]+/;
const QUESTION_ID = /\bq_[0-9A-Za-z]+/;

async function ownerApi(harness: ContractHarness) {
  const app = harness.server.app;
  const req = (path: string, init?: RequestInit) =>
    Promise.resolve(app.request(`${ORIGIN}${path}`, init));
  const res = await req('/api/session/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: harness.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(res);
  const cookie = `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`;
  return async (method: string, path: string, body?: unknown) => {
    const r = await req(path, {
      method,
      headers: {
        cookie,
        ...(method === 'GET' ? {} : { 'x-docket-csrf': cookies.docket_csrf!.value }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    return { status: r.status, body: (text ? JSON.parse(text) : {}) as S };
  };
}

async function ask(harness: ContractHarness, id = 'RCP-17') {
  // A text-only client has no structured result, so the IDs come from the text block.
  const claim = await harness.call('claim_lead', { id, agent_label: 'orca-w3' });
  expect(claim.isError ?? false, textOf(claim)).toBe(false);
  const runId = RUN_ID.exec(textOf(claim))![0];
  const asked = await harness.call('ask_owner', {
    id,
    run_id: runId,
    ...askForm('Should recipe cards show nutrition per serving?'),
    details: 'Follows dec_01ABC; see server/src/domain/nutrition.ts.',
  });
  expect(asked.isError ?? false, textOf(asked)).toBe(false);
  return { runId, questionId: QUESTION_ID.exec(textOf(asked))![0] };
}

const questionOf = (s: S) =>
  (s.item as { open_question: S | null }).open_question as S & {
    answer: string | null;
    choice?: { option: string; recommended: boolean; note: string | null };
  };

describe('ask_owner (decision 47)', () => {
  it('deduplicates an open no-claim question only for its asking session', async () => {
    h = await startHarness();
    const input = { id: 'RCP-17', ...askForm('Which unit should the recipe show?') };
    const first = expectOk(await h.call('ask_owner', input, h.a));
    const again = expectOk(await h.call('ask_owner', input, h.a));
    expect(again.structured.question_id).toBe(first.structured.question_id);
    // DKT-662: with several questions on, another session's question is its own (FR-001).
    const other = expectOk(await h.call('ask_owner', input, h.b));
    expect(other.structured.question_id).not.toBe(first.structured.question_id);
  });

  it('the old single-text call gets a validation error that teaches the new shape', async () => {
    h = await startHarness();
    const res = await h.call('ask_owner', { id: 'RCP-17', question: 'Per serving or per 100 g?' });
    const err = expectValidation(res);
    for (const word of ['context', 'why_it_matters', 'options', 'recommendation_reason']) {
      expect(err.message).toContain(word);
    }
    expect(textOf(res)).toContain('recommended: true on exactly one');
  });

  it('refuses internals outside details, saying which field and what to do', async () => {
    h = await startHarness();
    const err = expectValidation(
      await h.call('ask_owner', {
        id: 'RCP-17',
        ...askForm('Should we follow dec_01ABC here?'),
      }),
    );
    expect(err.message).toContain('question contains "dec_01ABC"');
    expect(err.message).toContain('move IDs, hashes, paths and links to details');
  });

  // DKT-662: with several questions on, a second question is asked beside the first (FR-001).
  it('asks a second question beside the open one', async () => {
    h = await startHarness();
    const { runId, questionId } = await ask(h);
    const second = expectOk(
      await h.call('ask_owner', { id: 'RCP-17', run_id: runId, ...askForm('And for drinks?') }),
    );
    expect(second.structured.question_id).not.toBe(questionId);
  });

  it('Needs you and the item carry the form; an older question has none', async () => {
    h = await startHarness();
    const { questionId } = await ask(h);
    const owner = await ownerApi(h);
    const needs = (await owner('GET', '/api/needs-you')).body.for_you_now as (S & {
      form?: { options: { label: string }[]; details: string | null } | null;
    })[];
    const row = needs.find((r) => r.question_id === questionId)!;
    expect(row.form!.options.map((o) => o.label)).toEqual(['Per serving', 'Per 100 g']);
    expect(row.form!.details).toContain('dec_01ABC');
    // DOC-4's seeded question predates the contract.
    expect(needs.find((r) => r.item_id === 'DOC-4')!.form).toBeNull();
    const item = (await owner('GET', '/api/items/RCP-17')).body;
    expect((item.question_form as { why_it_matters: string }).why_it_matters).toContain('compare');
    expect((await owner('GET', '/api/items/DOC-4')).body.question_form).toBeNull();
  });

  it('the agent form stays out of get_item, so reads cost no extra tokens', async () => {
    h = await startHarness();
    await ask(h);
    const out = expectOk(await h.call('get_item', { id: 'RCP-17' }));
    expect(questionOf(out.structured)).not.toHaveProperty('form');
    expect(out.text).not.toContain('compare recipes');
  });

  it('the tool definition stays inside its token budget', () => {
    const schema = JSON.stringify(inputJsonSchema(getTool('ask_owner')!));
    const n = tokens(`${TOOL_DESCRIPTIONS.ask_owner}${schema}`);
    console.log(`ask_owner tool definition: ${n} tokens (budget 450)`);
    expect(n).toBeLessThanOrEqual(450);
  });
});

describe('the answer (decision 47)', () => {
  it('returns a quiet non-applicable successor read for a run-bound answer', async () => {
    h = await startHarness();
    const { questionId } = await ask(h);
    const owner = await ownerApi(h);
    expect(
      (
        await owner(
          'POST',
          '/api/items/RCP-17/answer',
          asRead(h!.server.runtime.db.sqlite, {
            question_id: questionId,
            text: 'Per serving.',
          }),
        )
      ).status,
    ).toBe(200);
    const read = await owner('GET', `/api/questions/${questionId}/successor`);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ status: 'not_session_bound', candidates: [] });
  });

  it('keeps a no-claim answer private, then routes it to the current lead without owner review', async () => {
    h = await startHarness();
    const asked = expectOk(
      await h.call('ask_owner', {
        id: 'RCP-17',
        ...askForm('Which nutrition basis should we use?'),
      }),
    );
    const questionId = String(asked.structured.question_id);
    const binding = h.server.runtime.db.sqlite
      .prepare('SELECT run_id, asking_session_id, asking_client FROM questions WHERE id = ?')
      .get(questionId) as {
      run_id: string | null;
      asking_session_id: string;
      asking_client: string;
    };
    expect(binding).toMatchObject({ run_id: null, asking_client: 'claude' });
    const owner = await ownerApi(h);
    expect(
      (
        await owner(
          'POST',
          '/api/items/RCP-17/answer',
          asRead(h!.server.runtime.db.sqlite, {
            question_id: questionId,
            text: 'Per serving.',
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      questionOf(expectOk(await h.call('get_item', { id: 'RCP-17' }, h.b)).structured).answer,
    ).toBeNull();
    const nextSession = String(expectOk(await h.call('whoami', {}, h.b)).structured.session_id);
    await h.a.close();
    await h.server.app.request(ORIGIN + '/mcp', {
      method: 'DELETE',
      headers: {
        'mcp-session-id': binding.asking_session_id,
        authorization: 'Bearer ' + h.server.runtime.secrets.agentToken(),
      },
    });
    const chosenRun = String(
      expectOk(
        await h.call(
          'claim_lead',
          {
            id: 'RCP-17',
            agent_label: 'successor agent',
            workspace: { path: '/worktrees/recipe-successor', branch: 'successor' },
          },
          h.b,
        ),
      ).structured.run_id,
    );
    expect(h.server.runtime.mcp.hasStream(nextSession)).toBe(true);
    const route = (await owner('GET', '/api/questions/' + questionId + '/successor')).body;
    expect(route).toMatchObject({
      status: 'routed_to_lead',
      candidates: [],
      note: expect.stringContaining(chosenRun),
    });
    expect(JSON.stringify(route)).not.toContain(nextSession);
    expect(JSON.stringify(route)).not.toContain(binding.asking_session_id);
    const needs = (await owner('GET', '/api/needs-you?scope=RCP')).body;
    expect(JSON.stringify(needs.owner_actions ?? [])).not.toContain(questionId);
    for (const path of ['/api/items/RCP-17', '/api/items/RCP-17/activity']) {
      const read = await owner('GET', path);
      expect(read.status, path).toBe(200);
      expect(JSON.stringify(read.body), path).not.toContain(nextSession);
      expect(JSON.stringify(read.body), path).not.toContain(binding.asking_session_id);
    }
    for (const tool of ['get_item', 'get_context', 'get_changes']) {
      const read = await h.call(tool, tool === 'get_changes' ? {} : { id: 'RCP-17' }, h.b);
      expect(JSON.stringify(read), tool).not.toContain(nextSession);
      expect(JSON.stringify(read), tool).not.toContain(binding.asking_session_id);
    }
    expect(
      questionOf(
        expectOk(await h.call('get_item', { id: 'RCP-17', run_id: chosenRun }, h.b)).structured,
      ).answer,
    ).toBe('Per serving.');
    expect(
      questionOf(
        expectOk(await h.call('get_item', { id: 'RCP-17', run_id: chosenRun }, h.b)).structured,
      ),
    ).toBeNull();
    expect((await owner('GET', '/api/questions/' + questionId + '/successor')).body).toMatchObject({
      status: 'delivered',
      candidates: [],
    });
  });

  it('delivers a no-claim answer once to its original session without a successor', async () => {
    h = await startHarness();
    const asked = expectOk(await h.call('ask_owner', { id: 'RCP-17', ...askForm('Which unit?') }));
    const questionId = String(asked.structured.question_id);
    const owner = await ownerApi(h);
    await owner(
      'POST',
      '/api/items/RCP-17/answer',
      asRead(h!.server.runtime.db.sqlite, { question_id: questionId, text: 'Grams.' }),
    );
    expect(
      questionOf(expectOk(await h.call('get_item', { id: 'RCP-17' }, h.a)).structured).answer,
    ).toBe('Grams.');
    expect(
      questionOf(expectOk(await h.call('get_item', { id: 'RCP-17' }, h.a)).structured),
    ).toBeNull();
  });

  it('delivers a run answer to the live run that took over, else to the current lead', async () => {
    h = await startHarness();
    const { runId, questionId } = await ask(h);
    const epicLead = h.server.runtime.db.sqlite
      .prepare(
        "SELECT id FROM runs WHERE item_id = (SELECT epic_id FROM items WHERE id = 'RCP-17') AND is_lead = 1 AND state IN ('open', 'needs_input')",
      )
      .get() as { id: string };
    const owner = await ownerApi(h);
    expect(
      (
        await owner(
          'POST',
          '/api/items/RCP-17/answer',
          asRead(h!.server.runtime.db.sqlite, {
            question_id: questionId,
            text: 'Per serving.',
          }),
        )
      ).status,
    ).toBe(200);
    h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) => {
      w.update('runs', runId, { state: 'interrupted', end_reason: 'released' });
      w.event({
        type: 'claim.released',
        summary: 'Recorded takeover',
        item_id: 'RCP-17',
        project_key: 'RCP',
        data: { run_id: runId, takeover: true, by_run_id: epicLead.id },
      });
    });
    const newClaim = expectOk(
      await h.call(
        'claim_lead',
        {
          id: 'RCP-17',
          agent_label: 'new lead',
          workspace: { path: '/worktrees/new-lead', branch: 'new-lead' },
        },
        h.b,
      ),
    );
    const newRun = String(newClaim.structured.run_id);
    const lease = h.server.runtime.db.sqlite
      .prepare('SELECT lease_expires_at FROM runs WHERE id = ?')
      .get(epicLead.id) as { lease_expires_at: string };
    h.server.runtime.db.sqlite
      .prepare('UPDATE runs SET lease_expires_at = ? WHERE id = ?')
      .run('2026-11-05T00:00:00.000Z', epicLead.id);
    // DKT-550: the run that took over lost its lease, so the answer is the new lead's.
    expect((await owner('GET', `/api/questions/${questionId}/successor`)).body).toMatchObject({
      status: 'routed_to_lead',
      note: expect.stringContaining(newRun),
      candidates: [],
    });
    expect(
      questionOf(
        expectOk(await h.call('get_item', { id: 'RCP-17', run_id: epicLead.id }, h.a)).structured,
      ).answer,
    ).toBeNull();
    expect(
      h.server.runtime.db.sqlite
        .prepare('SELECT read_by_agent_at FROM questions WHERE id = ?')
        .get(questionId),
    ).toEqual({ read_by_agent_at: null });
    h.server.runtime.db.sqlite
      .prepare('UPDATE runs SET lease_expires_at = ? WHERE id = ?')
      .run(lease.lease_expires_at, epicLead.id);
    expect((await owner('GET', `/api/questions/${questionId}/successor`)).body).toMatchObject({
      status: 'routed_to_lead',
      note: expect.stringContaining(epicLead.id),
      candidates: [],
    });
    expect(
      questionOf(
        expectOk(await h.call('get_item', { id: 'RCP-17', run_id: runId }, h.a)).structured,
      ).answer,
    ).toBeNull();
    expect(
      questionOf(
        expectOk(await h.call('get_item', { id: 'RCP-17', run_id: newRun }, h.b)).structured,
      ).answer,
    ).toBeNull();
    expect(
      questionOf(
        expectOk(await h.call('get_item', { id: 'RCP-17', run_id: epicLead.id }, h.a)).structured,
      ).answer,
    ).toBe('Per serving.');
    expect(
      questionOf(
        expectOk(await h.call('get_item', { id: 'RCP-17', run_id: epicLead.id }, h.a)).structured,
      ),
    ).toBeNull();
  });

  it('a structured client gets the choice and readable text, once', async () => {
    h = await startHarness();
    const { runId, questionId } = await ask(h);
    const owner = await ownerApi(h);
    const answered = await owner(
      'POST',
      '/api/items/RCP-17/answer',
      asRead(h!.server.runtime.db.sqlite, {
        question_id: questionId,
        option: 'Per serving',
        note: 'Put 100 g in a footnote.',
      }),
    );
    expect(answered.status).toBe(200);

    const got = expectOk(await h.call('get_item', { id: 'RCP-17', run_id: runId }));
    const q = questionOf(got.structured);
    expect(q.answer).toBe(
      'Chose: Per serving (the recommended option). Note: Put 100 g in a footnote.',
    );
    expect(q.choice).toEqual({
      option: 'Per serving',
      recommended: true,
      note: 'Put 100 g in a footnote.',
    });
    // Delivered once.
    const again = expectOk(await h.call('get_item', { id: 'RCP-17', run_id: runId }));
    expect(questionOf(again.structured)).toBeNull();
  });

  it('a text-only client sees the choice in the text block', async () => {
    h = await startHarness({ env: PRODUCT_RESULT_MODES });
    const { runId, questionId } = await ask(h);
    const owner = await ownerApi(h);
    await owner(
      'POST',
      '/api/items/RCP-17/answer',
      asRead(h!.server.runtime.db.sqlite, {
        question_id: questionId,
        option: 'Per 100 g',
        note: 'People here compare recipes.',
      }),
    );
    const res = await h.call('get_item', { id: 'RCP-17', run_id: runId });
    expect(res).not.toHaveProperty('structuredContent');
    expect(textOf(res)).toContain('answer: Chose: Per 100 g. Note: People here compare recipes.');
  });

  it('a free-text answer has no choice', async () => {
    h = await startHarness();
    const { runId, questionId } = await ask(h);
    const owner = await ownerApi(h);
    await owner(
      'POST',
      '/api/items/RCP-17/answer',
      asRead(h!.server.runtime.db.sqlite, {
        question_id: questionId,
        text: 'Show both on the detail page.',
      }),
    );
    const q = questionOf(
      expectOk(await h.call('get_item', { id: 'RCP-17', run_id: runId })).structured,
    );
    expect(q.answer).toBe('Show both on the detail page.');
    expect(q).not.toHaveProperty('choice');
  });

  it('refuses an unknown option, both forms at once, a note without an option, and neither', async () => {
    h = await startHarness();
    const { questionId } = await ask(h);
    const owner = await ownerApi(h);
    const post = (body: S) =>
      owner(
        'POST',
        '/api/items/RCP-17/answer',
        asRead(h!.server.runtime.db.sqlite, { question_id: questionId, ...body }),
      );
    expect((await post({ option: 'Per cup' })).status).toBe(400);
    expect((await post({ option: 'Per serving', text: 'Both' })).status).toBe(400);
    expect((await post({ text: 'Mine', note: 'And a note' })).status).toBe(400);
    expect((await post({})).status).toBe(400);
  });

  it('an option on an older question is refused; its free-text answer still works', async () => {
    h = await startHarness();
    const owner = await ownerApi(h);
    const row = (
      (await owner('GET', '/api/needs-you')).body.for_you_now as (S & { question_id: string })[]
    ).find((r) => r.item_id === 'DOC-4')!;
    const bad = await owner(
      'POST',
      '/api/items/DOC-4/answer',
      asRead(h!.server.runtime.db.sqlite, {
        question_id: row.question_id,
        option: 'Per serving',
      }),
    );
    expect(bad.status).toBe(400);
    const good = await owner(
      'POST',
      '/api/items/DOC-4/answer',
      asRead(h!.server.runtime.db.sqlite, {
        question_id: row.question_id,
        text: 'Per serving.',
      }),
    );
    expect(good.status).toBe(200);
  });

  it('Undo clears the choice and reopens the question', async () => {
    h = await startHarness();
    const { questionId } = await ask(h);
    const owner = await ownerApi(h);
    const answered = await owner(
      'POST',
      '/api/items/RCP-17/answer',
      asRead(h!.server.runtime.db.sqlite, {
        question_id: questionId,
        option: 'Per serving',
      }),
    );
    const undo = await owner('POST', `/api/mutations/${String(answered.body.mutation_id)}/undo`);
    expect(undo.status).toBe(200);
    const row = h.server.runtime.db.sqlite
      .prepare('SELECT answer, answer_choice, answered_at FROM questions WHERE id = ?')
      .get(questionId);
    expect(row).toEqual({ answer: null, answer_choice: null, answered_at: null });
  });
});
