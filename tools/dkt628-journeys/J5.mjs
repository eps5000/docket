import assert from 'node:assert/strict';
export async function observe({ api, record }, { f, ctx, scope }) {
  const { id, question_id } = scope;
  const before = await f.observe(id, 'scope question awaiting owner');
  assert.equal(before.workflow_state.substatus, 'owner_scope_decision');
  const needs = await api('GET', '/api/needs-you');
  assert(JSON.stringify(needs).includes(question_id));
  const after = await f.withdraw(ctx, scope);
  const remaining = await api('GET', '/api/needs-you');
  const { set } = await api('GET', '/api/items/' + ctx.epic + '/questions');
  record({
    step: 'withdrawal compared',
    id,
    question_id,
    remaining: set.questions.map((q) => q.id),
    owner_actions: remaining.owner_actions,
    workflow_state: after.workflow_state,
  });
  assert(!JSON.stringify(remaining).includes(question_id));
  assert.equal(set.questions.length, 0);
  assert.equal(after.workflow_state.substatus, 'scope_check');
  assert.equal(after.workflow_state.next_owner, 'verifier');
  const pass = await f.recheck(ctx, id);
  assert.equal(pass.workflow_state.substatus, 'readiness_check');
  const ready = await f.verify(ctx, id, {
    readiness: 'pass',
    text: 'Export acceptance criteria limit the result to visible rows.',
  });
  assert.equal(ready.item.status, 'ready');
}
