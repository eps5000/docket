import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';
import { ORIGIN } from '../integration/harness.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';

const KEY = 'test-host-capability-at-least-thirty-two-chars';
const MIN = 60_000;
const PATH = 'C:/w/old-producer';
const BRANCH = 'old/producer';
const SHA = 'a'.repeat(40);
let h: ContractHarness;

beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_HOST_RECEIPT_KEY: KEY } });
});
afterEach(async () => h.close());
const sql = () => h.server.runtime.db.sqlite;
const version = () =>
  (sql().prepare("SELECT version FROM items WHERE id = 'RCP-1'").get() as { version: number })
    .version;
const producer = () =>
  (sql().prepare("SELECT producer FROM items WHERE id = 'RCP-1'").get() as { producer: string })
    .producer;
const runId = (result: Awaited<ReturnType<ContractHarness['call']>>) =>
  (expectOk(result).structured as { run_id: string }).run_id;
const rejectionCount = () =>
  (
    sql()
      .prepare(
        "SELECT count(*) AS n FROM events WHERE item_id = 'RCP-1' AND type = 'claim.rejected'",
      )
      .get() as { n: number }
  ).n;
const replace = (key?: string, headers: Record<string, string> = {}) =>
  h.server.app.request(`${ORIGIN}/agent/producer-replace`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(key ? { 'x-docket-host-capability': key } : {}),
      ...headers,
    },
    body: JSON.stringify({ epic: 'RCP-1', producer: 'new-producer' }),
  });

async function oldProducer(park = true) {
  sql().prepare("DELETE FROM links WHERE to_id = 'RCP-16' AND type = 'blocks'").run();
  sql().prepare("UPDATE items SET status = 'ready' WHERE id = 'RCP-16'").run();
  expectOk(
    await h.call(
      'update_item',
      {
        id: 'RCP-1',
        expected_version: version(),
        producer: 'old-producer',
      },
      h.b,
    ),
  );
  const old = runId(
    await h.call(
      'claim_lead',
      {
        id: 'RCP-1',
        agent_label: 'old-producer',
        branch: BRANCH,
        workspace: { path: PATH, branch: BRANCH, base_ref: 'origin/main' },
      },
      h.b,
    ),
  );
  expect(sql().prepare('SELECT orchestrator FROM runs WHERE id = ?').get(old)).toEqual({
    orchestrator: null,
  });
  expectOk(
    await h.call(
      'report_commit',
      {
        id: 'RCP-1',
        sha: SHA,
        branch: BRANCH,
        pushed: true,
        run_id: old,
      },
      h.b,
    ),
  );
  if (park)
    expectOk(await h.call('park_run', { run_id: old, reason: 'Old producer stopped.' }, h.b));
  return old;
}

function cleanHostFacts() {
  const rt = h.server.runtime;
  sql()
    .prepare("UPDATE projects SET repo_path = 'C:/repo', main_branch = 'main' WHERE key = 'RCP'")
    .run();
  rt.services.sync.ingest(rt.write, 'worktrees', {
    records: [
      {
        key: `tree:RCP:scan315:${PATH}`,
        kind: 'tree',
        project: 'RCP',
        scan_id: 'scan315',
        path: PATH,
        branch: BRANCH,
        head: SHA,
        is_main: false,
        locked: false,
        read: 'ok',
        uncommitted_files: 0,
        unpushed_commits: 0,
        merged: false,
        last_git_at: null,
      },
      {
        key: 'scan:RCP:scan315',
        kind: 'scan',
        project: 'RCP',
        scan_id: 'scan315',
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
}

describe('host coordinator replaces an epic producer (DKT-315)', () => {
  it('recovers a fully held epic without another lead or an owner step (DKT-333)', async () => {
    sql()
      .prepare("UPDATE items SET epic_id = 'RCP-2' WHERE epic_id = 'RCP-1' AND id <> 'RCP-16'")
      .run();
    expect(sql().prepare("SELECT id FROM items WHERE epic_id = 'RCP-1'").all()).toEqual([
      { id: 'RCP-16' },
    ]);
    const oldEpicLead = await oldProducer();
    const worker = runId(
      await h.call(
        'claim_lead',
        {
          id: 'RCP-16',
          agent_label: 'old-worker',
          branch: BRANCH,
          workspace: { path: PATH, branch: BRANCH, base_ref: 'origin/main' },
        },
        h.b,
      ),
    );
    expectOk(
      await h.call(
        'report_commit',
        {
          id: 'RCP-16',
          sha: SHA,
          branch: BRANCH,
          pushed: true,
          run_id: worker,
        },
        h.b,
      ),
    );
    expectOk(await h.call('park_run', { run_id: worker, reason: 'Worker stopped.' }, h.b));
    h.server.clock.advance(121 * MIN);
    expectToolError(
      await h.call(
        'update_item',
        {
          id: 'RCP-1',
          expected_version: version(),
          producer: 'new-producer',
        },
        h.a,
      ),
      'forbidden',
    );
    const response = await replace(KEY);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      epic: 'RCP-1',
      old_producer: 'old-producer',
      producer: 'new-producer',
    });
    expect(producer()).toBe('new-producer');
    expect(
      sql()
        .prepare("SELECT type FROM events WHERE item_id = 'RCP-1' ORDER BY seq DESC LIMIT 1")
        .get(),
    ).toEqual({ type: 'note.added' });
    cleanHostFacts();
    // DKT-333: every item in this epic is held. The replacement has no lead
    // elsewhere and must first recover the parked epic through its own claim.
    const replacement = runId(
      await h.call('claim_lead', { id: 'RCP-1', agent_label: 'new-producer' }),
    );
    expect(
      sql().prepare('SELECT state, end_reason FROM runs WHERE id = ?').get(oldEpicLead),
    ).toEqual({ state: 'interrupted', end_reason: 'released' });
    expect(
      sql().prepare('SELECT item_id, is_lead FROM runs WHERE id = ?').get(replacement),
    ).toEqual({ item_id: 'RCP-1', is_lead: 1 });
    expect(
      sql().prepare("SELECT item_id FROM runs WHERE label = 'new-producer' AND is_lead = 1").all(),
    ).toEqual([{ item_id: 'RCP-1' }]);
    expectOk(
      await h.call('release_lead', {
        id: 'RCP-16',
        run_id: replacement,
        reason: 'Old worker stopped.',
        take_over: true,
      }),
    );
    expect(
      runId(await h.call('claim_lead', { id: 'RCP-16', agent_label: 'new-worker' }, h.b)),
    ).toMatch(/^run_/);
  });

  it('keeps an unrelated claimant out of a parked epic after replacement', async () => {
    const old = await oldProducer();
    h.server.clock.advance(121 * MIN);
    expect((await replace(KEY)).status).toBe(200);
    cleanHostFacts();
    expectToolError(
      await h.call('claim_lead', { id: 'RCP-1', agent_label: 'stranger' }),
      'conflict',
    );
    expect(sql().prepare('SELECT state FROM runs WHERE id = ?').get(old)).toEqual({
      state: 'parked',
    });
    expect(rejectionCount()).toBe(1);
  });

  it("keeps another epic's recorded producer out of the parked epic", async () => {
    const old = await oldProducer();
    h.server.clock.advance(121 * MIN);
    expect((await replace(KEY)).status).toBe(200);
    cleanHostFacts();
    expectOk(
      await h.call('update_item', {
        id: 'RCP-2',
        expected_version: (
          sql().prepare("SELECT version FROM items WHERE id = 'RCP-2'").get() as {
            version: number;
          }
        ).version,
        producer: 'other-producer',
      }),
    );
    expectToolError(
      await h.call('claim_lead', { id: 'RCP-1', agent_label: 'other-producer' }),
      'conflict',
    );
    expect(sql().prepare('SELECT state FROM runs WHERE id = ?').get(old)).toEqual({
      state: 'parked',
    });
    expect(rejectionCount()).toBe(1);
  });

  it('matches the recorded producer session when its claim uses another label', async () => {
    expectOk(
      await h.call('update_item', {
        id: 'RCP-1',
        expected_version: version(),
        producer: 'new-producer',
      }),
    );
    const old = runId(
      await h.call(
        'claim_lead',
        {
          id: 'RCP-1',
          agent_label: 'old-producer',
          branch: BRANCH,
          workspace: { path: PATH, branch: BRANCH, base_ref: 'origin/main' },
        },
        h.b,
      ),
    );
    expectOk(
      await h.call(
        'report_commit',
        { id: 'RCP-1', sha: SHA, branch: BRANCH, pushed: true, run_id: old },
        h.b,
      ),
    );
    expectOk(await h.call('park_run', { run_id: old, reason: 'Old producer stopped.' }, h.b));
    h.server.clock.advance(121 * MIN);
    cleanHostFacts();
    const replacement = runId(
      await h.call('claim_lead', { id: 'RCP-1', agent_label: 'producer-session-alias' }),
    );
    expect(sql().prepare('SELECT state FROM runs WHERE id = ?').get(old)).toEqual({
      state: 'interrupted',
    });
    expect(sql().prepare('SELECT item_id FROM runs WHERE id = ?').get(replacement)).toEqual({
      item_id: 'RCP-1',
    });
  });

  it('refuses a recent parked holder even for the replacement producer', async () => {
    const old = await oldProducer();
    h.server.clock.advance(121 * MIN);
    expect((await replace(KEY)).status).toBe(200);
    cleanHostFacts();
    sql()
      .prepare('UPDATE runs SET last_signal_at = ? WHERE id = ?')
      .run(h.server.runtime.clock().toISOString(), old);
    const refusal = expectToolError(
      await h.call('claim_lead', { id: 'RCP-1', agent_label: 'new-producer' }),
      'takeover_risky',
    );
    expect(refusal.details?.failed).toEqual(['recent_activity']);
    expect(sql().prepare('SELECT state FROM runs WHERE id = ?').get(old)).toEqual({
      state: 'parked',
    });
    expect(rejectionCount()).toBe(1);
  });

  it('requires a verified clean worktree for the replacement epic claim', async () => {
    const old = await oldProducer();
    h.server.clock.advance(121 * MIN);
    expect((await replace(KEY)).status).toBe(200);
    const refusal = expectToolError(
      await h.call('claim_lead', { id: 'RCP-1', agent_label: 'new-producer' }),
      'takeover_needs_triage',
    );
    expect(refusal.details?.failed).toEqual(['unknown_worktree']);
    expect(sql().prepare('SELECT state FROM runs WHERE id = ?').get(old)).toEqual({
      state: 'parked',
    });
    expect(rejectionCount()).toBe(1);
  });

  it('keeps a live or reviewed epic with its old lead', async () => {
    const old = await oldProducer();
    h.server.clock.advance(121 * MIN);
    expect((await replace(KEY)).status).toBe(200);
    cleanHostFacts();
    sql()
      .prepare("UPDATE runs SET state = 'open', lease_expires_at = ? WHERE id = ?")
      .run(new Date(h.server.runtime.clock().getTime() + 60 * MIN).toISOString(), old);
    expectToolError(
      await h.call('claim_lead', { id: 'RCP-1', agent_label: 'new-producer' }),
      'conflict',
    );
    expect(rejectionCount()).toBe(1);
    sql().prepare("UPDATE runs SET state = 'parked' WHERE id = ?").run(old);
    sql().prepare("UPDATE items SET status = 'review' WHERE id = 'RCP-1'").run();
    const refusal = expectToolError(
      await h.call('claim_lead', { id: 'RCP-1', agent_label: 'new-producer' }),
      'takeover_risky',
    );
    expect(refusal.details?.failed).toEqual(['in_review']);
    expect(rejectionCount()).toBe(2);
    expect(sql().prepare('SELECT state FROM runs WHERE id = ?').get(old)).toEqual({
      state: 'parked',
    });
    sql().prepare("UPDATE items SET status = 'progress' WHERE id = 'RCP-1'").run();
    const now = h.server.runtime.clock().toISOString();
    sql()
      .prepare(
        "INSERT INTO packets (id, item_id, round, content_hash, created_by, state, created_at, updated_at) VALUES ('pkt_dkt333', 'RCP-1', 1, 'abc', 'codex', 'open', ?, ?)",
      )
      .run(now, now);
    const packet = expectToolError(
      await h.call('claim_lead', { id: 'RCP-1', agent_label: 'new-producer' }),
      'takeover_risky',
    );
    expect(packet.details?.failed).toEqual(['open_packet']);
    expect(rejectionCount()).toBe(3);
  });

  it('rejects missing and invalid capability, and agent credentials do not confer it', async () => {
    await oldProducer();
    h.server.clock.advance(121 * MIN);
    for (const response of [
      await replace(),
      await replace('wrong'),
      await replace(KEY, { authorization: 'Bearer agent-token' }),
    ])
      expect(response.status).toBe(403);
    expect(producer()).toBe('old-producer');
    expectToolError(
      await h.call(
        'update_item',
        {
          id: 'RCP-1',
          expected_version: version(),
          producer: 'new-producer',
        },
        h.a,
      ),
      'forbidden',
    );
  });

  it('refuses a live producer with holder and reason', async () => {
    await oldProducer(false);
    const response = await replace(KEY);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: {
        code: 'conflict',
        details: { holder: 'old-producer', failed: ['live_holder', 'recent_activity'] },
      },
    });
    expect(producer()).toBe('old-producer');
  });

  it('refuses a recently active parked producer with holder and reason', async () => {
    await oldProducer();
    const response = await replace(KEY);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: { code: 'conflict', details: { failed: ['recent_activity'] } },
    });
    expect(producer()).toBe('old-producer');
  });

  it('checks every open producer run, not just the oldest one', async () => {
    await oldProducer();
    h.server.clock.advance(121 * MIN);
    const now = h.server.runtime.clock().toISOString();
    sql()
      .prepare(
        `INSERT INTO runs
      (id, item_id, client, label, is_lead, state, last_signal_at, last_signal_kind,
       parked_at, created_at, updated_at)
      VALUES ('run_recent_producer', 'RCP-1', 'codex', 'old-producer', 0, 'parked',
        ?, 'report', ?, ?, ?)`,
      )
      .run(now, now, now, now);
    const response = await replace(KEY);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: {
        details: {
          holder: 'old-producer',
          failed: ['recent_activity'],
          holders: [{ run_id: 'run_recent_producer' }],
        },
      },
    });
    expect(producer()).toBe('old-producer');
  });

  it('refuses a live producer run on an epic planning ticket', async () => {
    const old = await oldProducer();
    h.server.clock.advance(121 * MIN);
    const now = h.server.runtime.clock().toISOString();
    const session = (
      sql().prepare('SELECT session_id FROM runs WHERE id = ?').get(old) as {
        session_id: string;
      }
    ).session_id;
    sql().prepare("UPDATE items SET status = 'planning' WHERE id = 'RCP-16'").run();
    sql()
      .prepare(
        `INSERT INTO runs
      (id, item_id, client, label, session_id, is_lead, state, last_signal_at,
       last_signal_kind, lease_expires_at, created_at, updated_at)
      VALUES ('run_planning_producer', 'RCP-16', 'codex', 'old-producer', ?, 1,
        'open', ?, 'report', ?, ?, ?)`,
      )
      .run(
        session,
        now,
        new Date(h.server.runtime.clock().getTime() + 60 * MIN).toISOString(),
        now,
        now,
      );
    const response = await replace(KEY);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: {
        details: {
          holder: 'old-producer',
          failed: ['live_holder', 'recent_activity'],
          holders: [{ run_id: 'run_planning_producer' }],
        },
      },
    });
    expect(producer()).toBe('old-producer');
  });

  it('refuses a producer signal 60 minutes ago even after its run ended', async () => {
    const old = await oldProducer();
    h.server.clock.advance(61 * MIN);
    const signal = h.server.runtime.clock().toISOString();
    sql()
      .prepare("UPDATE runs SET state = 'finished', last_signal_at = ? WHERE id = ?")
      .run(signal, old);
    h.server.clock.advance(60 * MIN);
    const response = await replace(KEY);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: {
        details: {
          holder: 'old-producer',
          failed: ['recent_activity'],
        },
      },
    });
    expect(producer()).toBe('old-producer');
  });

  it('accepts a fresh exact Orca lost observation for a parked producer', async () => {
    const old = await oldProducer();
    sql()
      .prepare('UPDATE runs SET orchestrator = ?, resource_observation = ? WHERE id = ?')
      .run(
        JSON.stringify({ name: 'orca', dispatch_id: 'ctx_lost' }),
        JSON.stringify({
          key: 'ctx_lost',
          run_id: old,
          observed_at: h.server.runtime.clock().toISOString(),
          outcome: 'failed',
          liveness: 'lost',
          terminal_state: 'released',
          protected_hold: false,
          agent_state: 'unknown',
          worktree_status: 'completed',
          live_terminals: 0,
          suspected_processes: 0,
          process_read: true,
          artifacts: 'clean',
        }),
        old,
      );
    const response = await replace(KEY);
    expect(response.status).toBe(200);
    expect(producer()).toBe('new-producer');
  });

  it('leaves the owner free to set and clear the producer while the old run is live', async () => {
    await oldProducer(false);
    const rt = h.server.runtime;
    for (const next of ['owner-pick', null]) {
      rt.write.run({ actor: OWNER_ACTOR, operation: 'test_owner_producer', args: { next } }, (w) =>
        rt.services.items.ownerPatch(w, {
          id: 'RCP-1',
          expected_version: version(),
          producer: next,
        }),
      );
      expect(producer()).toBe(next);
    }
  });
});
