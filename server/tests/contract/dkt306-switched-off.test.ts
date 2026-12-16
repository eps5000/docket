/**
 * Several questions are stored but switched off (DKT-646): no reply of an agent
 * or the owner changes, the new routes refuse, one place reads the switch, and
 * the fields that are kept up to date already (`relay_id`, `revision`) are
 * right. All content is synthetic.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { OWNER_ACTOR, type Actor } from '../../src/domain/write.js';
import type { In } from '../../src/domain/contracts.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { askForm } from '../helpers.js';
import { ORIGIN, SEVERAL_QUESTIONS_OFF, parseSetCookies } from '../integration/harness.js';
import { startDomain, type Domain } from '../us1-helpers.js';
import { expectConflict, startHarness, textOf, type ContractHarness } from './harness.js';

/** The owner's Undo, as the route runs it: the answer's relay goes with it (DKT-650). */
const undoAnswer = (d: Domain, mutation_id: string) =>
  d.server.runtime.write.run(
    { actor: OWNER_ACTOR, operation: 'undo', args: { mutation_id } },
    (w) => d.services.undo.undo(w, { mutation_id }),
  );

describe('the switch', () => {
  const src = join(import.meta.dirname, '../../src');
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .map((f) => f.replaceAll('\\', '/'))
    .filter((f) => f.endsWith('.ts'))
    .map((f) => ({ f, text: readFileSync(join(src, f), 'utf8') }));
  const using = (pattern: RegExp) =>
    files
      .filter(({ text }) => pattern.test(text))
      .map(({ f }) => f)
      .sort();

  it('is read in one place', () => {
    expect(using(/DOCKET_SEVERAL_QUESTIONS/)).toEqual(['config.ts']);
    expect(using(/severalQuestions/)).toEqual([
      'api/routes/questions.ts',
      'config.ts',
      'domain/questions/rules.ts',
    ]);
    // The route file only names it in its comment.
    expect(using(/\.severalQuestions/)).toEqual(['domain/questions/rules.ts']);
  });

  it('is asked for only by the questions directory and its routes', () => {
    const askers = using(/\bseveral\(/).filter((f) => !f.startsWith('domain/questions/'));
    // contracts.ts declares it on the service the routes call.
    expect(askers).toEqual(['api/routes/questions.ts', 'domain/contracts.ts']);
  });
});

type Json = Record<string, unknown>;

async function ownerApi(h: ContractHarness) {
  const req = (path: string, init?: RequestInit) =>
    Promise.resolve(h.server.app.request(`${ORIGIN}${path}`, init));
  const cookies = parseSetCookies(
    await req('/api/session/unlock', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
    }),
  );
  const csrf = cookies.docket_csrf!.value;
  const cookie = `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${csrf}`;
  return async (method: string, path: string, body?: unknown) => {
    const res = await req(path, {
      method,
      headers: { cookie, 'x-docket-csrf': csrf, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: JSON.parse(await res.text()) as Json };
  };
}

describe('with the switch off', () => {
  let h: ContractHarness;
  let owner: Awaited<ReturnType<typeof ownerApi>>;
  let runId: string;
  let decisionId: string;
  const sql = () => h.server.runtime.db.sqlite;
  const ids = (query: string) => (sql().prepare(query).all() as { id: string }[]).map((r) => r.id);

  /** An open question, an answered one, a packet in review, a planned epic and decisions. */
  beforeEach(async () => {
    h = await startHarness({ env: SEVERAL_QUESTIONS_OFF });
    owner = await ownerApi(h);
    const claim = await h.call('claim_lead', { id: 'RCP-17', agent_label: 'orca-w3' });
    runId = /\brun_(?!id\b)[0-9A-Za-z]+/.exec(textOf(claim))![0];
    const asked = await h.call('ask_owner', {
      id: 'RCP-17',
      run_id: runId,
      ...askForm('Should recipe cards show nutrition per serving?'),
    });
    expect(asked.isError ?? false, textOf(asked)).toBe(false);
    const [answered] = ids("SELECT id FROM questions WHERE item_id = 'DOC-4'");
    expect(
      (
        await owner('POST', `/api/items/DOC-4/answer`, {
          question_id: answered,
          text: 'Per serving.',
        })
      ).status,
    ).toBe(200);
    const published = await h.call('publish_decision', {
      project: 'RCP',
      scope: { kind: 'epic', id: 'RCP-1' },
      title: 'Units are stored metric',
      decision: 'Store g and ml; convert on display.',
    });
    decisionId = /\bdec_[0-9A-Za-z]+/.exec(textOf(published))![0];
  });
  afterEach(() => h.close());

  /** What an agent and the owner read today, as text. */
  async function replies(): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    const agentReads: [string, Json][] = [
      ['get_item', { id: 'RCP-17' }],
      ['get_item', { id: 'DOC-4' }],
      ['get_item', { id: 'RCP-1' }],
      ['get_context', { id: 'RCP-17', budget: 'large' }],
      ['get_context', { id: 'DOC-4', budget: 'large' }],
      ['get_review', { id: 'RCP-12' }],
      ['list_decisions', { project: 'RCP' }],
      ['get_digest', { project: 'RCP' }],
      ['get_changes', {}],
      ['search_items', { project: 'RCP', filter: 'waiting_for_review' }],
      ['recovery_report', { include_briefs: true }],
    ];
    for (const [tool, args] of agentReads) {
      const res = await h.call(tool, args);
      expect(res.isError ?? false, `${tool}: ${textOf(res)}`).toBe(false);
      out[`${tool} ${JSON.stringify(args)}`] = JSON.stringify(res);
    }
    for (const path of [
      '/api/bootstrap',
      '/api/needs-you',
      '/api/work',
      '/api/overview',
      '/api/items/RCP-17',
      '/api/items/DOC-4',
      '/api/items/RCP-12',
      '/api/items/RCP-1',
      '/api/items/DOC-4/activity',
      '/api/review/RCP-12',
      '/api/decisions?project=RCP',
      '/api/projects/RCP/chats/advisor',
    ]) {
      const res = await owner('GET', path);
      expect(res.status, `${path}: ${JSON.stringify(res.body)}`).toBe(200);
      out[path] = JSON.stringify(res.body);
    }
    // Refusing an out-of-date change sends the stored decision back.
    const agentConflict = await h.call('set_decision_build', {
      decision_id: decisionId,
      building_ticket_id: 'RCP-17',
      expected_version: 99,
    });
    expect(expectConflict(agentConflict).current).toMatchObject({ id: decisionId });
    out['decision conflict, agent'] = JSON.stringify(agentConflict);
    for (const [change, body] of [
      ['build', { building_ticket_id: 'RCP-17', expected_version: 99 }],
      ['confirm', { expected_version: 99 }],
      ['withdraw', { reason: 'No longer applies.', expected_version: 99 }],
    ] as const) {
      const res = await owner('POST', `/api/decisions/${decisionId}/${change}`, body);
      expect(res.status, change).toBe(409);
      expect((res.body.error as Json).current).toMatchObject({ id: decisionId });
      out[`decision conflict, ${change}`] = JSON.stringify(res.body);
    }
    return out;
  }

  it('what the new columns hold changes no reply to an agent or the owner', async () => {
    await replies(); // Reading delivers the answer and notes, once.
    const before = await replies();
    const now = h.server.clock.now().toISOString();
    const [question] = ids("SELECT id FROM questions WHERE item_id = 'DOC-4'");
    const filled = [
      sql()
        .prepare(
          `UPDATE questions SET reach = 'all', rule = 'A new rule', rule_replaces = 'An old rule',
             waits_for = 'RCP-12', replaces_id = ?, agreed = '["Agreed"]', discussion_at = ?,
             discussion_text = 'Discussed', answer_ready_at = ?, answer_reach = 'epic',
             decision_id = ?, revision = 7`,
        )
        .run(question, now, now, decisionId),
      sql()
        .prepare(
          `UPDATE packets SET discussion_at = ?, discussion_text = 'Discussed', agreed = '["Agreed"]'`,
        )
        .run(now),
      // DKT-570 made a decision's question and "every project" live, so they're not filled here:
      // dkt570-answer-decision.test.ts covers what they change.
    ];
    for (const { changes } of filled) expect(changes).toBeGreaterThan(0);
    // DKT-668 made changing an answer live without the switch: an item's answers show
    // their version and reach, and a decision whether its answer can still be changed
    // (its question's decision_id). dkt306-change-answer.test.ts covers them.
    // DKT-656: an open question's version is read with it, without the switch, so an
    // answer names it; dkt306-stale-answer.test.ts covers it.
    const withoutAnswers = (all: Record<string, string>) =>
      Object.fromEntries(
        Object.entries(all).map(([read, text]) => {
          const body = JSON.parse(text) as {
            questions?: { answers?: unknown };
            decisions?: { question?: { can_change?: boolean } }[];
            for_you_now?: { version?: number }[];
            question_version?: unknown;
          } | null;
          if (body?.questions) delete body.questions.answers;
          for (const d of Array.isArray(body?.decisions) ? body.decisions : [])
            delete d.question?.can_change;
          for (const row of Array.isArray(body?.for_you_now) ? body.for_you_now : [])
            delete row.version;
          if (body) delete body.question_version;
          return [read, JSON.stringify(body)];
        }),
      );
    expect(withoutAnswers(await replies())).toEqual(withoutAnswers(before));
    for (const [read, text] of Object.entries(before))
      expect(
        text.match(
          /question_groups|discussion|\\?"agreed|all_projects|question_id\\?":null|answer_ready|rule_replaces|waits_for|discussion_quiet/g,
        ),
        read,
      ).toBeNull();
  });

  it('the new routes refuse and store nothing, except those that change an answer', async () => {
    const [open] = ids('SELECT id FROM questions WHERE answered_at IS NULL');
    const stored = () =>
      JSON.stringify([
        sql().prepare('SELECT * FROM questions ORDER BY id').all(),
        sql().prepare('SELECT count(*) AS n FROM events').get(),
      ]);
    const before = stored();
    // DKT-668: changing an answer works without the switch, so reading the set works too.
    const set = await owner('GET', '/api/items/RCP-17/questions');
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect((set.body.set as Json).can).toMatchObject({ several: false });
    const calls: [string, string, Json?][] = [
      ['POST', '/api/items/RCP-17/questions/send', {}],
      // DKT-662: routes.test.ts runs with the switch on, so the refusal of this one is checked here.
      [
        'POST',
        '/api/items/RCP-17/questions/recommend',
        {
          questions: [
            { id: open, expected_version: 1 },
            { id: 'q_1', expected_version: 1 },
          ],
        },
      ],
      ['POST', `/api/questions/${open}/later`, { ticket_id: 'RCP-12', expected_version: 1 }],
      [
        'POST',
        '/api/questions/discuss',
        { request: { kind: 'question', id: open }, expected_version: 1 },
      ],
    ];
    for (const [method, path, body] of calls) {
      const res = await owner(method, path, body);
      expect(res.status, `${path}: ${JSON.stringify(res.body)}`).toBe(503);
      expect(res.body.error).toMatchObject({
        code: 'unavailable',
        message:
          'Answering several questions in one window is not available yet. Nothing was changed.',
      });
    }
    expect(stored()).toBe(before);
  });

  it('a second open question is still refused, though the database allows it', async () => {
    const second = await h.call('ask_owner', {
      id: 'RCP-17',
      run_id: runId,
      ...askForm('And for drinks?'),
    });
    expect(textOf(second)).toContain('already has an open question');
    expect(
      ids("SELECT id FROM questions WHERE item_id = 'RCP-17' AND answered_at IS NULL"),
    ).toHaveLength(1);
  });

  it('two questions asked at the same moment: one is stored, the other refused', async () => {
    const before = ids("SELECT id FROM questions WHERE item_id = 'RCP-1'").length;
    const results = await Promise.all(
      ['Which colour?', 'Which font?'].map((text) =>
        h.call('ask_owner', { id: 'RCP-1', ...askForm(text) }),
      ),
    );
    const refused = results.filter((r) => r.isError);
    expect(refused).toHaveLength(1);
    expect(textOf(refused[0]!)).toContain('RCP-1 already has an open question');
    expect(ids("SELECT id FROM questions WHERE item_id = 'RCP-1'")).toHaveLength(before + 1);
  });
});

describe('kept up to date before the switch', () => {
  let d: Domain;
  let lead: Actor;
  let questionId: string;
  beforeEach(() => {
    d = startDomain({ env: SEVERAL_QUESTIONS_OFF });
    const actor = d.agent('claude');
    const { run_id } = d.write(actor, (w, s) =>
      s.runs.claim(w, { id: 'RCP-17', agent_label: 'orca-w5' } as In<'claim_lead'>),
    );
    lead = { ...actor, run_id };
    d.sql.prepare("UPDATE projects SET coordinators = '[\"codex\"]' WHERE key = 'RCP'").run();
    d.sql
      .prepare('UPDATE runs SET orchestrator = ? WHERE id = ?')
      .run(
        JSON.stringify({ name: 'codex', dispatch_id: 'ctx_synthetic', session_id: 'sess-codex' }),
        run_id,
      );
    questionId = (
      d.write(lead, (w, s) =>
        s.messages.askOwner(w, { id: 'RCP-17', ...askForm('Which unit?'), run_id }),
      ) as { question_id: string }
    ).question_id;
  });
  afterEach(() => d.cleanup());

  const stored = () =>
    d.row<{ relay_id: string | null; revision: number; answer: string | null }>(
      'SELECT relay_id, revision, answer FROM questions WHERE id = ?',
      questionId,
    );
  const relays = () =>
    d
      .rows<{ id: string }>('SELECT id FROM question_relays WHERE question_id = ?', questionId)
      .map((r) => r.id);
  const answer = (text: string) =>
    d.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
      d.services.messages.answer(w, { id: 'RCP-17', question_id: questionId, text }),
    ).mutation_id;

  it('relay_id names the relay that carries the answer, also after Undo and another answer', () => {
    expect(stored().relay_id).toBeNull();
    const first = answer('Grams.');
    const [firstRelay] = relays();
    expect(stored()).toMatchObject({ answer: 'Grams.', relay_id: firstRelay });

    undoAnswer(d, first);
    expect(relays()).toEqual([]);
    expect(stored()).toMatchObject({ answer: null, relay_id: null });

    const second = answer('Ounces.');
    const [secondRelay, ...rest] = relays();
    expect(rest).toEqual([]);
    expect(secondRelay).not.toBe(firstRelay);
    expect(stored()).toMatchObject({ answer: 'Ounces.', relay_id: secondRelay });

    undoAnswer(d, second);
    expect(stored()).toMatchObject({ answer: null, relay_id: null });
  });

  it.each(['pending', 'acknowledged', 'withdrawn'])(
    'a %s relay left over from before is never the relay of a new answer',
    (state) => {
      const at = d.clock.now().toISOString();
      d.sql
        .prepare(
          `INSERT INTO question_relays (id, question_id, coordinator, state, attempt_count, version, created_at, updated_at)
           VALUES ('qrl_left_over', ?, 'codex', ?, 0, 1, ?, ?)`,
        )
        .run(questionId, state, at, at);
      const first = answer('Grams.');
      const relay = relays().find((id) => id !== 'qrl_left_over');
      expect(relay).toBeDefined();
      expect(stored().relay_id).toBe(relay);
      undoAnswer(d, first);
      expect(stored()).toMatchObject({ answer: null, relay_id: null });

      d.sql.prepare('UPDATE runs SET orchestrator = NULL WHERE id = ?').run(lead.run_id);
      answer('Ounces.');
      expect(stored()).toMatchObject({ answer: 'Ounces.', relay_id: null });
    },
  );

  it('an answer without a relay has no relay_id', () => {
    d.sql.prepare('UPDATE runs SET orchestrator = NULL WHERE id = ?').run(lead.run_id);
    answer('Grams.');
    expect(relays()).toEqual([]);
    expect(stored().relay_id).toBeNull();
  });

  it('only a saved answer and its undo raise the revision, and it never comes back', () => {
    expect(stored().revision).toBe(1);
    const first = answer('Grams.');
    expect(stored().revision).toBe(2);

    undoAnswer(d, first);
    expect(stored().revision).toBe(3);
    answer('Ounces.');
    expect(stored().revision).toBe(4);

    // Sending the answer and reading it change nothing the owner saw.
    const [relay] = relays();
    d.write(d.agent('docket-relay'), (w, s) =>
      s.messages.recordRelayAttempt(w, {
        relay_id: relay!,
        attempt_key: 'attempt-one',
        dispatch_id: 'ctx_synthetic',
      }),
    );
    const r = d.read(lead);
    const { delivery } = d.services.items.get(r, { id: 'RCP-17' } as In<'get_item'>);
    d.services.messages.markDelivered(r, delivery!);
    expect(stored().revision).toBe(4);
  });
});
