/**
 * DKT-134 (MCP_SPEC §5.4 heartbeat and update_run_status; BUILD_SPEC §5.51):
 * declared activity over MCP. The heartbeat's phase and check-in, the
 * coordinator's, the current-activity reading on get_item, validation,
 * idempotent replays and concurrent declarations.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Run } from '@docket/shared';
import {
  expectOk,
  expectValidation,
  startHarness,
  textOf,
  type ContractHarness,
} from './harness.js';

let h: ContractHarness;
let runId: string;
const sql = () => h.server.runtime.db.sqlite;
const events = () =>
  (
    sql()
      .prepare("SELECT seq, data FROM events WHERE type = 'run.activity_declared' ORDER BY seq")
      .all() as { seq: number; data: string }[]
  ).map((e) => JSON.parse(e.data) as Record<string, unknown>);
const runRow = () =>
  sql()
    .prepare(
      'SELECT state, lease_expires_at, last_signal_at, activity_assertion FROM runs WHERE id = ?',
    )
    .get(runId) as {
    state: string;
    lease_expires_at: string;
    last_signal_at: string;
    activity_assertion: string | null;
  };
async function leadRun(): Promise<Run> {
  const out = expectOk(await h.call('get_item', { id: 'RCP-17', view: 'full' }));
  const item = out.structured.item as { runs: Run[] };
  return item.runs.find((r) => r.run_id === runId)!;
}

beforeAll(async () => {
  h = await startHarness();
  runId = expectOk(
    await h.call('claim_lead', {
      id: 'RCP-17',
      agent_label: 'worker',
      orchestrator: {
        name: 'orca',
        session_id: (expectOk(await h.call('whoami', {}, h.b)).structured as { session_id: string })
          .session_id,
      },
    }),
  ).structured.run_id as string;
});
afterAll(async () => h.close());

describe('heartbeat phase and check_in_minutes', () => {
  it('refuses a wait without a check-in, a check-in without a phase, and an unbounded one', async () => {
    for (const args of [
      { phase: 'ci' },
      { phase: 'handoff' },
      { check_in_minutes: 10 },
      { phase: 'ci', check_in_minutes: 61 },
      { phase: 'ci', check_in_minutes: 0 },
      { phase: 'resting', check_in_minutes: 10 },
    ]) {
      expectValidation(await h.call('heartbeat', { run_id: runId, ...args }));
    }
    expect(events()).toEqual([]);
  });

  it('records the declaration, keeps the run live only through its own call, and shows the reading', async () => {
    const plain = expectOk(await h.call('heartbeat', { run_id: runId })).structured;
    const declared = expectOk(
      await h.call('heartbeat', { run_id: runId, phase: 'ci', check_in_minutes: 20 }),
    ).structured;
    // The declaration changes nothing about the lease: the call itself renews it, as before.
    expect(declared.lease_expires_at).toBe(plain.lease_expires_at);
    expect(declared.run_state).toBe('live');
    expect(runRow().state).toBe('open');
    const [e] = events();
    expect(e).toMatchObject({
      run_id: runId,
      phase: 'ci',
      source: 'worker',
      next_actor: 'worker',
      own_session: true,
    });
    expect(e!.by).toContain('worker');

    const run = await leadRun();
    expect(run.current_activity).toMatchObject({
      state: 'live',
      phase: 'ci',
      source: 'session',
      conflict: false,
      declared: { phase: 'ci', source: 'worker', due_at: e!.due_at },
    });
    const text = textOf(await h.call('get_item', { id: 'RCP-17' }));
    expect(text).toMatch(/now: live · ci · session /);
  });

  it('declares nothing when the heartbeat itself is refused', async () => {
    const before = events().length;
    const snapshot = runRow().activity_assertion;
    expectValidation(
      await h.call('heartbeat', {
        run_id: runId,
        phase: 'ci',
        check_in_minutes: 20,
        current_step_id: 'wst_NOT_A_STEP',
      }),
    );
    expectValidation(
      await h.call('heartbeat', {
        run_id: runId,
        phase: 'ci',
        check_in_minutes: 20,
        external: { big: 'x'.repeat(3000) },
      }),
    );
    expect(events()).toHaveLength(before);
    expect(runRow().activity_assertion).toBe(snapshot);
  });

  it('replays an idempotent heartbeat without a second event', async () => {
    const before = events().length;
    const args = {
      run_id: runId,
      phase: 'checks',
      check_in_minutes: 15,
      idempotency_key: 'dkt134-replay',
    };
    expectOk(await h.call('heartbeat', args));
    const again = expectOk(await h.call('heartbeat', args));
    expect(again.structured.replayed).toBe(true);
    expect(events()).toHaveLength(before + 1);
  });
});

describe('update_run_status phase', () => {
  it("records the coordinator's declaration without signalling or renewing the run", async () => {
    const before = runRow();
    expectOk(
      await h.call(
        'update_run_status',
        { id: 'RCP-17', coordinator: 'orca', phase: 'review', check_in_minutes: 30 },
        h.b,
      ),
    );
    const after = runRow();
    expect(after.last_signal_at).toBe(before.last_signal_at);
    expect(after.lease_expires_at).toBe(before.lease_expires_at);
    expect(JSON.parse(after.activity_assertion!)).toMatchObject({
      source: 'coordinator',
      by: 'orca',
      client: 'codex',
      phase: 'review',
      next_actor: 'reviewer',
      own_session: false,
    });
  });

  it('refuses a phase with dispatch_observation, and a wait without a check-in', async () => {
    expectValidation(
      await h.call(
        'update_run_status',
        {
          id: 'RCP-17',
          coordinator: 'orca',
          phase: 'implementing',
          dispatch_observation: { claimed_run: runId, dispatch_id: 'ctx_1', state: 'live' },
        },
        h.b,
      ),
    );
    expectValidation(
      await h.call('update_run_status', { id: 'RCP-17', coordinator: 'orca', phase: 'ci' }, h.b),
    );
  });
});

describe('concurrent declarations', () => {
  it('appends both, in order, and the run holds the later one', async () => {
    const before = events().length;
    await Promise.all([
      h.call('heartbeat', { run_id: runId, phase: 'implementing' }),
      h.call(
        'update_run_status',
        { id: 'RCP-17', coordinator: 'orca', phase: 'handoff', check_in_minutes: 10 },
        h.b,
      ),
      h.call('heartbeat', { run_id: runId, phase: 'ci', check_in_minutes: 10 }),
    ]);
    const added = events().slice(before);
    expect(added.map((e) => e.phase).sort()).toEqual(['ci', 'handoff', 'implementing']);
    const latest = added.at(-1)!;
    expect(JSON.parse(runRow().activity_assertion!)).toMatchObject({
      phase: latest.phase,
      source: latest.source,
      at: latest.at,
    });
  });
});
