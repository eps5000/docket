import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { In } from '../../src/domain/contracts.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { startSweeper } from '../../src/jobs/sweeper.js';
import { askForm } from '../helpers.js';
import { minutes, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
const timers: ReturnType<typeof startSweeper>[] = [];
const start = () => timers.push(startSweeper(d.server.runtime));
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
beforeEach(() => {
  d = startDomain();
  vi.useFakeTimers({ now: d.clock.now() });
  // Every timer callback observes its own instant, even during a long advance.
  Object.defineProperty(d.clock, 'current', { get: () => new Date() });
  start();
});
afterEach(async () => {
  for (const timer of timers.splice(0)) await timer.stop();
  vi.useRealTimers();
  await d.cleanup();
});

async function batch() {
  const id = 'RCP-17';
  const actor = d.agent('codex');
  const { run_id } = d.write(actor, (w, s) => s.runs.claim(w, { id } as In<'claim_lead'>));
  const lead = { ...actor, run_id };
  d.sql
    .prepare('UPDATE runs SET orchestrator = ? WHERE id = ?')
    .run(
      JSON.stringify({ name: 'producer', dispatch_id: 'ctx_test', session_id: 'sess_home' }),
      run_id,
    );
  const ids = ['Which unit for the card?', 'Which unit for the list?'].map(
    (text) =>
      (
        d.write(lead, (w, s) =>
          s.messages.askOwner(w, { id, run_id, ...askForm(text), reach: 'ticket' }),
        ) as { question_id: string }
      ).question_id,
  );
  for (const question_id of ids) {
    await advance(500);
    d.write(OWNER_ACTOR, (w, s) =>
      s.questions.answer(w, { question_id, expected_version: 1, option: 'Per 100 g' }),
    );
  }
  return () => {
    const { item } = d.services.context.getContext(d.read(lead), { id, budget: 'small' });
    return (item.questions ?? [])
      .filter((q) => ids.includes(q.id))
      .map((q) => q.answer)
      .filter(Boolean);
  };
}
const notices = () =>
  d.rows(
    "SELECT type FROM events WHERE item_id='RCP-17' AND type IN ('question.answers_sent','question.relayed') ORDER BY type",
  );
const once = [{ type: 'question.answers_sent' }, { type: 'question.relayed' }];
async function verifyOnce(read: Awaited<ReturnType<typeof batch>>) {
  await advance(15_000);
  expect(notices()).toEqual(once);
  expect(d.rows("SELECT id FROM question_relays WHERE coordinator='producer'")).toHaveLength(1);
  expect(read()).toEqual([
    expect.stringContaining('Per 100 g'),
    expect.stringContaining('Per 100 g'),
  ]);
  expect(read()).toEqual([]);
}

it('sends at 121s, two minutes after the last answer, without waiting for the 135s sweep', async () => {
  const read = await batch();
  await advance(minutes(2) - 1);
  expect(notices()).toEqual([]);
  await advance(1);
  expect.soft(notices()).toEqual(once);
  await verifyOnce(read);
});

it('rebuilds a near deadline on restart and competing sweepers send once', async () => {
  const read = await batch();
  await advance(minutes(2) - 500);
  await timers.pop()!.stop();
  start();
  start();
  await advance(499);
  expect(notices()).toEqual([]);
  await advance(1);
  expect(notices()).toEqual(once);
  await verifyOnce(read);
});

it('Send these now wins before the timer and sends only once', async () => {
  const read = await batch();
  await advance(minutes(1));
  d.write(OWNER_ACTOR, (w, s) => s.questions.sendNow(w, { item_id: 'RCP-1' }));
  expect(notices()).toEqual(once);
  await advance(minutes(1));
  await verifyOnce(read);
});
