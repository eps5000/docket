import assert from 'node:assert/strict';
import { ticketInput, prFacts } from './fixtures.mjs';
export async function observe(
  { api, call, sql, record, disconnect, coordinatorSession },
  { f, ctx },
) {
  const id = ctx.epic;
  let role = 'producer',
    label = 'export-producer';
  const old = new Date(Date.now() - 7500000).toISOString();
  function state(run) {
    const [row] = sql(
      'select id,state,is_lead,lease_expires_at,producer,last_signal_at from runs where id=?',
      run,
    );
    record({ step: 'lead', row });
    return row;
  }
  async function expire(run, worker) {
    assert(state(run).lease_expires_at);
    if (worker) await disconnect(worker);
    sql(
      'update runs set lease_expires_at=? where id=?',
      new Date(Date.now() + 1000).toISOString(),
      run,
    );
    state(run);
    await new Promise((resolve) => setTimeout(resolve, 17500));
    assert.equal(state(run).state, 'interrupted');
  }
  async function replace(phase, next, successor) {
    const run = ctx.run_id;
    if (phase === 'review') await disconnect(role);
    else {
      await call(role, 'park_run', {
        run_id: run,
        reason: 'Waiting for fixture handoff',
        waiting_on: {},
      });
      await disconnect(role);
      assert.equal(state(run).lease_expires_at, null);
    }
    sql(
      'update runs set last_signal_at=?,created_at=?,parked_at=case when parked_at is null then null else ? end where id=?',
      old,
      old,
      old,
      run,
    );
    sql('update items set producer_at=? where id=?', old, id);
    sql('update events set at=? where run_id=? or label=?', old, run, label);
    state(run);
    const { item } = await call(next, 'get_item', { id, view: 'summary' });
    label = next + '-producer';
    await call(next, 'update_item', { id, expected_version: item.version, producer: label });
    if (phase === 'review') await expire(run, null);
    const orchestrator = successor
      ? { name: successor, session_id: await coordinatorSession(successor) }
      : undefined;
    const { run_id } = await call(next, 'claim_lead', { id, agent_label: label, orchestrator });
    role = next;
    f.useProducer(ctx, role, run_id);
    assert.equal((await f.observe(id, phase + ' replacement claimed')).item.status, phase);
  }
  await replace('planning', 'replacement', 'second');
  await f.configureSync();
  await f.approveSet(ctx);
  const ticket = (await call(role, 'create_item', ticketInput(id, 'Export visible rows'))).item.id;
  ctx.tickets = [ticket];
  await f.readiness(ctx);
  const first = await f.claim(ticket, 'builder', label);
  await expire(first.run_id, first.role);
  await f.observe(ticket, 'expired worker');
  const worker = await f.claim(ticket, 'successor', 'Replacement_Producer');
  await replace('progress', 'second', 'third');
  const { item } = await call(worker.role, 'get_item', {
    id: ticket,
    view: 'full',
    run_id: worker.run_id,
  });
  await f.closeEvidence(
    worker,
    item.acceptance.map((text) => ({
      text,
      state: 'pass',
      evidence: 'Fixture acceptance observation ' + ticket,
    })),
  );
  await call(role, 'declare_human_review', {
    id,
    run_id: ctx.run_id,
    items: ['Review the visible-row export.'],
  });
  await f.complete(worker);
  await disconnect(worker.role);
  state(worker.run_id);
  const repo = prFacts(ticket, 625).queued.repo;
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
  const merged = await f.merge(ticket, 625);
  state(worker.run_id);
  assert.equal(merged.item.status, 'done');
  await call(role, 'set_checks', {
    id,
    run_id: ctx.run_id,
    checks: [
      {
        text: 'Export the visible rows in order.',
        state: 'pass',
        evidence: 'Observed on seeded disposable after Build, ticket merged',
      },
    ],
  });
  await call(role, 'submit_packet', {
    id,
    run_id: ctx.run_id,
    estimate: '5 min',
    built_from_commit: 'a'.repeat(40),
    how: [
      'Verify target: docket-dev https://seeded-export.invalid version fixture-625 (synthetic packet metadata only)',
    ],
    checked: [],
    gaps: [],
  });
  await f.observe(id, 'Review');
  await replace('review', 'third');
  await call(role, 'finish_run', {
    run_id: ctx.run_id,
    result: 'finished',
    summary: 'Replacement retained review packet.',
    exit: { outcome: 'complete' },
  });
  await f.observe(id, 'finished');
}
