import { setTimeout as delay } from 'node:timers/promises';
import { prFacts } from './fixtures.mjs';
import assert from 'node:assert/strict';
export async function observe({ api, call, record, sql }, { f, ctx }) {
  const [id, other, remaining] = ctx.tickets;
  await f.noPr(ctx);
  const digest = await call('producer', 'get_digest', { project: 'JNY', run_id: ctx.run_id });
  assert.equal(digest.producer_notes.total, 1);
  assert.equal(digest.producer_notes.rows[0].item_id, id);
  assert.match(digest.producer_notes.rows[0].text, /No pull request/);
  const replacement = await f.reopen(ctx);
  async function check(worker) {
    const { item } = await call(worker.role, 'get_item', {
      id: worker.id,
      run_id: worker.run_id,
      view: 'full',
    });
    await f.closeEvidence(
      worker,
      item.acceptance.map((text) => ({
        text,
        state: 'pass',
        evidence: 'Seeded acceptance fixture for ' + worker.id + ' at ' + new Date().toISOString(),
      })),
    );
  }
  await check(replacement);
  await f.complete(replacement);
  const repo = prFacts(id, 609).queued.repo;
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
  const merged = await f.merge(id, 609);
  assert.equal(merged.item.status, 'done');
  const dep = await f.observe(other, 'after upstream merge');
  record({ step: 'dependency after merge', blockers: dep.blockers });
  assert.deepEqual(
    dep.blockers.map((b) => [b.id, b.cleared, b.waiting_for]),
    [[id, true, null]],
  );
  const partial = await f.claim(other, 'partial');
  await check(partial);
  await f.partial(partial);
  await f.merge(other, 559);
  const start = Date.now();
  record({ step: 'merge observed', start });
  await call('producer', 'add_note', {
    id: other,
    run_id: ctx.run_id,
    text: 'Acknowledged remaining comparison.',
  });
  await f.observe(other, 'after acknowledgement');
  await f.settle(other, remaining);
  record({
    step: 'rescan population',
    items: sql('SELECT id,status,status_pin FROM items ORDER BY id'),
  });
  const samples = [];
  for (const offset of [300000, 315000, 330000, 345000]) {
    await delay(Math.max(0, start + offset - Date.now()));
    const {
      context: { item, workflow_state },
    } = await call('producer', 'get_context', { id: other, budget: 'large' });
    const sample = {
      step: 'rescan sample',
      id: item.id,
      status: item.status,
      workflow_state,
      elapsedMs: Date.now() - start,
    };
    record(sample);
    samples.push(sample);
  }
  record({
    step: 'close history',
    events: sql(
      "SELECT at,type,data FROM events WHERE item_id=? AND type='item.status_changed' ORDER BY seq",
      other,
    ),
  });
  for (const sample of samples) {
    assert.equal(sample.id, other);
    assert.equal(sample.workflow_state.status, 'done');
    assert(['progress', 'done'].includes(sample.status));
  }
  record({
    step: 'measurement complete',
    firstMatchMs: samples.find((s) => s.status === s.workflow_state.status)?.elapsedMs ?? null,
    windowMs: samples.at(-1).elapsedMs,
  });
}
