import assert from 'node:assert/strict';
import { prFacts } from './fixtures.mjs';
export async function observe({ api, call, record }, { f, ctx }) {
  const [attended, alone] = ctx.tickets;
  const alerts = (events, number) =>
    events.filter(
      (e) =>
        ['note.added', 'producer_note.added'].includes(e.type) &&
        e.summary.includes('PR #' + number + ' '),
    );
  const repo = prFacts(attended, 612).queued.repo;
  await api('POST', '/api/sync/github', {
    records: [
      {
        key: 'repo:' + repo,
        kind: 'repo',
        repo,
        ok: true,
        error: null,
        at: new Date().toISOString(),
      },
    ],
    run: { ok: true, interval_ms: 60000 },
  });
  const { next_cursor: cursor } = await call('builder', 'get_changes', {
    item_id: attended,
    run_id: ctx.builder.run_id,
  });
  const pages = await f.failedTwice(attended, 612);
  const worker = await call('builder', 'get_changes', {
    cursor,
    item_id: attended,
    run_id: ctx.builder.run_id,
    types: ['note.added'],
    limit: 200,
  });
  const counts = pages.map((p) => alerts(p, 612).length);
  const [notice] = alerts(worker.events, 612);
  record({ step: 'failed head replay', counts, notice });
  assert.deepEqual(counts, [0, 1, 1]);
  assert.equal(alerts(pages[1], 612)[0].to, 'worker');
  assert.equal(alerts(worker.events, 612).length, 1);
  assert.match(notice.summary, /checks failed/);
  assert.equal(notice.cursor, alerts(pages[1], 612)[0].cursor);
  assert.equal(notice.cursor, alerts(pages[2], 612)[0].cursor);
  const unclaimed = await call('producer', 'get_item', { id: alone, view: 'full' });
  assert(!unclaimed.item.lead);
  const [enter, exit] = await f.unattendedExit(alone, 613);
  const digest = await call('producer', 'get_digest', { project: 'JNY', run_id: ctx.run_id });
  const producer = alerts(exit, 613);
  record({ step: 'unmerged exit', producer, digest: digest.producer_notes });
  assert.equal(alerts(enter, 613).length, 0);
  assert.equal(producer.length, 1);
  assert.equal(producer[0].to, 'producer');
  assert.equal(producer[0].type, 'producer_note.added');
  assert.match(producer[0].summary, /left the merge queue without merging/);
  assert.equal(digest.producer_notes.total, 1);
  assert.equal(digest.producer_notes.rows[0].item_id, alone);
  assert.match(digest.producer_notes.rows[0].text, /PR #613 left the merge queue/);
  const pre = { ...prFacts(alone, 1378).queued, queue_events: [], ci: 'passed' };
  await f.sync(alone, pre);
  const cancelled = await f.sync(alone, {
    ...pre,
    head_sha: 'c'.repeat(40),
    remote_updated_at: new Date().toISOString(),
  });
  assert.equal(alerts(cancelled, 1378).length, 0);
  record({ step: 'pre-entry cancellation shape', alerts: 0, queue_events: [] });
  for (const id of ctx.tickets) await f.observe(id, 'after PR feedback');
}
