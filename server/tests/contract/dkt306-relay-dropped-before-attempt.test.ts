/** DKT-806: a coordinator relay discarded before any send must not absorb a later answer. */
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { askForm, readVersion, tempDir, type TempDir } from '../helpers.js';
import { ORIGIN } from '../integration/harness.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

const TOOL = join(import.meta.dirname, '..', '..', '..', 'tools', 'docket-relay', 'lib');
const lib = (name: string) => import(/* @vite-ignore */ pathToFileURL(join(TOOL, name)).href);
const { createDocket } = await lib('docket.mjs');
const { createRelay } = await lib('relay.mjs');
const { openStore } = await lib('store.mjs');
const { reconcileSkip } = await lib('hold.mjs');
const ITEM = 'RCP-17';
const ORCHESTRATOR = { name: 'producer-x', dispatch_id: 'ctx_real1', run_id: 'run_home1' };

let h: ContractHarness;
let dir: TempDir;
let relay: {
  pollOnce: (signal?: AbortSignal, timeoutS?: number) => Promise<unknown>;
  flushDue: () => Promise<void>;
  state: { hold: { reason: string } | null; undelivered: { reason: string }[] };
};
let sent: { to: string; body: string; requestId?: string }[];
let session: string;

beforeEach(async () => {
  h = await startHarness({ env: {} });
  dir = tempDir('dkt806-relay-');
  session = (expectOk(await h.call('whoami', {}, h.b)).structured as { session_id: string })
    .session_id;
  sent = [];
  relay = createRelay({
    docket: createDocket({
      baseUrl: ORIGIN,
      fetchImpl: (url: string, init: RequestInit) =>
        h.server.request(url.slice(ORIGIN.length), init),
    }),
    orca: {
      showDispatch: () => Promise.resolve({ found: true, runId: 'run_home1' }),
      send: (message: { to: string; body: string; requestId?: string }) => {
        sent.push(message);
        return Promise.resolve({ ok: true, code: 'sent', transient: false });
      },
    },
    store: openStore(dir.dir),
    now: () => h.server.clock.now().getTime(),
    sleep: () => Promise.resolve(),
  });
  await relay.pollOnce(undefined, 0);
});

afterEach(async () => {
  await h.close();
  dir.cleanup();
});

const sql = () => h.server.runtime.db.sqlite;
const step = async () => {
  await relay.pollOnce(undefined, 0);
  await relay.flushDue();
};
const claim = async () =>
  String(
    expectOk(
      await h.call('claim_lead', {
        id: ITEM,
        agent_label: 'worker',
        orchestrator: { ...ORCHESTRATOR, session_id: session },
      }),
    ).structured.run_id,
  );
const ask = async (run_id: string, text: string) =>
  String(
    expectOk(await h.call('ask_owner', { id: ITEM, run_id, reach: 'ticket', ...askForm(text) }))
      .structured.question_id,
  );
const answer = async (question_id: string) => {
  const response = await h.server.request(`/api/items/${ITEM}/answer`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ question_id, ...readVersion(sql(), question_id), text: 'Approved.' }),
  });
  expect(response.status, await response.clone().text()).toBe(200);
};
const relayOf = (id: string) =>
  (
    sql().prepare('SELECT relay_id FROM questions WHERE id = ?').get(id) as {
      relay_id: string | null;
    }
  ).relay_id;
const relayed = () =>
  sql().prepare("SELECT id FROM events WHERE type = 'question.relayed' ORDER BY seq").all();

it('creates a new coordinator message after a zero-attempt relay was dropped', async () => {
  let lead = await claim();
  const first = await ask(lead, 'Which unit should the recipe show?');
  // The item API keeps only five recent runs. Ended asker A falls out of that
  // bounded read while a successor lead can still ask and receive answers.
  for (let n = 0; n < 6; n += 1) {
    expectOk(await h.call('release_lead', { id: ITEM, run_id: lead, reason: 'Handover.' }));
    h.server.clock.advance(1_000);
    lead = await claim();
  }
  await answer(first);
  const dropped = relayOf(first);
  expect(dropped).toMatch(/^qrl_/);
  await step();
  expect(sent).toEqual([]);
  expect(relay.state.undelivered).toContainEqual(
    expect.objectContaining({ reason: 'answer_relay_run_missing' }),
  );
  expect(relay.state.hold).toBeNull();

  const second = await ask(lead, 'Which order should the list use?');
  await answer(second);
  await step();
  expect(relayOf(second)).toMatch(/^qrl_/);
  expect(relayOf(second)).not.toBe(dropped);
  expect(relayed()).toHaveLength(2);
  expect(sent).toHaveLength(1);
  expect(sent[0]!.body).toContain('answer');
  expect(relay.state.hold).toBeNull();

  const read = async () => expectOk(await h.call('get_item', { id: ITEM, run_id: lead }));
  const firstRead = await read();
  expect(
    (
      firstRead.structured.item as { questions?: { question_id: string; answer: string }[] }
    ).questions?.filter((q) => q.answer),
  ).toHaveLength(2);
  const secondRead = await read();
  expect((secondRead.structured.item as { questions?: unknown[] }).questions).toBeUndefined();
});

it('audits E=100 before reporting, then keeps a concurrent E+1 relay outside the skip', async () => {
  const store = openStore(dir.dir);
  store.state.cursor = '0';
  store.state.hold = {
    state: 'hold_reconcile',
    reason: 'state_unreadable',
    since: h.server.clock.now().toISOString(),
    cursor: '0',
  };
  store.save();
  const anchorAt = h.server.clock.now().toISOString();
  let feedHead = '100';
  const calls: { auditId: string; throughCursor: string; anchorAt: string }[] = [];
  const append = store.appendAudit;
  store.appendAudit = (record: { audit_id: string }) => {
    append(record);
    // B is saved and receives a new relay at 101 after the operator audited E.
    feedHead = '101';
  };
  const docket = {
    currentCursor: async () => feedHead,
    wait: async () => ({
      events: [{ cursor: '100', at: anchorAt }],
      next_cursor: '100',
    }),
    recordRelayDiscard: async (input: {
      auditId: string;
      throughCursor: string;
      anchorAt: string;
    }) => {
      calls.push(input);
      const audit = JSON.parse(
        (await import('node:fs')).readFileSync(join(dir.dir, 'reconcile-audit.jsonl'), 'utf8'),
      ) as { audit_id: string; to_cursor: string };
      expect(audit.audit_id).toBe(input.auditId);
      expect(audit.to_cursor).toBe('100');
      const intent = JSON.parse(
        (await import('node:fs')).readFileSync(join(dir.dir, 'state.json'), 'utf8'),
      ) as { pending_skip?: { to_cursor: string; audit_id: string } };
      expect(intent.pending_skip).toMatchObject({ to_cursor: '100', audit_id: input.auditId });
      return { through_cursor: input.throughCursor, anchor_at: input.anchorAt };
    },
  };
  const result = await reconcileSkip({
    store,
    docket,
    log: () => {},
    reason: 'Operator reviewed the skipped feed',
    now: () => h.server.clock.now().getTime(),
  });
  expect(result).toMatchObject({ ok: true, audit_id: expect.any(String) });
  expect(calls).toEqual([{ auditId: result.audit_id, throughCursor: '100', anchorAt }]);
  expect(store.state.cursor).toBe('100');
  expect(feedHead).toBe('101');
});
