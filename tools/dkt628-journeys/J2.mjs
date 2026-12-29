import assert from 'node:assert/strict';
export async function observe({ call, approvals }, { f, ctx }) {
  const id = ctx.epic;
  const before = approvals(id);
  assert.deepEqual(before.map((r) => r.kind).sort(), ['outcomes', 'set']);
  assert(before.every((r) => r.approved_at && !r.invalidated_at));
  async function reset() {
    const mutation = await f.reset(ctx);
    assert(approvals(id).every((r) => r.invalidated_at));
    const after = await f.observe(id, 'invalidation');
    assert.equal(after.item.status, 'planning');
    assert.equal(after.workflow_state.flags.pinned, false);
    return mutation;
  }
  const mutation = await reset();
  const restored = await f.undo(id, mutation);
  assert.equal(restored.item.status, 'progress');
  assert.deepEqual(approvals(id), before);
  await reset();
  await call(ctx.builder.role, 'release_lead', {
    id: ctx.builder.id,
    run_id: ctx.builder.run_id,
    reason: 'Return to planning.',
  });
  const { run_id } = await call('successor', 'claim_lead', { id, agent_label: 'next-producer' });
  f.useProducer(ctx, 'successor', run_id);
  await call('successor', 'get_item', { id, run_id });
  await f.approveSet(ctx);
  const approved = approvals(id).filter((r) => r.approved_at && !r.invalidated_at);
  assert.deepEqual(approved.map((r) => r.kind).sort(), ['outcomes', 'set']);
  assert(approved.every((r) => !before.some((b) => b.id === r.id)));
  assert.equal((await f.observe(id, 'awaiting new verification')).item.status, 'planning');
  await f.readiness(ctx);
}
