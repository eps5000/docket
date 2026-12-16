/**
 * DKT-650: answers that wait for the 2 minutes reach whoever leads the item
 * when they go, each exactly once (FR-018, SC-004). The agent ends, is replaced
 * or is taken over before the answer, during the 2 minutes and after the
 * message, and Docket restarts on the same data. Every claim, takeover and read
 * goes through MCP or the owner's route. All content is synthetic.
 */
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { answersOnce } from '../../src/jobs/sweeper.js';
import { askForm, readVersion } from '../helpers.js';
import { ORIGIN, createTestServer } from '../integration/harness.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';
import * as silent from './silent-worker.js';

const { EPIC, MIN, PRODUCER, TICKET } = silent;
const KEY = 'test-host-capability-at-least-thirty-two-chars';
type Seen = { id: string; answer: string | null };

let h: ContractHarness;
let next: Client;
beforeEach(async () => {
  h = await startHarness({
    env: { DOCKET_SEVERAL_QUESTIONS: 'on', DOCKET_HOST_RECEIPT_KEY: KEY },
  });
  next = await h.connect({ name: 'claude-code', version: '1.0.0' });
  h.server.runtime.db.sqlite.prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(TICKET);
  await silent.producerAndWorker(h);
});
afterEach(() => h.close());

const sql = () => h.server.runtime.db.sqlite;

async function ask(run_id: string, text: string) {
  h.server.clock.advance(MIN);
  const asked = await h.call(
    'ask_owner',
    { id: TICKET, run_id, reach: 'ticket', ...askForm(text) },
    h.b,
  );
  return String(expectOk(asked).structured.question_id);
}

async function answer(question_id: string, text: string) {
  const response = await h.server.request(`/api/items/${TICKET}/answer`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      question_id,
      ...readVersion(h.server.runtime.db.sqlite, question_id),
      text,
    }),
  });
  expect(response.status, await response.clone().text()).toBe(200);
}

/** The answers one agent gets from `get_item`. */
async function reads(run_id: string, client: Client): Promise<string[]> {
  const result = expectOk(await h.call('get_item', { id: TICKET, run_id }, client));
  const item = result.structured.item as { open_question: Seen | null; questions?: Seen[] };
  const shown = [...(item.questions ?? []), ...(item.open_question ? [item.open_question] : [])];
  return [...new Set(shown.filter((q) => q.answer !== null).map((q) => q.answer!))].sort();
}

const sentTimes = () =>
  (
    sql()
      .prepare(
        "SELECT count(*) AS n FROM events WHERE item_id = ? AND type = 'question.answers_sent'",
      )
      .get(TICKET) as { n: number }
  ).n;

interface Handover {
  /** Before anything is answered: the old agent goes silent, if the handover needs it. */
  prepare(old: string): Promise<void>;
  /** The handover itself; returns who reads now. */
  run(old: string): Promise<{ run: string; client: Client }>;
}

const HANDOVERS: [string, Handover][] = [
  [
    'ended',
    {
      prepare: async () => {},
      run: async (old) => {
        expectOk(
          await h.call('release_lead', { id: TICKET, run_id: old, reason: 'Handing over.' }, h.b),
        );
        return { run: await silent.claimBranch(h, TICKET, 'new-worker', next), client: next };
      },
    },
  ],
  [
    'taken over by its producer',
    {
      prepare: (old) => silent.goSilent(h, TICKET, old),
      run: async () => {
        const producer = await silent.claimBranch(h, EPIC, PRODUCER, h.a);
        expectOk(
          await h.call('release_lead', {
            id: TICKET,
            run_id: producer,
            reason: 'Its worker is gone.',
            take_over: true,
          }),
        );
        return { run: producer, client: h.a };
      },
    },
  ],
  [
    'replaced after the host released its lost session',
    {
      prepare: (old) => silent.goSilent(h, TICKET, old),
      run: async () => {
        const released = await h.server.app.request(`${ORIGIN}/agent/standalone-lead-release`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-docket-host-capability': KEY },
          body: JSON.stringify({ id: TICKET, reason: 'Lost MCP session.' }),
        });
        expect(released.status, await released.clone().text()).toBe(200);
        return { run: await silent.claimBranch(h, TICKET, 'new-worker', next), client: next };
      },
    },
  ],
];

const MOMENTS = ['before the answer', 'during the 2 minutes', 'after the message'] as const;
const CASES = HANDOVERS.flatMap(([name, handover]) =>
  MOMENTS.map((moment) => [name, moment, handover] as const),
);

describe('DKT-650 answers that go together, across a handover', () => {
  it.each(CASES)('%s %s: the reader gets every answer once', async (_name, moment, handover) => {
    const old = await silent.claimBranch(h, TICKET, 'old-worker', h.b);
    const first = await ask(old, 'Which unit should a recipe show?');
    const second = await ask(old, 'Which order should a list use?');
    await handover.prepare(old);

    let reader: { run: string; client: Client } | undefined;
    if (moment === 'before the answer') reader = await handover.run(old);
    await answer(first, 'Grams.');
    h.server.clock.advance(30_000);
    await answer(second, 'Newest first.');
    if (moment === 'during the 2 minutes') reader = await handover.run(old);
    // The old agent reads during the 2 minutes: nothing is ready.
    expect(await reads(old, h.b)).toEqual([]);
    h.server.clock.advance(2 * MIN);
    expect(answersOnce(h.server.runtime)).toBe(1);
    if (moment === 'after the message') reader = await handover.run(old);

    expect(sentTimes()).toBe(1);
    expect(await reads(reader!.run, reader!.client)).toEqual(['Grams.', 'Newest first.']);
    expect(await reads(reader!.run, reader!.client)).toEqual([]);
    expect(await reads(old, h.b)).toEqual([]);
    expect(
      sql()
        .prepare(
          'SELECT count(*) AS n FROM questions WHERE id IN (?, ?) AND read_by_agent_at IS NULL',
        )
        .get(first, second),
    ).toEqual({ n: 0 });
    expect(answersOnce(h.server.runtime)).toBe(0);
  });

  it('a restart during the 2 minutes: the answers go once, to the lead', async () => {
    const lead = await silent.claimBranch(h, TICKET, 'worker', h.b);
    const first = await ask(lead, 'Which unit should a recipe show?');
    await ask(lead, 'Which order should a list use?');
    await answer(first, 'Grams.');
    // Docket restarts on the same data before the 2 minutes are over.
    const again = createTestServer({
      clock: h.server.clock,
      dataDir: h.server.dataDir,
      env: { DOCKET_SEVERAL_QUESTIONS: 'on' },
    });
    try {
      h.server.clock.advance(2 * MIN);
      // A needed question is left: the restarted sweep tells nobody, the lead reads what is ready.
      expect(answersOnce(again.runtime)).toBe(0);
      expect(await reads(lead, h.b)).toEqual(['Grams.']);
      expect(await reads(lead, h.b)).toEqual([]);
    } finally {
      await again.cleanup();
    }
  });
});
