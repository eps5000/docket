import assert from 'node:assert/strict';
export async function observe({ api, record, sql }, { f, ctx, scope }) {
  const { id, question_id } = scope;
  const before = await f.observe(id, 'scope question awaiting owner');
  assert.equal(before.workflow_state.substatus, 'owner_scope_decision');
  const needs = await api('GET', '/api/needs-you?scope=all');
  assert(JSON.stringify(needs).includes(question_id));
  const after = await f.withdraw(ctx, scope);
  const remaining = await api('GET', '/api/needs-you?scope=all');
  const history = sql('SELECT result,owner_choice FROM scope_results WHERE item_id=?', id);
  const notes = sql(
    "SELECT json_extract(data,'$.text') AS text FROM events WHERE item_id=? AND type='producer_note.added'",
    id,
  );
  record({ step: 'withdrawal history', history, notes });
  assert.equal(remaining.owner_actions.filter((a) => a.kind === 'review').length, 0);
  assert(!JSON.stringify(remaining).includes('Decide whether to add, defer or drop ' + id));
  assert.deepEqual(history, [{ result: 'fail', owner_choice: null }]);
  assert.equal(notes.length, 1);
  assert.match(notes[0].text, /Recheck against/);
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
