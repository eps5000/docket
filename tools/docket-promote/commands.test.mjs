import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promoteDecision, smokeDecision, updaterIdle } from './commands.mjs';

const ACCEPTED = 'a'.repeat(40);
const LIVE = 'b'.repeat(40);

const fake = (relation, exitCode = 0) => {
  const calls = [];
  return {
    calls,
    deps: {
      accepted: ACCEPTED,
      config: 'private-live-config.json',
      readLive: async () => LIVE,
      compare: async (base, head) => {
        calls.push(['compare', base, head]);
        return relation;
      },
      updaterState: async () => ({
        format: 1,
        id: 'fake',
        version: '1',
        reports: [],
        outcome: 'updated',
      }),
      deployProcesses: async () => [],
      deploy: async (sha, config) => {
        calls.push(['deploy', sha, config]);
        return exitCode;
      },
    },
  };
};

test('production ahead of accepted commit skips deploy and proceeds to smoke', async () => {
  const f = fake('ahead');
  f.deps.deployProcesses = async () => {
    throw Object.assign(new Error('hidden elevated node'), { code: 'DEPLOY_PROCESS_UNREADABLE' });
  };
  assert.deepEqual(await promoteDecision(f.deps), { ok: true, action: 'already_live' });
  assert.equal(
    f.calls.some(([name]) => name === 'deploy'),
    false,
  );
});

test('production behind accepted commit deploys only the accepted SHA, not newer main', async () => {
  const f = fake('behind');
  assert.deepEqual(await promoteDecision(f.deps), { ok: true, action: 'deployed' });
  assert.deepEqual(
    f.calls.find(([name]) => name === 'deploy'),
    ['deploy', ACCEPTED, 'private-live-config.json'],
  );
});

test('unrelated history and unreadable live identity fail closed', async () => {
  assert.equal((await promoteDecision(fake('diverged').deps)).ok, false);
  const f = fake('behind');
  f.deps.readLive = async () => {
    throw new Error('unreadable');
  };
  assert.equal((await promoteDecision(f.deps)).ok, false);
  assert.equal(
    f.calls.some(([name]) => name === 'deploy'),
    false,
  );
});

test('idle updater proceeds; active or unreadable updater and manual deploy hold', async () => {
  assert.equal(
    updaterIdle({ format: 1, id: 'fake', version: '1', reports: [], outcome: 'updated' }),
    true,
  );
  assert.equal(updaterIdle({ format: 1, id: 'fake', outcome: 'updated' }), false);
  assert.equal(updaterIdle(null), true);
  assert.equal(updaterIdle({ outcome: null }), false);
  const active = fake('behind');
  active.deps.updaterState = async () => ({
    format: 1,
    id: 'fake',
    version: '1',
    reports: [],
    outcome: null,
  });
  assert.equal((await promoteDecision(active.deps)).ok, false);
  const unreadable = fake('behind');
  unreadable.deps.updaterState = async () => {
    throw new Error('unreadable');
  };
  assert.equal((await promoteDecision(unreadable.deps)).ok, false);
  const manual = fake('behind');
  manual.deps.deployProcesses = async () => [{ pid: 123 }];
  assert.equal((await promoteDecision(manual.deps)).ok, false);
  const hidden = fake('behind');
  hidden.deps.deployProcesses = async () => {
    throw Object.assign(new Error('hidden elevated node'), { code: 'DEPLOY_PROCESS_UNREADABLE' });
  };
  assert.deepEqual(await promoteDecision(hidden.deps), {
    ok: false,
    reason: 'deploy_process_inventory_unreadable',
  });
});

test('deploy exit 10, held, rolled back and rollback failure do not promote', async () => {
  for (const code of [10, 2, 3, 4, 1]) {
    const f = fake('behind', code);
    assert.equal((await promoteDecision(f.deps)).ok, false, String(code));
  }
});

test('promote exit categories distinguish holds, pending, rollback and recovery failure', async () => {
  const { promoteExitCode, promoteResultCategory } = await import('./commands.mjs');
  for (const [reason, code, category] of [
    ['updater_active_or_unreadable', 20, 'promote_preflight_hold'],
    ['deploy_exit_10', 10, 'promote_ci_or_image_pending'],
    ['deploy_exit_2', 22, 'promote_held'],
    ['deploy_exit_3', 23, 'promote_rolled_back'],
    ['deploy_exit_4', 24, 'promote_rollback_failed_inspect_log'],
    ['deploy_process_inventory_unreadable', 25, 'promote_process_inventory_unreadable'],
  ]) {
    assert.equal(promoteExitCode(reason), code);
    assert.equal(promoteResultCategory(code), category);
  }
});

test('smoke proves readiness and equal-or-ancestor, with fake HTTP and GitHub', async () => {
  const request = async (url) =>
    String(url).endsWith('/readyz')
      ? Response.json({ status: 'ready' })
      : Response.json({ server_version: '0.4.1-dev.1+g' + LIVE.slice(0, 8) });
  const base = {
    accepted: ACCEPTED,
    request,
    resolveCommit: async () => LIVE,
    compare: async () => 'ahead',
    url: 'http://127.0.0.1:7420',
  };
  assert.equal((await smokeDecision(base)).ok, true);
  assert.equal((await smokeDecision({ ...base, compare: async () => 'diverged' })).ok, false);
  assert.equal((await smokeDecision({ ...base, request: async () => Response.error() })).ok, false);
  assert.equal(
    (
      await smokeDecision({
        ...base,
        request: async (url) =>
          String(url).endsWith('/readyz') ? Response.json({ status: 'starting' }) : request(url),
      })
    ).ok,
    false,
  );
  assert.equal(
    (
      await smokeDecision({
        ...base,
        request: async (url) =>
          String(url).endsWith('/readyz')
            ? Response.json({ status: 'ready' })
            : Response.json({ server_version: '0.4.1' }),
      })
    ).ok,
    false,
  );
  assert.equal(
    (await smokeDecision({ ...base, resolveCommit: async () => 'c'.repeat(40) })).ok,
    false,
  );
  assert.equal(
    (
      await smokeDecision({
        ...base,
        resolveCommit: async () => {
          throw new Error('ambiguous short SHA');
        },
      })
    ).ok,
    false,
  );
});

test('document-only smoke checks readiness without reading bootstrap or GitHub', async () => {
  const paths = [];
  const deps = {
    codeRelease: false,
    accepted: null,
    url: 'http://127.0.0.1:7420',
    request: async (url) => {
      paths.push(new URL(url).pathname);
      return Response.json({ status: 'ready' });
    },
    resolveCommit: async () => {
      throw new Error('no commit lookup');
    },
    compare: async () => {
      throw new Error('no ancestry lookup');
    },
  };
  assert.deepEqual(await smokeDecision(deps), { ok: true, action: 'smoke_passed_no_code_release' });
  assert.deepEqual(paths, ['/readyz']);
  assert.deepEqual(
    await smokeDecision({ ...deps, request: async () => Response.json({ status: 'starting' }) }),
    { ok: false, reason: 'not_ready' },
  );
});
