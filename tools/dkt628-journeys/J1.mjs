import assert from 'node:assert/strict';
export async function observe({ call, disconnect }, { f, ctx }) {
  const id = ctx.epic;
  await disconnect('producer');
  await f.observe(id, 'Planning after producer disconnect', 'replacement');
  const { item } = await call('replacement', 'get_item', { id, view: 'summary' });
  await call('replacement', 'update_item', {
    id,
    expected_version: item.version,
    producer: 'replacement-producer',
  });
  const { run_id } = await call('replacement', 'claim_lead', {
    id,
    agent_label: 'replacement-producer',
  });
  assert(run_id);
  f.useProducer(ctx, 'replacement', run_id);
  await f.observe(id, 'Planning replacement claimed');
  throw Error('Build and Review require the named recovery route and an eligible release packet.');
}
