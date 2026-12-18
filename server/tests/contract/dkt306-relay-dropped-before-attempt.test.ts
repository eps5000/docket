/** DKT-806: a coordinator relay discarded before any send must not absorb a later answer. */
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { askForm, readVersion, tempDir, type TempDir } from '../helpers.js';
import { ORIGIN } from '../integration/harness.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';
import { answersOnce } from '../../src/jobs/sweeper.js';
import { randomUUID } from 'node:crypto';

const TOOL = join(import.meta.dirname, '..', '..', '..', 'tools', 'docket-relay', 'lib');
const lib = (name: string) => import(/* @vite-ignore */ pathToFileURL(join(TOOL, name)).href);
const { createDocket } = await lib('docket.mjs');
const { createRelay } = await lib('relay.mjs');
const { openStore } = await lib('store.mjs');
const { checkFeed, reconcileSkip } = await lib('hold.mjs');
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
  sql().prepare("SELECT seq FROM events WHERE type = 'question.relayed' ORDER BY seq").all();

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
      ) as { audit_id: string; to_cursor: string; anchor_at: string };
      expect(audit.audit_id).toBe(input.auditId);
      expect(audit.to_cursor).toBe('100');
      expect(audit.anchor_at).toBe(anchorAt);
      const intent = JSON.parse(
        (await import('node:fs')).readFileSync(join(dir.dir, 'state.json'), 'utf8'),
      ) as { pending_skip?: { to_cursor: string; audit_id: string } };
      expect(intent.pending_skip).toMatchObject({ to_cursor: '100', audit_id: input.auditId });
      return {
        audit_id: input.auditId,
        through_cursor: input.throughCursor,
        anchor_at: input.anchorAt,
        discarded_count: 1,
        detached_count: 0,
      };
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

it('keeps the scanned E=100 when a new B=101 appears before the audit', async () => {
  const store = openStore(dir.dir);
  store.state.cursor = '0';
  store.state.anchor = null;
  store.state.hold = {
    state: 'hold_reconcile',
    reason: 'stale',
    since: h.server.clock.now().toISOString(),
    cursor: '0',
  };
  store.save();
  const at = h.server.clock.now().toISOString();
  const a = {
    cursor: '100',
    at,
    type: 'owner_note.added',
    item_id: ITEM,
    actor: 'owner',
    summary: 'A note was added',
  };
  let feedHead = '100';
  const cuts: string[] = [];
  const docket = {
    wait: async ({ cursor }: { cursor: string }) => {
      if (cursor === '0') {
        // The scan was complete at 100; B is now born at 101 before audit.
        feedHead = '101';
      }
      return { events: [a], next_cursor: '100', full: false };
    },
    currentCursor: async () => feedHead,
    recordRelayDiscard: async (input: {
      auditId: string;
      throughCursor: string;
      anchorAt: string;
    }) => {
      cuts.push(input.throughCursor);
      return {
        audit_id: input.auditId,
        through_cursor: input.throughCursor,
        anchor_at: input.anchorAt,
        discarded_count: 1,
        detached_count: 0,
      };
    },
  };
  expect(await reconcileSkip({ store, docket, log: () => {}, reason: 'Reviewed' })).toMatchObject({
    ok: true,
    backlog_known: true,
  });
  expect(feedHead).toBe('101');
  expect(cuts).toEqual(['100']);
  expect(store.state.cursor).toBe('100');
  const audit = JSON.parse(
    (await import('node:fs')).readFileSync(join(dir.dir, 'reconcile-audit.jsonl'), 'utf8'),
  ) as { to_cursor: string; items: { item: string }[] };
  expect(audit.to_cursor).toBe('100');
  expect(audit.items).toEqual([expect.objectContaining({ item: ITEM })]);
});

it('settles the exact E once, detaches only post-E joins, and re-relays them once', async () => {
  const lead = await claim();
  const first = await ask(lead, 'First answer?');
  await answer(first);
  const oldRelay = relayOf(first);
  const boundary = sql().prepare('SELECT seq, at FROM events ORDER BY seq DESC LIMIT 1').get() as {
    seq: number;
    at: string;
  };
  const second = await ask(lead, 'Second answer?');
  await answer(second);
  expect(relayOf(second)).toBe(oldRelay);
  const docket = createDocket({
    baseUrl: ORIGIN,
    fetchImpl: (url: string, init: RequestInit) => h.server.request(url.slice(ORIGIN.length), init),
  });
  const input = {
    auditId: randomUUID(),
    throughCursor: String(boundary.seq),
    anchorAt: boundary.at,
  };
  const firstResult = await docket.recordRelayDiscard(input);
  expect(firstResult).toMatchObject({
    audit_id: input.auditId,
    through_cursor: input.throughCursor,
    discarded_count: 1,
    detached_count: 1,
  });
  expect(await docket.recordRelayDiscard(input)).toMatchObject(firstResult);
  expect(relayOf(first)).toBe(oldRelay);
  expect(relayOf(second)).toBeNull();
  expect(answersOnce(h.server.runtime)).toBe(1);
  expect(relayOf(second)).toMatch(/^qrl_/);
  expect(relayOf(second)).not.toBe(oldRelay);
  expect(relayed()).toHaveLength(2);
  expect(answersOnce(h.server.runtime)).toBe(0);
  const later = sql()
    .prepare("SELECT seq FROM events WHERE type = 'question.relayed' ORDER BY seq DESC LIMIT 1")
    .get() as { seq: number };
  expect(later.seq).toBeGreaterThan(boundary.seq);
  const read = async () => expectOk(await h.call('get_item', { id: ITEM, run_id: lead }));
  expect(((await read()).structured.item as { questions?: unknown[] }).questions).toHaveLength(2);
  expect(((await read()).structured.item as { questions?: unknown[] }).questions).toBeUndefined();
});

it('re-relays an answer saved before E but joined to old A only after E', async () => {
  const lead = await claim();
  const first = await ask(lead, 'First answer?');
  await answer(first);
  const oldRelay = relayOf(first);
  const held = await ask(lead, 'Held answer?');
  const last = await ask(lead, 'Last answer?');
  await answer(held);
  expect(relayOf(held)).toBeNull();
  const boundary = sql().prepare('SELECT seq, at FROM events ORDER BY seq DESC LIMIT 1').get() as {
    seq: number;
    at: string;
  };
  await answer(last);
  h.server.clock.advance(2 * 60_000);
  expect(answersOnce(h.server.runtime)).toBe(1);
  expect(relayOf(held)).toBe(oldRelay);
  expect(relayOf(last)).toBe(oldRelay);
  const docket = createDocket({
    baseUrl: ORIGIN,
    fetchImpl: (url: string, init: RequestInit) => h.server.request(url.slice(ORIGIN.length), init),
  });
  expect(
    await docket.recordRelayDiscard({
      auditId: randomUUID(),
      throughCursor: String(boundary.seq),
      anchorAt: boundary.at,
    }),
  ).toMatchObject({ discarded_count: 1, detached_count: 2 });
  expect(relayOf(held)).toBeNull();
  expect(relayOf(last)).toBeNull();
  expect(answersOnce(h.server.runtime)).toBe(1);
  expect(relayOf(held)).toMatch(/^qrl_/);
  expect(relayOf(held)).toBe(relayOf(last));
  expect(relayOf(held)).not.toBe(oldRelay);
  expect(relayed()).toHaveLength(2);
  expect(answersOnce(h.server.runtime)).toBe(0);
});

it('audits and settles a skip when its exact feed tip is quiet', async () => {
  const lead = await claim();
  const first = await ask(lead, 'One answer?');
  await answer(first);
  const docket = createDocket({
    baseUrl: ORIGIN,
    fetchImpl: (url: string, init: RequestInit) => h.server.request(url.slice(ORIGIN.length), init),
  });
  const before = sql().prepare('SELECT seq, at FROM events ORDER BY seq DESC LIMIT 1').get() as {
    seq: number;
    at: string;
  };
  await docket.recordRelayDiscard({
    auditId: randomUUID(),
    throughCursor: String(before.seq),
    anchorAt: before.at,
  });
  const quiet = sql()
    .prepare('SELECT seq, at, type FROM events ORDER BY seq DESC LIMIT 1')
    .get() as {
    seq: number;
    at: string;
    type: string;
  };
  expect(quiet.type).toBe('question.relay_discarded');
  const store = openStore(dir.dir);
  store.state.cursor = '0';
  store.state.anchor = null;
  store.state.hold = {
    state: 'hold_reconcile',
    reason: 'state_unreadable',
    since: h.server.clock.now().toISOString(),
    cursor: '0',
  };
  store.save();
  expect(
    await reconcileSkip({ store, docket, log: () => {}, reason: 'Audited quiet tip' }),
  ).toMatchObject({
    ok: true,
  });
  expect(store.state.cursor).toBe(String(quiet.seq));
  expect(store.state.anchor).toEqual({ cursor: String(quiet.seq), at: quiet.at });
  expect(await checkFeed(docket, store.state)).toBeNull();
});

it('refuses a foreign client and a false anchor without changing relay state', async () => {
  const lead = await claim();
  const first = await ask(lead, 'One answer?');
  await answer(first);
  const boundary = sql().prepare('SELECT seq, at FROM events ORDER BY seq DESC LIMIT 1').get() as {
    seq: number;
    at: string;
  };
  const input = {
    audit_id: randomUUID(),
    through_cursor: String(boundary.seq),
    anchor_at: boundary.at,
  };
  const foreign = await h.call('record_question_relay_discard', input, h.b);
  expect(foreign.isError).toBe(true);
  const docket = createDocket({
    baseUrl: ORIGIN,
    fetchImpl: (url: string, init: RequestInit) => h.server.request(url.slice(ORIGIN.length), init),
  });
  await expect(
    docket.recordRelayDiscard({
      auditId: input.audit_id,
      throughCursor: input.through_cursor,
      anchorAt: 'false-anchor',
    }),
  ).rejects.toMatchObject({ code: 'relay_discard_rejected' });
  expect(
    (
      sql().prepare('SELECT state FROM question_relays WHERE id = ?').get(relayOf(first)) as {
        state: string;
      }
    ).state,
  ).toBe('pending');
});

it('leaves an attempted A and a fresh B relay after E untouched', async () => {
  const lead = await claim();
  const first = await ask(lead, 'First answer?');
  await answer(first);
  const oldRelay = relayOf(first)!;
  const boundary = sql().prepare('SELECT seq, at FROM events ORDER BY seq DESC LIMIT 1').get() as {
    seq: number;
    at: string;
  };
  const docket = createDocket({
    baseUrl: ORIGIN,
    fetchImpl: (url: string, init: RequestInit) => h.server.request(url.slice(ORIGIN.length), init),
  });
  expect(
    await docket.recordRelayAttempt({
      relayId: oldRelay,
      attemptKey: randomUUID(),
      dispatchId: 'ctx_real1',
    }),
  ).toBe(1);
  const second = await ask(lead, 'Second answer?');
  await answer(second);
  const fresh = relayOf(second);
  expect(fresh).not.toBe(oldRelay);
  const result = await docket.recordRelayDiscard({
    auditId: randomUUID(),
    throughCursor: String(boundary.seq),
    anchorAt: boundary.at,
  });
  expect(result).toMatchObject({ through_cursor: String(boundary.seq), discarded_count: 0 });
  const rows = sql()
    .prepare('SELECT id, state, attempt_count FROM question_relays WHERE id IN (?, ?) ORDER BY id')
    .all(oldRelay, fresh) as { id: string; state: string; attempt_count: number }[];
  expect(rows).toContainEqual({ id: oldRelay, state: 'pending', attempt_count: 1 });
  expect(rows).toContainEqual({ id: fresh!, state: 'pending', attempt_count: 0 });
});
