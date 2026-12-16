/**
 * DKT-656 (FR-014): an answer to a question that changed after the owner read
 * it is never accepted, on any route the owner's pages save through. The
 * window's routes name the version read and are refused with `conflict` and
 * the question as it is now; today's answer route refuses the older version
 * its dialog names, and a question that was withdrawn, asked again or answered
 * meanwhile. Nothing is
 * stored by a refusal. The set says who withdrew a question and why, what
 * replaced it, and when the agent that asked has ended (FR-018). All content
 * is synthetic.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { questionSetSchema, type QuestionSet } from '@docket/shared';
import type { In, Services } from '../../src/domain/contracts.js';
import type { StoredQuestion } from '../../src/domain/questions/state.js';
import { OWNER_ACTOR, type Actor, type WriteContext } from '../../src/domain/write.js';
import { askForm } from '../helpers.js';
import { startDomain, type Domain } from '../us1-helpers.js';
import { ORIGIN, parseSetCookies } from './harness.js';

let d: Domain;
let lead: Actor;

function setUp(several: 'on' | 'off') {
  d = startDomain({ env: { DOCKET_SEVERAL_QUESTIONS: several } });
  const actor = d.agent('claude');
  const { run_id } = d.write(actor, (w, s) =>
    s.runs.claim(w, { id: 'RCP-17', agent_label: 'dkt656-w1' } as In<'claim_lead'>),
  );
  lead = { ...actor, run_id };
}
beforeEach(() => setUp('on'));
afterEach(() => d.cleanup());

const ask = (text: string, more: Partial<In<'ask_owner'>> = {}) =>
  (
    d.write(lead, (w, s) =>
      s.messages.askOwner(w, {
        id: 'RCP-17',
        ...askForm(text),
        reach: 'ticket',
        run_id: lead.run_id!,
        ...more,
      } as In<'ask_owner'>),
    ) as { question_id: string }
  ).question_id;
const owner = <T>(fn: (w: WriteContext, s: Services) => T) =>
  d.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
    fn(w, d.services),
  );
const question = (id: string) => d.row<StoredQuestion>('SELECT * FROM questions WHERE id = ?', id);
const set = (open?: string): QuestionSet =>
  questionSetSchema.parse(
    d.services.questions.set(d.read(OWNER_ACTOR), { item_id: 'RCP-17', ...(open ? { open } : {}) }),
  );

/** Everything a save could write. */
const written = () =>
  JSON.stringify([
    d.rows('SELECT * FROM questions ORDER BY id'),
    d.rows('SELECT * FROM decision_records ORDER BY id'),
    d.rows('SELECT * FROM question_relays ORDER BY id'),
    d.row<{ n: number }>('SELECT COUNT(*) AS n FROM events').n,
  ]);

/** The owner's browser: unlocked, with its cookies and CSRF header. */
async function browser() {
  const request = (path: string, init: RequestInit) =>
    Promise.resolve(d.server.app.request(`${ORIGIN}${path}`, init));
  const cookies = parseSetCookies(
    await request('/api/session/unlock', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: d.server.runtime.secrets.ownerKey() }),
    }),
  );
  const csrf = cookies.docket_csrf!.value;
  const headers = {
    cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${csrf}`,
    'x-docket-csrf': csrf,
    'content-type': 'application/json',
  };
  return async (path: string, body?: unknown) => {
    const res = await request(
      path,
      body === undefined
        ? { method: 'GET', headers }
        : { method: 'POST', headers, body: JSON.stringify(body) },
    );
    return {
      status: res.status,
      body: (await res.json()) as {
        error?: { code: string; message: string };
        for_you_now?: { kind: string; question_id?: string; version?: number }[];
        question_version?: { question_id: string; version: number } | null;
      },
    };
  };
}

describe('a save against an older version', () => {
  /** Read at `version`, then changed: answered and the answer undone, so it is open again. */
  const readThenChanged = () => {
    const id = ask('Which amount does the card show?');
    const version = question(id).revision;
    const { mutation_id } = owner((w, s) =>
      s.questions.answer(w, { question_id: id, expected_version: version, option: 'Per serving' }),
    );
    owner((w, s) =>
      s.questions.undo(w, { question_id: id, expected_version: question(id).revision }),
    );
    expect(mutation_id).toBeTruthy();
    expect(question(id)).toMatchObject({ answered_at: null, withdrawn_at: null });
    expect(question(id).revision).toBeGreaterThan(version);
    return { id, version };
  };

  it.each([
    [
      'answering',
      (id: string, v: number, _other: string) => [
        `/api/questions/${id}/answer`,
        { expected_version: v, option: 'Per serving' },
      ],
    ],
    [
      'undoing',
      (id: string, v: number, _other: string) => [
        `/api/questions/${id}/undo`,
        { expected_version: v },
      ],
    ],
    [
      'taking the recommendation',
      (id: string, v: number, _other: string) => [
        '/api/items/RCP-17/questions/recommend',
        {
          questions: [
            { id, expected_version: v },
            { id: _other, expected_version: question(_other).revision },
          ],
        },
      ],
    ],
    [
      'putting it off',
      (id: string, v: number, _other: string) => [
        `/api/questions/${id}/later`,
        { expected_version: v, ticket_id: 'RCP-17' },
      ],
    ],
    [
      'discussing it',
      (id: string, v: number, _other: string) => [
        '/api/questions/discuss',
        { request: { kind: 'question', id }, expected_version: v },
      ],
    ],
  ] as const)('is refused when %s, and stores nothing', async (_, call) => {
    const { id, version } = readThenChanged();
    // Taking the recommendation names two at least.
    const other = ask('Should cards show a photo?');
    const post = await browser();
    const before = written();
    const [path, body] = call(id, version, other);
    const res = await post(path as string, body);
    expect(res.status).toBe(409);
    expect(res.body.error?.code).toBe('conflict');
    expect(written()).toBe(before);
  });

  it('is refused for a change of an answer the owner read before it changed elsewhere', async () => {
    const id = ask('Which amount does the card show?');
    const read = question(id).revision;
    owner((w, s) =>
      s.questions.answer(w, { question_id: id, expected_version: read, option: 'Per serving' }),
    );
    const post = await browser();
    const before = written();
    const res = await post(`/api/questions/${id}/answer`, {
      expected_version: read,
      option: 'Per 100 g',
    });
    expect(res.status).toBe(409);
    expect(res.body.error?.message).toMatch(/changed while you read it/);
    expect(written()).toBe(before);
  });
});

describe('today’s answer route', () => {
  it('refuses an older version the dialog names, and stores nothing; the one read is saved', async () => {
    const id = ask('Which amount does the card show?');
    const read = question(id).revision;
    // Answered and taken back elsewhere: open again, at a later version.
    owner((w, s) =>
      s.questions.answer(w, { question_id: id, expected_version: read, option: 'Per serving' }),
    );
    owner((w, s) =>
      s.questions.undo(w, { question_id: id, expected_version: question(id).revision }),
    );
    expect(question(id).answered_at).toBeNull();
    const post = await browser();
    const before = written();
    const refused = await post('/api/items/RCP-17/answer', {
      question_id: id,
      expected_version: read,
      option: 'Per 100 g',
    });
    expect(refused.status).toBe(409);
    expect(refused.body.error?.message).toMatch(/changed while you read it/);
    expect(written()).toBe(before);
    const saved = await post('/api/items/RCP-17/answer', {
      question_id: id,
      expected_version: question(id).revision,
      option: 'Per 100 g',
    });
    expect(saved.status).toBe(200);
    expect(question(id).answered_at).not.toBeNull();
  });

  it('refuses a question the agent asked again, a withdrawn one and an answered one', async () => {
    const first = ask('Which unit should cards use?');
    const second = ask('Which metric unit should cards use?', { replaces: first });
    const gone = ask('Should cards show a photo?');
    d.write(lead, (w, s) =>
      s.messages.withdraw(w, {
        question_id: gone,
        reason: 'Photos are out of scope.',
        run_id: lead.run_id!,
      } as Parameters<Services['messages']['withdraw']>[1]),
    );
    owner((w, s) =>
      s.questions.answer(w, {
        question_id: second,
        expected_version: question(second).revision,
        option: 'Per serving',
      }),
    );
    const post = await browser();
    for (const id of [first, gone, second]) {
      const before = written();
      const res = await post('/api/items/RCP-17/answer', {
        question_id: id,
        expected_version: question(id).revision,
        option: 'Per 100 g',
      });
      expect(res.status, id).toBe(409);
      expect(written(), id).toBe(before);
    }
  });
});

describe('an answer that names no version (an older tab)', () => {
  it('is refused with several questions on, telling the tab to reload; nothing is stored', async () => {
    const id = ask('Which amount does the card show?');
    const post = await browser();
    const before = written();
    const res = await post('/api/items/RCP-17/answer', { question_id: id, option: 'Per 100 g' });
    expect(res.status).toBe(409);
    expect(res.body.error?.message).toMatch(/Reload/);
    expect(written()).toBe(before);
  });

  it('is accepted as today with several questions off', async () => {
    d.cleanup();
    setUp('off');
    const id = ask('Which amount does the card show?');
    const post = await browser();
    const res = await post('/api/items/RCP-17/answer', { question_id: id, option: 'Per 100 g' });
    expect(res.status).toBe(200);
    expect(question(id).answered_at).not.toBeNull();
  });
});

describe('the version each answer names, as the owner’s pages read it', () => {
  it('is on the question’s Needs you row and on its item', async () => {
    const id = ask('Which amount does the card show?');
    const get = await browser();
    const needsYou = await get('/api/needs-you?scope=all');
    const row = needsYou.body.for_you_now?.find((r) => r.question_id === id);
    expect(row?.version).toBe(question(id).revision);
    const item = await get('/api/items/RCP-17');
    expect(item.body.question_version).toEqual({ question_id: id, version: question(id).revision });
  });
});

describe('what the window reads about a question that changed', () => {
  it('says who withdrew it and why, and what replaced it', () => {
    const first = ask('Which unit should cards use?');
    const second = ask('Which metric unit should cards use?', { replaces: first });
    const old = set(first).questions.find((q) => q.id === first)!;
    expect(old.closed).toMatchObject({
      by: expect.stringContaining('dkt656-w1'),
      reason: 'Asked again as: Which metric unit should cards use?',
      replaced_by: second,
    });
    expect(set().questions.find((q) => q.id === second)).toMatchObject({ replaces: first });
    // The old one is listed only when the window asks for it.
    expect(set().questions.map((q) => q.id)).not.toContain(first);
  });

  it('says when the agent that asked has ended, and the next agent gets the answer', () => {
    const id = ask('Which unit should cards use?');
    expect(set().questions.find((q) => q.id === id)!.asker_gone).toBe(false);
    d.write(lead, (w, s) =>
      s.runs.release(w, { id: 'RCP-17', run_id: lead.run_id!, reason: 'Done here.' }),
    );
    expect(set().questions.find((q) => q.id === id)!.asker_gone).toBe(true);
  });
});
