import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';
import { ORIGIN } from '../integration/harness.js';

const KEY = 'test-host-capability-at-least-thirty-two-chars';
const EPIC = 'RCP-1';
const TICKET = 'RCP-16';
const PATH = '/devbox/work';
const BRANCH = 'old/work';
const SHA = 'a'.repeat(40);
const QUIET = 121 * 60_000;
let h: ContractHarness;
let producerRun: string;
const rt = () => h.server.runtime;
const sql = () => rt().db.sqlite;
const runId = (result: Awaited<ReturnType<ContractHarness['call']>>) =>
  (expectOk(result).structured as { run_id: string }).run_id;

beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_HOST_RECEIPT_KEY: KEY, DOCKET_LEASE: '4h' } });

  sql().prepare("UPDATE projects SET repo_path = NULL WHERE key = 'RCP'").run();
  sql().prepare("DELETE FROM links WHERE to_id = 'RCP-16' AND type = 'blocks'").run();
  sql().prepare("UPDATE items SET status = 'ready' WHERE id = 'RCP-16'").run();
});
afterEach(async () => h.close());

async function hold(id: string, { recorded = true, workspace = true, park = true } = {}) {
  if (recorded) {
    const { version } = sql().prepare('SELECT version FROM items WHERE id=?').get(EPIC) as {
      version: number;
    };
    expectOk(
      await h.call('update_item', { id: EPIC, expected_version: version, producer: 'producer' }),
    );
  }
  if (id === TICKET) {
    producerRun = runId(await h.call('claim_lead', { id: EPIC, agent_label: 'producer' }));
  }
  const holder = runId(
    await h.call(
      'claim_lead',
      {
        id,
        agent_label: 'old-worker',
        ...(workspace ? { branch: BRANCH, workspace: { path: PATH, branch: BRANCH } } : {}),
      },
      h.b,
    ),
  );
  if (park) expectOk(await h.call('park_run', { run_id: holder, reason: 'Devbox stopped.' }, h.b));
  return holder;
}

function claimant(id: string) {
  const claim = () => h.call('claim_lead', { id: EPIC, agent_label: 'producer' });
  if (id === EPIC) return claim;

  return () =>
    h.call('release_lead', {
      id,
      run_id: producerRun,
      take_over: true,
      reason: 'Recover stale work.',
    });
}
function hostFacts(uncommitted: number, unpushed: number, merged: boolean | null = false) {
  sql()
    .prepare("UPDATE projects SET repo_path = 'C:/repo', main_branch = 'main' WHERE key = 'RCP'")
    .run();
  const scan_id = `scan540-${rt().clock().getTime()}`;
  rt().services.sync.ingest(rt().write, 'worktrees', {
    records: [
      {
        key: `tree:RCP:${scan_id}:${PATH}`,
        kind: 'tree',
        project: 'RCP',
        scan_id,
        path: PATH,
        branch: BRANCH,
        head: SHA,
        is_main: false,
        locked: false,
        read: 'ok',
        uncommitted_files: uncommitted,
        unpushed_commits: unpushed,
        merged,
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
        checked_at: rt().clock().toISOString(),
        main_path: null,
      },
    ] as unknown as { key: string }[],
    run: { ok: true, interval_ms: 180_000 },
  });
}

describe.each([EPIC, TICKET])('DKT-540 recovery of %s', (id) => {
  it('follows the unknown worktree refusal through a bounded clean report and retry', async () => {
    const holder = await hold(id);
    h.server.clock.advance(QUIET);
    const retry = claimant(id);
    const err = expectToolError(await retry(), 'takeover_needs_triage');
    expect(err.details).toMatchObject({
      next: 'triage',
      failed: ['unknown_worktree'],
      run_id: holder,
    });
    const agent = await h.connect({ name: 'triage', version: '1' });
    const run_id = runId(
      await h.call('start_run', { id, parent_run_id: err.details?.run_id, triage: true }, agent),
    );
    expectToolError(
      await h.call('add_note', { id, run_id, text: 'Outside triage.' }, agent),
      'forbidden',
    );
    expectOk(
      await h.call(
        'report_commit',
        { id, run_id, sha: SHA, branch: BRANCH, pushed: true, clean: true },
        agent,
      ),
    );
    if (id === EPIC) {
      const copied = await h.connect({ name: 'copy', version: '1' });
      expectToolError(
        await h.call('claim_lead', { id, agent_label: 'producer' }, copied),
        'takeover_risky',
      );
    }
    expectOk(await retry());
    expect(err.message).toContain('start_run');
    expect(err.message).toContain('no worktree facts');
    expect(err.message).toContain('owner');
    expect(err.message).toContain('repository folder');
  });
  it.each([
    ['dirty_worktree', 1, 0],
    ['unpushed_worktree', 0, 1],
  ] as const)('requires a fresh clean scan after %s', async (failure, dirty, unpushed) => {
    const holder = await hold(id);
    h.server.clock.advance(QUIET);
    const retry = claimant(id);
    hostFacts(dirty, unpushed);
    const err = expectToolError(await retry(), 'takeover_needs_triage');
    expect(err.details?.failed).toEqual([failure]);
    expect(err.message).toContain('host');
    expectToolError(
      await h.call('start_run', { id, parent_run_id: holder, triage: true }),
      'validation',
    );
    h.server.clock.advance(1000);
    hostFacts(0, 0);
    expectOk(await retry());
  });
  it.each([true, false])(
    'keeps an active holder (parked %s) until parked and silent',
    async (park) => {
      const holder = await hold(id, { park });
      const retry = claimant(id);
      hostFacts(0, 0);
      if (!park && id === EPIC) expectToolError(await retry(), 'conflict');
      else
        expect(expectToolError(await retry(), 'takeover_risky').details?.failed).toContain(
          park ? 'recent_activity' : 'live_holder',
        );
      if (!park) expectOk(await h.call('park_run', { run_id: holder, reason: 'Stopped.' }, h.b));
      h.server.clock.advance(QUIET);
      hostFacts(0, 0);
      expectOk(await retry());
    },
  );
});

it('distinguishes a missing workspace from missing project facts and rejects a copied producer name', async () => {
  const holder = await hold(EPIC, { workspace: false });
  h.server.clock.advance(QUIET);
  hostFacts(0, 0);
  const stranger = await h.connect({ name: 'other-devbox', version: '1' });
  const err = expectToolError(
    await h.call('claim_lead', { id: EPIC, agent_label: 'producer' }, stranger),
    'takeover_needs_triage',
  );
  expect(err.message).toContain('no workspace');
  expect(err.message).not.toContain('repository folder');
  expect(err.details?.next).not.toBe('triage');
  expectOk(await claimant(EPIC)());
  expect(sql().prepare('SELECT end_reason FROM runs WHERE id=?').get(holder)).toEqual({
    end_reason: 'released',
  });
});

const hostRelease = (key = KEY) =>
  h.server.app.request(`${ORIGIN}/agent/standalone-lead-release`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-docket-host-capability': key },
    body: JSON.stringify({ id: EPIC, reason: 'Producer devbox is gone.' }),
  });

it('recovers an unrecorded producer on another machine without its run credential', async () => {
  const holder = await hold(EPIC, { recorded: false, workspace: false });
  expect((await hostRelease()).status).toBe(409);
  h.server.clock.advance(QUIET);
  hostFacts(0, 0);
  const retry = claimant(EPIC);
  const err = expectToolError(await retry(), 'conflict');
  expect(err.message).toContain('docket-lead-release.mjs RCP-1');
  expect(err.message).toContain('no workspace');
  expect((await hostRelease('invalid')).status).toBe(403);
  const released = await hostRelease();
  expect(released.status).toBe(200);
  expect(await released.json()).toMatchObject({ released_run_id: holder });
  expectOk(await retry());
});

it('requires host triage when a fallback epic lead did record a workspace', async () => {
  const holder = await hold(EPIC, { recorded: false });
  h.server.clock.advance(QUIET);
  const response = await hostRelease();
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({
    error: { details: { next: 'triage', run_id: holder } },
  });
  const run_id = runId(
    await h.call('start_run', { id: EPIC, parent_run_id: holder, triage: true }),
  );
  expectOk(
    await h.call('report_commit', {
      id: EPIC,
      run_id,
      sha: SHA,
      branch: BRANCH,
      clean: true,
      pushed: true,
    }),
  );
  expect((await hostRelease()).status).toBe(200);
  expectOk(await claimant(EPIC)());
});

it.each(['live', 'recorded', 'review'])(
  'does not extend host release to a %s epic',
  async (kind) => {
    await hold(EPIC, { recorded: kind === 'recorded', workspace: false, park: kind !== 'live' });
    if (kind === 'review') sql().prepare("UPDATE items SET status='review' WHERE id=?").run(EPIC);
    h.server.clock.advance(QUIET);
    expect((await hostRelease()).status).toBe(400);
  },
);

it('directs a configured project without reports to its helper and accepts the next fresh scan', async () => {
  await hold(EPIC);
  sql().prepare("UPDATE projects SET repo_path='C:/repo' WHERE key='RCP'").run();
  h.server.clock.advance(QUIET);
  const retry = claimant(EPIC);
  const err = expectToolError(await retry(), 'takeover_needs_triage');
  expect(err.message).toContain('host coordinator');
  expect(err.message).not.toContain('set the project');
  hostFacts(0, 0);
  expectOk(await retry());
});

it('a branch on the claim still requires verification even without a workspace', async () => {
  const holder = runId(await h.call('claim_lead', { id: EPIC, branch: BRANCH }, h.b));
  expectOk(await h.call('park_run', { run_id: holder, reason: 'Stopped.' }, h.b));
  h.server.clock.advance(QUIET);
  const refusal = await hostRelease();
  expect(refusal.status).toBe(409);
  expect(await refusal.json()).toMatchObject({
    error: { details: { next: 'triage', worktree: { branch: BRANCH } } },
  });
  const run_id = runId(
    await h.call('start_run', { id: EPIC, parent_run_id: holder, triage: true }),
  );
  expectOk(
    await h.call('report_commit', {
      id: EPIC,
      run_id,
      sha: SHA,
      branch: BRANCH,
      clean: true,
      pushed: true,
    }),
  );
  expect((await hostRelease()).status).toBe(200);
});

describe.each([
  ['dirty', 1, 0],
  ['unpushed', 0, 1],
] as const)('fresh %s evidence without main refs', (state, dirty, unpushed) => {
  it('blocks epic triage before any clean report', async () => {
    const holder = await hold(EPIC);
    h.server.clock.advance(QUIET);
    hostFacts(dirty, unpushed, null);
    const err = expectToolError(
      await h.call('start_run', { id: EPIC, parent_run_id: holder, triage: true }),
      'validation',
    );
    expect(err.details?.failed).toEqual(['worktree_not_unknown']);
  });

  it('overrides an earlier clean report on host epic release', async () => {
    const holder = await hold(EPIC, { recorded: false });
    h.server.clock.advance(QUIET);
    const run_id = runId(
      await h.call('start_run', { id: EPIC, parent_run_id: holder, triage: true }),
    );
    expectOk(
      await h.call('report_commit', {
        id: EPIC,
        run_id,
        sha: SHA,
        branch: BRANCH,
        clean: true,
        pushed: true,
      }),
    );
    h.server.clock.advance(1000);
    hostFacts(dirty, unpushed, null);
    const refused = await hostRelease();
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      error: { details: { failed: [`${state}_worktree`], worktree: { state, source: 'host' } } },
    });
    expect(sql().prepare('SELECT state FROM runs WHERE id=?').get(holder)).toEqual({
      state: 'parked',
    });
    h.server.clock.advance(1000);
    hostFacts(0, 0);
    expect((await hostRelease()).status).toBe(200);
  });
});
