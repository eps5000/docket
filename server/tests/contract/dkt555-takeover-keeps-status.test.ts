import { evaluate } from '../../src/domain/workflow/engine.js';
import { releaseLostWorkerLead } from '../../src/domain/runs.js';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { OWNER_ACTOR, SYSTEM_ACTOR } from '../../src/domain/write.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
const id = 'RCP-1';
const producer = 'build-producer';
const sql = () => h.server.runtime.db.sqlite;
const version = () =>
  (sql().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }).version;
const claim = { id, agent_label: producer };

beforeEach(async () => {
  h = await startHarness();
  expectOk(await h.call('update_item', { id, expected_version: version(), producer }));
  sql().exec(
    "DELETE FROM workflow_grandfathered WHERE epic_id='RCP-1'; UPDATE items SET status='progress',status_pin=NULL WHERE id='RCP-1'",
  );
  const now = h.server.runtime.clock().toISOString();
  sql()
    .prepare(
      "INSERT INTO planning_approvals (id,epic_id,kind,documents_json,approved_at,created_at,updated_at) VALUES ('pa555',?,'set','[]',?,?,?)",
    )
    .run(id, now, now, now);
});
afterEach(async () => h.close());
const approvals = () => sql().prepare('SELECT * FROM planning_approvals WHERE epic_id=?').all(id);
function unchanged() {
  expect(sql().prepare('SELECT status,status_pin,producer FROM items WHERE id=?').get(id)).toEqual({
    status: 'progress',
    status_pin: null,
    producer,
  });
}
it('keeps a started epic building when planning checks are stale', async () => {
  expectOk(await h.call('claim_lead', claim));
  const rt = h.server.runtime;
  expect(evaluate(rt.db, id, rt.clock().toISOString())).toMatchObject({
    status: 'progress',
    substatus: 'building',
    flags: { pinned: false },
    next_owner: 'implementer',
  });
});
it('changes the session of a stale producer without resetting planning', async () => {
  const before = approvals();
  expect(before).toEqual([expect.objectContaining({ invalidated_at: null })]);
  const branch = 'old/build';
  const run_id = expectOk(
    await h.call('claim_lead', { ...claim, branch, workspace: { path: '/work/build', branch } }),
  ).structured.run_id;
  expectOk(await h.call('park_run', { run_id, reason: 'Waiting for workers' }));
  h.server.clock.advance(121 * 60_000);
  sql().prepare("UPDATE projects SET repo_path='C:/repo',main_branch='main' WHERE key='RCP'").run();
  const scan_id = 'scan555';
  const rt = h.server.runtime;
  rt.services.sync.ingest(rt.write, 'worktrees', {
    records: [
      {
        key: `tree:RCP:${scan_id}:/work/build`,
        kind: 'tree',
        project: 'RCP',
        scan_id,
        path: '/work/build',
        branch,
        head: 'a'.repeat(40),
        is_main: false,
        locked: false,
        read: 'ok',
        uncommitted_files: 0,
        unpushed_commits: 0,
        merged: false,
        last_git_at: null,
      },
      {
        key: `scan:RCP:${scan_id}`,
        kind: 'scan',
        project: 'RCP',
        scan_id,
        repo_path: 'C:/repo',
        main_branch: 'main',
        status: 'ok',
        complete: true,
        tree_count: 1,
        checked_at: rt.clock().toISOString(),
        main_path: null,
      },
    ] as unknown as { key: string }[],
    run: { ok: true, interval_ms: 180_000 },
  });
  const session = () => sql().prepare('SELECT producer_session FROM items WHERE id=?').get(id);
  const old = session();
  const refusal = expectToolError(
    await h.call('update_item', { id, expected_version: version(), producer }, h.b),
    'forbidden',
  );
  expect(refusal.message).toContain('recover_run_session');
  expect(session()).toEqual(old);
  expectToolError(await h.call('claim_lead', claim, h.b), 'forbidden');
  // DKT-623 requires proof of producer identity in all six takeover cases.
  // DKT-555 expected a new connection to take over by reusing the producer name alone.
  // The owner reappoints the same producer, allowing a new connection to bind.
  rt.write.run({ actor: OWNER_ACTOR, operation: 'items.ownerPatch', args: {} }, (w) =>
    rt.services.items.ownerPatch(w, { id, expected_version: version(), producer }),
  );
  expectOk(await h.call('claim_lead', claim, h.b));
  expect(session()).toEqual({ producer_session: expect.any(String) });
  expect(session()).not.toEqual(old);
  unchanged();
  expect(approvals()).toEqual(before);
});
it.each(['expiry', 'claim'])(
  'keeps one replacement when %s commits first at hold expiry',
  async (first) => {
    const rt = h.server.runtime;
    const args = { ...claim, producer };
    const run_id = expectOk(await h.call('claim_lead', args)).structured.run_id as string;
    expectOk(await h.call('release_lead', { id, run_id, reason: 'Replace producer session' }));
    const hold = () =>
      sql().prepare('SELECT producer_hold_until FROM runs WHERE id=?').get(run_id) as {
        producer_hold_until: string | null;
      };
    const until = hold().producer_hold_until;
    expect(until).toEqual(expect.any(String));
    h.server.clock.advance(Date.parse(until!) - rt.clock().getTime());
    const expire = () =>
      rt.write.run({ actor: SYSTEM_ACTOR, operation: 'expire producer hold', args: {} }, (w) =>
        rt.services.runs.expireProducerHolds(w, run_id),
      );
    if (first === 'expiry') {
      expire();
      unchanged();
    }
    expectToolError(await h.call('claim_lead', args, h.b), 'forbidden');
    const winner = expectOk(await h.call('claim_lead', args, h.a)).structured.run_id;
    if (first === 'claim') expire();
    expect(hold().producer_hold_until).toBeNull();
    expectToolError(await h.call('claim_lead', args, h.b), 'conflict');
    expect(
      sql().prepare("SELECT id FROM runs WHERE item_id=? AND is_lead=1 AND state='open'").all(id),
    ).toEqual([{ id: winner }]);
    unchanged();
  },
);
it.each(['lease', 'lost worker', 'release'])('preserves Build after %s', async (route) => {
  const rt = h.server.runtime;
  const run_id = expectOk(await h.call('claim_lead', claim)).structured.run_id as string;
  if (route === 'release')
    expectOk(await h.call('release_lead', { id, run_id, reason: 'Changing sessions' }));
  else {
    h.server.clock.advance(121 * 60_000);
    rt.write.run({ actor: SYSTEM_ACTOR, operation: route, args: {} }, (w) => {
      if (route === 'lease')
        expect(rt.services.runs.expireLeases(w, run_id).interrupted).toEqual([run_id]);
      else
        expect(
          releaseLostWorkerLead(
            w,
            { id, project_key: 'RCP', status: 'progress' },
            run_id,
            'worker lost',
            rt.config,
          ),
        ).toBe(true);
    });
  }
  unchanged();
  expectToolError(await h.call('claim_lead', claim, h.b), 'forbidden');
  expectOk(await h.call('claim_lead', claim, h.a));
  unchanged();
});

it('still allows the owner to restart a started epic at Planning', async () => {
  expectOk(await h.call('claim_lead', claim));
  const rt = h.server.runtime;
  unchanged();
  rt.write.run({ actor: OWNER_ACTOR, operation: 'items.ownerPatch', args: {} }, (w) =>
    rt.services.items.ownerPatch(w, { id, expected_version: version(), status: 'planning' }),
  );
  expect(sql().prepare('SELECT status FROM items WHERE id=?').get(id)).toEqual({
    status: 'planning',
  });
  expect(evaluate(rt.db, id, rt.clock().toISOString()).status).toBe('planning');
});
