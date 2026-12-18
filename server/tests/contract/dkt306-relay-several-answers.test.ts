/**
 * DKT-650 against the relay installed today (tools/docket-relay, unchanged):
 * answers that go together are one relay, one ID and one `question.relayed`,
 * written as the owner; an answer that comes later joins it while nothing was
 * sent, and goes with a new relay once something was. The relay never holds on
 * two relays in one batch. Orca is a stub; nothing is sent. Synthetic content.
 */
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { answersOnce } from '../../src/jobs/sweeper.js';
import { askForm, readVersion, tempDir, type TempDir } from '../helpers.js';
import { ORIGIN } from '../integration/harness.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

const TOOL = join(import.meta.dirname, '..', '..', '..', 'tools', 'docket-relay', 'lib');
const lib = (name: string) => import(/* @vite-ignore */ pathToFileURL(join(TOOL, name)).href);
const { createDocket } = await lib('docket.mjs');
const { createRelay } = await lib('relay.mjs');
const { openStore } = await lib('store.mjs');

const ITEM = 'RCP-17';
const SECRET = 'PRIVATE-OWNER-TEXT';
const MIN = 60_000;
const ORCHESTRATOR = { name: 'producer-x', dispatch_id: 'ctx_real1', run_id: 'run_home1' };

interface Sent {
  to: string;
  subject: string;
  body: string;
  requestId?: string;
}
interface Relay {
  pollOnce: (signal?: AbortSignal, timeoutS?: number) => Promise<unknown>;
  flushDue: () => Promise<void>;
  state: { hold: { reason: string } | null };
}
type Result = { ok: boolean; code: string; transient: boolean };

let h: ContractHarness;
let dir: TempDir;
let session: string;
let lead: string;
let sent: Sent[];
let result: Result;
let relay: Relay;
/** Every hold the relay entered, also one it left again. */
let holds: string[];

beforeEach(async () => {
  h = await startHarness({ env: {} });
  dir = tempDir('docket-relay-650-');
  session = (expectOk(await h.call('whoami', {}, h.b)).structured as { session_id: string })
    .session_id;
  lead = String(
    expectOk(
      await h.call('claim_lead', {
        id: ITEM,
        agent_label: 'orca-w3',
        orchestrator: { ...ORCHESTRATOR, session_id: session },
      }),
    ).structured.run_id,
  );
  sent = [];
  holds = [];
  result = { ok: true, code: 'sent', transient: false };
  relay = createRelay({
    docket: createDocket({
      baseUrl: ORIGIN,
      fetchImpl: (url: string, init: RequestInit) =>
        h.server.request(url.slice(ORIGIN.length), init),
    }),
    orca: {
      showDispatch: () => Promise.resolve({ found: true, runId: 'run_home1' }),
      send: (message: Sent) => {
        sent.push(message);
        return Promise.resolve({ ...result });
      },
    },
    store: openStore(dir.dir),
    now: () => h.server.clock.now().getTime(),
    sleep: () => Promise.resolve(),
  }) as Relay;
  await relay.pollOnce(undefined, 0);
});
afterEach(async () => {
  await h.close();
  dir.cleanup();
});

const step = async () => {
  await relay.pollOnce(undefined, 0);
  await relay.flushDue();
  if (relay.state.hold) holds.push(relay.state.hold.reason);
};
const sql = () => h.server.runtime.db.sqlite;
const post = async (path: string, body: unknown = {}) => {
  const response = await h.server.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(response.status, `${path}: ${await response.clone().text()}`).toBe(200);
};
async function ask(text: string, run_id = lead, client: Client = h.a) {
  const asked = await h.call(
    'ask_owner',
    { id: ITEM, run_id, reach: 'ticket', ...askForm(text) },
    client,
  );
  return String(expectOk(asked).structured.question_id);
}
const answer = (question_id: string, text = SECRET) =>
  post(`/api/items/${ITEM}/answer`, {
    question_id,
    ...readVersion(h.server.runtime.db.sqlite, question_id),
    text,
  });
const sendNow = () => post(`/api/items/${ITEM}/questions/send`);

const relayed = () =>
  sql()
    .prepare(
      "SELECT actor_kind, summary, data FROM events WHERE type = 'question.relayed' ORDER BY seq",
    )
    .all() as { actor_kind: string; summary: string; data: string }[];
const relayOf = (id: string) =>
  (
    sql().prepare('SELECT relay_id FROM questions WHERE id = ?').get(id) as {
      relay_id: string | null;
    }
  ).relay_id;
const revisionOf = (id: string) =>
  (sql().prepare('SELECT revision FROM questions WHERE id = ?').get(id) as { revision: number })
    .revision;
const answerMutation = (id: string) =>
  (
    sql()
      .prepare(
        "SELECT mutation_id FROM events WHERE type = 'question.answered' AND json_extract(data, '$.question_id') = ? ORDER BY seq DESC LIMIT 1",
      )
      .get(id) as { mutation_id: string }
  ).mutation_id;
const relays = () =>
  sql().prepare('SELECT id, question_id, attempt_count, state FROM question_relays').all() as {
    id: string;
    question_id: string;
    attempt_count: number;
    state: string;
  }[];
const unread = () =>
  (
    sql()
      .prepare(
        'SELECT count(*) AS n FROM questions WHERE item_id = ? AND answered_at IS NOT NULL AND read_by_agent_at IS NULL',
      )
      .get(ITEM) as { n: number }
  ).n;

describe('DKT-650 several answers through the installed relay', () => {
  it('keeps the current answer relay through Undo and uses a new relay for a new answer', async () => {
    const id = await ask('Which unit should a recipe show?');
    expect(relayOf(id)).toBeNull();
    await answer(id, 'Grams.');
    const first = relayOf(id);
    expect(first).toMatch(/^qrl_/);
    await post(`/api/mutations/${answerMutation(id)}/undo`);
    expect(relayOf(id)).toBeNull();
    expect(relays()).toEqual([]);
    await answer(id, 'Ounces.');
    expect(relayOf(id)).toMatch(/^qrl_/);
    expect(relayOf(id)).not.toBe(first);
    await post(`/api/mutations/${answerMutation(id)}/undo`);
    expect(relayOf(id)).toBeNull();
  });

  it.each(['pending', 'acknowledged', 'withdrawn'])(
    'does not reuse a %s relay left over from an earlier answer',
    async (state) => {
      const id = await ask('Which unit should a recipe show?');
      const at = h.server.clock.now().toISOString();
      sql()
        .prepare(
          `INSERT INTO question_relays (id, question_id, coordinator, state, attempt_count, version, created_at, updated_at)
           VALUES ('qrl_left_over', ?, 'producer-x', ?, 0, 1, ?, ?)`,
        )
        .run(id, state, at, at);
      await answer(id, 'Grams.');
      expect(relayOf(id)).toMatch(/^qrl_/);
      expect(relayOf(id)).not.toBe('qrl_left_over');
      await post(`/api/mutations/${answerMutation(id)}/undo`);
      expect(relayOf(id)).toBeNull();
      sql().prepare('UPDATE runs SET orchestrator = NULL WHERE id = ?').run(lead);
      await answer(id, 'Ounces.');
      expect(relayOf(id)).toBeNull();
    },
  );

  it('leaves relay_id empty when the asking run has no coordinator', async () => {
    const id = await ask('Which unit should a recipe show?');
    sql().prepare('UPDATE runs SET orchestrator = NULL WHERE id = ?').run(lead);
    await answer(id, 'Grams.');
    expect(relayOf(id)).toBeNull();
  });

  it('raises revision on save and Undo but not on relay attempt or agent read', async () => {
    const id = await ask('Which unit should a recipe show?');
    expect(revisionOf(id)).toBe(1);
    await answer(id, 'Grams.');
    expect(revisionOf(id)).toBe(2);
    await post(`/api/mutations/${answerMutation(id)}/undo`);
    expect(revisionOf(id)).toBe(3);
    await answer(id, 'Ounces.');
    expect(revisionOf(id)).toBe(4);
    await step();
    expectOk(await h.call('get_item', { id: ITEM, run_id: lead }));
    expect(revisionOf(id)).toBe(4);
  });

  it('six answers within two minutes are one relay and one message', async () => {
    const ids: string[] = [];
    for (let n = 1; n <= 6; n += 1) ids.push(await ask(`Which plan rule ${n} holds?`));
    for (const id of ids) {
      await answer(id);
      h.server.clock.advance(10_000);
      await step();
    }
    // Held: nothing was relayed while the owner answered.
    expect(relayed()).toEqual([]);
    expect(sent).toEqual([]);

    h.server.clock.advance(2 * MIN);
    expect(answersOnce(h.server.runtime)).toBe(1);
    await step();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toContain(`${ITEM} was updated from the owner side in Docket (answer).`);
    expect(JSON.stringify(sent)).not.toContain(SECRET);
    const [only] = relays();
    expect(relays()).toEqual([
      {
        id: expect.stringMatching(/^qrl_/),
        question_id: ids[0],
        attempt_count: 1,
        state: 'pending',
      },
    ]);
    expect(ids.map(relayOf)).toEqual(ids.map(() => only!.id));
    expect(relayed()).toEqual([
      {
        actor_kind: 'owner',
        summary: `Answer relay ${only!.id} for asking run ${lead} ready for named coordinator producer-x`,
        data: expect.any(String),
      },
    ]);
    expect(unread()).toBe(6);
    expect(holds).toEqual([]);
  });

  it('an answer sent before the first attempt joins the relay, without another coordinator event', async () => {
    const first = await ask('Which unit should a recipe show?');
    const second = await ask('Which order should a list use?');
    const third = await ask('Which colour should a tag have?');
    await answer(first);
    await answer(second);
    await sendNow();
    // The last question, answered alone, goes at once and rides along.
    await answer(third);
    expect(relayed()).toHaveLength(1);
    expect(
      sql()
        .prepare(
          "SELECT json_extract(data, '$.question_id') AS id FROM events WHERE type = 'question.relay_joined'",
        )
        .all(),
    ).toEqual([{ id: third }]);
    await step();
    expect(sent).toHaveLength(1);
    expect([first, second, third].map(relayOf)).toEqual(Array(3).fill(relays()[0]!.id));
    expect(holds).toEqual([]);

    // The coordinator acknowledges with any answer of the relay: it is looked up by its ID.
    const ack = {
      question_id: third,
      coordinator: ORCHESTRATOR.name,
      agent_label: ORCHESTRATOR.name,
      dispatch_id: ORCHESTRATOR.dispatch_id,
    };
    expectOk(await h.call('ack_question_relay', ack, h.b));
    expect(relays()).toMatchObject([{ state: 'acknowledged' }]);
  });

  it('an answer after an attempt, acknowledged or not, goes with a new relay', async () => {
    const first = await ask('Which unit should a recipe show?');
    const second = await ask('Which order should a list use?');
    await answer(first);
    await sendNow();
    await step();
    expect(sent).toHaveLength(1);
    // Not acknowledged: the next answer is not left behind in the old relay.
    await answer(second);
    await step();
    expect(sent).toHaveLength(2);
    expect(relays()).toHaveLength(2);
    expect(relayOf(second)).not.toBe(relayOf(first));
    expect(sent[1]!.requestId).not.toBe(sent[0]!.requestId);
    expect(relayed()).toHaveLength(2);
    expect(holds).toEqual([]);
  });

  it('the 2 minutes then an answer while the first send keeps failing: never two relays in one send', async () => {
    result = { ok: false, code: 'runtime_unavailable', transient: true };
    const first = await ask('Which unit should a recipe show?');
    const second = await ask('Which order should a list use?');
    const third = await ask('Which colour should a tag have?');
    await answer(first);
    await answer(second);
    h.server.clock.advance(2 * MIN);
    // A needed question is left, so the 2 minutes send nothing: the owner presses Send.
    await sendNow();
    await step();
    expect(relays()).toMatchObject([{ attempt_count: 1, state: 'pending' }]);
    await answer(third);
    expect(relays()).toHaveLength(2);
    await step();
    result = { ok: true, code: 'sent', transient: false };
    for (let i = 0; i < 4; i += 1) {
      h.server.clock.advance(5 * MIN);
      await step();
    }
    const delivered = new Set(sent.map((m) => m.requestId));
    expect(delivered.size).toBe(2);
    expect(relays().map((r) => r.attempt_count)).toEqual([1, 1]);
    expect(holds).toEqual([]);
    expect(unread()).toBe(3);
  });

  it('two runs after a handover: the old run’s answers go to its coordinator, the new run’s to its own', async () => {
    const first = await ask('Which unit should a recipe show?');
    const second = await ask('Which order should a list use?');
    expectOk(await h.call('release_lead', { id: ITEM, run_id: lead, reason: 'Handing over.' }));
    const next = String(
      expectOk(
        await h.call('claim_lead', {
          id: ITEM,
          agent_label: 'orca-w4',
          orchestrator: { ...ORCHESTRATOR, dispatch_id: 'ctx_real2', session_id: session },
        }),
      ).structured.run_id,
    );
    await answer(first);
    await answer(second);
    h.server.clock.advance(2 * MIN);
    expect(answersOnce(h.server.runtime)).toBe(1);
    await step();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toContain(`Docket run ${lead}`);
    expect(relayed()).toHaveLength(1);

    // The new run asks and is answered alone: a relay of its own.
    const third = await ask('Which colour should a tag have?', next);
    await answer(third);
    await step();
    expect(sent).toHaveLength(2);
    expect(sent[1]!.body).toContain(`Docket run ${next}`);
    expect(relayOf(third)).not.toBe(relayOf(first));
    expect(holds).toEqual([]);
    // The new lead reads every answer once.
    const read = async () => {
      const result = expectOk(await h.call('get_item', { id: ITEM, run_id: next }));
      return (result.structured.item as { questions?: { answer: string | null }[] }).questions;
    };
    expect((await read())!.filter((q) => q.answer !== null)).toHaveLength(3);
    expect(unread()).toBe(0);
    expect(await read()).toBeUndefined();
  });

  it('two coordinators on one item: each gets its own relay, one after the other', async () => {
    const child = String(
      expectOk(
        await h.call('start_run', {
          id: ITEM,
          parent_run_id: lead,
          agent_label: 'child-worker',
          orchestrator: {
            name: 'child-coordinator',
            dispatch_id: 'ctx_child1',
            run_id: 'run_childhome1',
            session_id: session,
          },
        }),
      ).structured.run_id,
    );
    const mine = await ask('Which unit should a recipe show?');
    const theirs = await ask('Which order should a list use?', child);
    await answer(mine);
    await answer(theirs);
    h.server.clock.advance(2 * MIN);
    expect(answersOnce(h.server.runtime)).toBe(1);
    expect(relayed()).toHaveLength(1);
    await step();
    expect(sent).toHaveLength(1);
    // The other coordinator's relay is written once the first one went.
    expect(answersOnce(h.server.runtime)).toBe(1);
    await step();
    expect(sent).toHaveLength(2);
    expect(sent[0]!.body).toContain(`Docket run ${lead}`);
    expect(sent[1]!.body).toContain(`Docket run ${child}`);
    expect(sent[1]!.body).toContain('dispatch ctx_child1');
    expect(relayOf(mine)).not.toBe(relayOf(theirs));
    expect(answersOnce(h.server.runtime)).toBe(0);
    expect(holds).toEqual([]);
  });

  it('undoing one answer leaves the relay the others share', async () => {
    const first = await ask('Which unit should a recipe show?');
    const second = await ask('Which order should a list use?');
    await answer(first);
    await sendNow();
    await answer(second);
    const shared = relayOf(first);
    expect(relayOf(second)).toBe(shared);
    const { mutation_id } = sql()
      .prepare(
        "SELECT mutation_id FROM events WHERE type = 'question.answered' AND json_extract(data, '$.question_id') = ?",
      )
      .get(second) as { mutation_id: string };
    await post(`/api/mutations/${mutation_id}/undo`);
    expect(relayOf(second)).toBeNull();
    expect(relays()).toEqual([
      { id: shared, question_id: first, attempt_count: 0, state: 'pending' },
    ]);
    await step();
    expect(sent).toHaveLength(1);
    expect(relays()).toMatchObject([{ id: shared, attempt_count: 1 }]);
    expect(holds).toEqual([]);
  });
});
