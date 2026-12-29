import assert from 'node:assert/strict';
export async function observe({ call, record }, { f, ctx }) {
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
  const merged = await f.merge(id, 609);
  assert.equal(merged.item.status, 'done');
  const dep = await f.observe(other, 'after upstream merge');
  assert.equal(dep.blockers.length, 0);
  const partial = await f.claim(other, 'partial');
  await check(partial);
  await f.partial(partial);
  const held = await f.merge(other, 559);
  assert.notEqual(held.item.status, 'done');
  await call('producer', 'add_note', {
    id: other,
    run_id: ctx.run_id,
    text: 'Acknowledged remaining comparison.',
  });
  assert.notEqual((await f.observe(other, 'after acknowledgement')).item.status, 'done');
  const settled = await f.settle(other, remaining);
  record({ step: 'settled', status: settled.item.status });
  assert.equal(settled.item.status, 'done');
}
