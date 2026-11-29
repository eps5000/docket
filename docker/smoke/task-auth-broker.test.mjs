import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PILOT_MCP_URL } from './auth-route.mjs';
import {
  createSyntheticFixtureLauncher,
  runFakeBrokeredPilot,
  runSyntheticBrokeredLaunch,
} from './task-auth-broker.mjs';

const ACCOUNT = 'FAKE_ACCOUNT_BOUND';
const BILLING = 'FAKE_BILLING_BOUND';

function manifest() {
  const pilotId = 'a'.repeat(64);
  return {
    kind: 'fake',
    pilot: {
      id: pilotId,
      address: '127.0.0.2:7421',
      seed: 'sample',
      health: 'healthy',
      containerName: 'dkt35-pilot',
      volume: 'dkt35-pilot-data',
      mounts: ['dkt35-pilot-data'],
      mountTarget: '/data',
    },
    live: {
      id: 'b'.repeat(64),
      address: '127.0.0.1:7420',
      health: 'healthy',
      mounts: ['docket-data'],
    },
    dev: {
      id: 'c'.repeat(64),
      address: '127.0.0.1:7421',
      health: 'healthy',
      mounts: ['docket-dev-data'],
    },
    volumeUsers: [pilotId],
  };
}

function fakeProvider({ changeLease, issueError, revokeError } = {}) {
  const issued = [];
  const revoked = [];
  const fakeKey = `FAKE_DKT35_${randomUUID()}`;
  return {
    kind: 'fake',
    issued,
    revoked,
    fakeKey,
    async issue(request) {
      issued.push(request);
      if (issueError) throw issueError;
      const lease = {
        kind: 'fake',
        taskId: 'DKT-10',
        surface: request.surface,
        scope: 'docket:sample:pilot',
        mcpUrl: PILOT_MCP_URL,
        keyName: request.surface.endsWith('codex') ? 'CODEX_API_KEY' : 'ANTHROPIC_API_KEY',
        accountBinding: request.accountBinding,
        billingBinding: request.billingBinding,
        dispatchId: request.dispatchId ?? null,
        leastPrivilege: true,
        revocable: true,
        issuedAtMs: request.nowMs,
        expiresAtMs: request.nowMs + 60_000,
        fakeKey,
        async revoke(reason) {
          revoked.push(reason);
          if (revokeError) throw revokeError;
        },
      };
      return changeLease ? changeLease(lease) : lease;
    },
  };
}

async function fixture(run) {
  const root = await mkdtemp(path.join(tmpdir(), 'dkt35-broker-'));
  const userHome = path.join(root, 'user');
  const projectRoot = path.join(root, 'project');
  const profile = path.join(root, 'pilot');
  await Promise.all([mkdir(userHome), mkdir(projectRoot), mkdir(profile)]);
  for (const name of ['home', 'roaming', 'local', 'temp', 'codex', 'claude', 'fixture']) {
    await mkdir(path.join(profile, name));
  }
  const script = path.join(profile, 'fixture', 'fake-client.mjs');
  const output = path.join(root, 'fake-output.json');
  await writeFile(
    script,
    `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(output)}, JSON.stringify({
  codex: Object.hasOwn(process.env, 'CODEX_API_KEY'),
  claude: Object.hasOwn(process.env, 'ANTHROPIC_API_KEY'),
  home: process.env.HOME,
  temp: process.env.TEMP,
  mcp: process.env.DOCKET_MCP_URL,
  dispatch: process.env.DOCKET_DISPATCH_ID ?? null,
  task: process.env.DOCKET_TASK_ID ?? null,
}));`,
  );
  const options = {
    surface: 'codex',
    profile,
    projectRoot,
    userHome,
    mcpUrl: PILOT_MCP_URL,
    manifest: manifest(),
    script,
    accountBinding: ACCOUNT,
    billingBinding: BILLING,
    parentEnv: {
      ...process.env,
      CODEX_API_KEY: 'FAKE_PARENT_KEY',
      ANTHROPIC_API_KEY: 'FAKE_PARENT_KEY',
    },
    clock: () => 1_800_000_000_000,
  };
  try {
    await run({ root, output, script, options });
  } finally {
    assert.equal(path.dirname(root), tmpdir());
    assert.match(path.basename(root), /^dkt35-broker-/);
    await rm(root, { recursive: true, force: true });
  }
}

test('four fake surfaces receive only their synthetic lease and revoke on release', async () => {
  await fixture(async ({ output, options }) => {
    for (const surface of ['codex', 'claude', 'orca-codex', 'orca-claude']) {
      const provider = fakeProvider();
      const result = await runFakeBrokeredPilot({ ...options, surface, provider });
      const observed = JSON.parse(await readFile(output, 'utf8'));
      assert.equal(result.decision, 'FAKE_ONLY');
      assert.equal(result.real_client_invoked, false);
      assert.equal(result.fake_child_invoked, true);
      assert.equal(result.resource_assessment, 'IDENTITY_CANDIDATE');
      assert.equal(result.revoke_call_completed, true);
      assert.equal(observed.codex, surface.endsWith('codex'));
      assert.equal(observed.claude, surface.endsWith('claude'));
      assert.equal(observed.home, path.join(options.profile, 'home'));
      assert.equal(observed.temp, path.join(options.profile, 'temp'));
      assert.equal(observed.mcp, PILOT_MCP_URL);
      assert.deepEqual(provider.revoked, ['RELEASE']);
      assert.equal(provider.issued.length, 1);
      assert.equal(JSON.stringify({ result, observed }).includes(provider.fakeKey), false);
    }
  });
});

test('a no-op fake revoke is reported only as a completed callback', async () => {
  await fixture(async ({ options }) => {
    const provider = fakeProvider({
      changeLease: (lease) => ({ ...lease, revoke: async () => {} }),
    });
    const result = await runFakeBrokeredPilot({ ...options, provider });
    assert.equal(result.revoke_call_completed, true);
    assert.equal(Object.hasOwn(result, 'lease_revoked'), false);
    assert.deepEqual(provider.revoked, []);
  });
});

test('missing or real provider, unsafe route, profile, script and manifest stop before issue', async () => {
  await fixture(async ({ root, options }) => {
    const provider = fakeProvider();
    await assert.rejects(
      runFakeBrokeredPilot({ ...options, provider: null }),
      /STOP_BROKER_UNAVAILABLE/,
    );
    await assert.rejects(
      runFakeBrokeredPilot({ ...options, provider: { ...provider, kind: 'real' } }),
      /STOP_BROKER_UNAVAILABLE/,
    );
    await assert.rejects(
      runFakeBrokeredPilot({ ...options, provider, mcpUrl: 'http://127.0.0.1:7420/mcp' }),
      /STOP_DISPOSABLE_MCP_ROUTE/,
    );
    await assert.rejects(
      runFakeBrokeredPilot({ ...options, provider, profile: options.userHome }),
      /STOP_PROFILE_OVERLAP/,
    );
    const outside = path.join(root, 'outside.mjs');
    await writeFile(outside, 'process.exit(0);');
    await assert.rejects(
      runFakeBrokeredPilot({ ...options, provider, script: outside }),
      /STOP_FAKE_SCRIPT_PATH/,
    );
    await assert.rejects(
      runFakeBrokeredPilot({
        ...options,
        provider,
        manifest: { ...options.manifest, kind: 'real' },
      }),
      /STOP_RESOURCE_PROVENANCE/,
    );
    await assert.rejects(
      runFakeBrokeredPilot({
        ...options,
        provider,
        manifest: {
          ...options.manifest,
          pilot: { ...options.manifest.pilot, mounts: ['dkt35-pilot-data', 'docket-data'] },
        },
      }),
      /STOP_RESOURCE_OWNERSHIP/,
    );
    await assert.rejects(
      runFakeBrokeredPilot({ ...options, provider, accountBinding: 'real-account-name' }),
      /STOP_BINDING_UNREVIEWED/,
    );
    assert.equal(provider.issued.length, 0);
  });
});

test('malformed or overlong fake lease stops and revokes without launching a child', async () => {
  await fixture(async ({ output, options }) => {
    for (const changeLease of [
      (lease) => ({ ...lease, surface: 'claude' }),
      (lease) => ({ ...lease, accountBinding: 'FAKE_OTHER' }),
      (lease) => ({ ...lease, expiresAtMs: lease.issuedAtMs + 360_000 }),
      (lease) => ({ ...lease, leastPrivilege: false }),
      (lease) => ({ ...lease, fakeKey: 'not-a-fake-key' }),
    ]) {
      const provider = fakeProvider({ changeLease });
      await assert.rejects(
        runFakeBrokeredPilot({ ...options, provider }),
        /STOP_FAKE_LEASE_INVALID/,
      );
      assert.deepEqual(provider.revoked, ['STOP']);
      await assert.rejects(readFile(output, 'utf8'), { code: 'ENOENT' });
    }
  });
});

test('default auth drift stops and revokes the fake lease without exposing content', async () => {
  await fixture(async ({ root, script, options }) => {
    const authDir = path.join(options.userHome, '.codex');
    await mkdir(authDir);
    const auth = path.join(authDir, 'auth.json');
    await writeFile(auth, 'FAKE_BEFORE');
    await writeFile(
      script,
      `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(auth)}, 'FAKE_AFTER');`,
    );
    const provider = fakeProvider();
    await assert.rejects(
      runFakeBrokeredPilot({ ...options, provider }),
      /STOP_DEFAULT_OR_PROJECT_DRIFT/,
    );
    assert.deepEqual(provider.revoked, ['STOP']);
    assert.equal((await readFile(auth, 'utf8')).includes(provider.fakeKey), false);
    assert.equal(path.dirname(root), tmpdir());
  });
});

test('missing task-only temp and nonzero fake child fail closed', async () => {
  await fixture(async ({ options }) => {
    await rmdir(path.join(options.profile, 'temp'));
    const provider = fakeProvider();
    await assert.rejects(
      runFakeBrokeredPilot({ ...options, provider }),
      /STOP_TASK_PROFILE_DIRECTORY/,
    );
    assert.equal(provider.issued.length, 0);
  });
  await fixture(async ({ script, options }) => {
    await writeFile(script, 'process.exit(2);');
    const provider = fakeProvider();
    await assert.rejects(runFakeBrokeredPilot({ ...options, provider }), /STOP_FAKE_CLIENT_EXIT/);
    assert.deepEqual(provider.revoked, ['STOP']);
  });
});

test('fake lease expiry during a child run stops and revokes', async () => {
  await fixture(async ({ options }) => {
    const provider = fakeProvider();
    let calls = 0;
    const clock = () => {
      calls += 1;
      return 1_800_000_000_000 + (calls === 1 ? 0 : 61_000);
    };
    await assert.rejects(
      runFakeBrokeredPilot({ ...options, provider, clock }),
      /STOP_FAKE_LEASE_EXPIRED/,
    );
    assert.deepEqual(provider.revoked, ['STOP']);
  });
});

test('provider and revoke errors are bounded STOP categories with no fake key leak', async () => {
  await fixture(async ({ options }) => {
    const issueProvider = fakeProvider({ issueError: new Error('FAKE_PROVIDER_DETAIL') });
    await assert.rejects(
      runFakeBrokeredPilot({ ...options, provider: issueProvider }),
      (error) => error.message === 'STOP_FAKE_BROKER_ERROR',
    );
    const forgedStop = fakeProvider({ issueError: new Error('STOP_FAKE_LEASE_INVALID') });
    await assert.rejects(
      runFakeBrokeredPilot({ ...options, provider: forgedStop }),
      (error) => error.message === 'STOP_FAKE_BROKER_ERROR',
    );
    const revokeProvider = fakeProvider({ revokeError: new Error('FAKE_REVOKE_DETAIL') });
    await assert.rejects(
      runFakeBrokeredPilot({ ...options, provider: revokeProvider }),
      (error) => error.message === 'STOP_FAKE_LEASE_REVOKE',
    );
    assert.deepEqual(revokeProvider.revoked, ['RELEASE']);
  });
});

test('synthetic native-launch seam binds a fake lease and child to each named surface', async () => {
  await fixture(async ({ output, script, options }) => {
    const launcher = createSyntheticFixtureLauncher({ script, profile: options.profile });
    for (const surface of ['codex', 'claude', 'orca-codex', 'orca-claude']) {
      const provider = fakeProvider();
      const orca = surface.startsWith('orca-');
      const dispatchBinding = orca
        ? {
            kind: 'synthetic',
            taskId: 'DKT-10',
            surface,
            dispatchId: `ctx_FAKE_${surface.replace('-', '_')}`,
            terminalId: `FAKE_TERMINAL_${surface.replace('-', '_')}`,
          }
        : null;
      const result = await runSyntheticBrokeredLaunch({
        ...options,
        surface,
        provider,
        launcher,
        dispatchBinding,
      });
      const observed = JSON.parse(await readFile(output, 'utf8'));
      assert.deepEqual(provider.revoked, ['RELEASE']);
      assert.equal(provider.issued[0].dispatchId, dispatchBinding?.dispatchId ?? null);
      assert.equal(observed.dispatch, dispatchBinding?.dispatchId ?? null);
      assert.equal(observed.task, orca ? 'DKT-10' : null);
      assert.equal(observed.codex, surface.endsWith('codex'));
      assert.equal(observed.claude, surface.endsWith('claude'));
      assert.equal(observed.home, path.join(options.profile, 'home'));
      assert.equal(observed.temp, path.join(options.profile, 'temp'));
      assert.equal(result.decision, 'SYNTHETIC_ONLY');
      assert.equal(result.synthetic_dispatch_matched, orca);
      assert.equal(result.real_client_invoked, false);
      assert.equal(JSON.stringify({ result, observed }).includes(provider.fakeKey), false);
    }
  });
});

test('unbound or mismatched Orca Dispatch and unbranded launcher stop before issue', async () => {
  await fixture(async ({ script, options }) => {
    const provider = fakeProvider();
    const launcher = createSyntheticFixtureLauncher({ script, profile: options.profile });
    const base = { ...options, surface: 'orca-codex', provider, launcher };
    await assert.rejects(runSyntheticBrokeredLaunch(base), /STOP_DISPATCH_BINDING/);
    await assert.rejects(
      runSyntheticBrokeredLaunch({
        ...base,
        dispatchBinding: {
          kind: 'synthetic',
          taskId: 'DKT-10',
          surface: 'orca-claude',
          dispatchId: 'ctx_FAKE_one',
          terminalId: 'FAKE_TERMINAL_one',
        },
      }),
      /STOP_DISPATCH_BINDING/,
    );
    await assert.rejects(
      runSyntheticBrokeredLaunch({
        ...options,
        provider,
        launcher: { kind: 'synthetic', launch() {} },
      }),
      /STOP_SYNTHETIC_LAUNCHER/,
    );
    assert.equal(provider.issued.length, 0);
  });
});

test('synthetic Dispatch getter is snapshotted once before request and launch', async () => {
  await fixture(async ({ output, script, options }) => {
    let reads = 0;
    const dispatchBinding = {
      kind: 'synthetic',
      taskId: 'DKT-10',
      surface: 'orca-codex',
      get dispatchId() {
        return reads++ === 0 ? 'ctx_FAKE_stable' : 'not-a-dispatch';
      },
      terminalId: 'FAKE_TERMINAL_stable',
    };
    const provider = fakeProvider();
    const launcher = createSyntheticFixtureLauncher({ script, profile: options.profile });
    const result = await runSyntheticBrokeredLaunch({
      ...options,
      surface: 'orca-codex',
      provider,
      launcher,
      dispatchBinding,
    });
    const observed = JSON.parse(await readFile(output, 'utf8'));
    assert.equal(reads, 1);
    assert.equal(provider.issued[0].dispatchId, 'ctx_FAKE_stable');
    assert.equal(observed.dispatch, 'ctx_FAKE_stable');
    assert.equal(result.synthetic_dispatch_matched, true);
  });
});

test('lease expiry and revoke getters are snapshotted once before use', async () => {
  await fixture(async ({ script, options }) => {
    let expiryReads = 0;
    let revokeReads = 0;
    const provider = fakeProvider({
      changeLease: (lease) => ({
        ...lease,
        get expiresAtMs() {
          return expiryReads++ === 0 ? lease.issuedAtMs + 60_000 : Number.MAX_SAFE_INTEGER;
        },
        get revoke() {
          revokeReads += 1;
          return lease.revoke;
        },
      }),
    });
    const launcher = createSyntheticFixtureLauncher({ script, profile: options.profile });
    let calls = 0;
    await assert.rejects(
      runSyntheticBrokeredLaunch({
        ...options,
        provider,
        launcher,
        clock: () => 1_800_000_000_000 + (calls++ === 0 ? 0 : 600_000),
      }),
      /STOP_FAKE_LEASE_EXPIRED/,
    );
    assert.equal(expiryReads, 1);
    assert.equal(revokeReads, 1);
    assert.deepEqual(provider.revoked, ['STOP']);
  });

  await fixture(async ({ options }) => {
    let expiryReads = 0;
    const provider = fakeProvider({
      changeLease: (lease) => ({
        ...lease,
        get expiresAtMs() {
          return expiryReads++ === 0 ? lease.issuedAtMs + 60_000 : Number.MAX_SAFE_INTEGER;
        },
      }),
    });
    let calls = 0;
    await assert.rejects(
      runFakeBrokeredPilot({
        ...options,
        provider,
        clock: () => 1_800_000_000_000 + (calls++ === 0 ? 0 : 600_000),
      }),
      /STOP_FAKE_LEASE_EXPIRED/,
    );
    assert.equal(expiryReads, 1);
    assert.deepEqual(provider.revoked, ['STOP']);
  });
});

test('wrong-profile launcher, aborted signal and throwing binding stop before issue', async () => {
  await fixture(async ({ script, options }) => {
    const provider = fakeProvider();
    const launcher = createSyntheticFixtureLauncher({ script, profile: options.profile });
    const wrong = createSyntheticFixtureLauncher({ script, profile: options.userHome });
    await assert.rejects(
      runSyntheticBrokeredLaunch({ ...options, provider, launcher: wrong }),
      /STOP_SYNTHETIC_LAUNCHER/,
    );
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      runSyntheticBrokeredLaunch({ ...options, provider, launcher, signal: controller.signal }),
      /STOP_SYNTHETIC_ABORT/,
    );
    await assert.rejects(
      runSyntheticBrokeredLaunch({ ...options, provider, launcher, signal: {} }),
      /STOP_SYNTHETIC_ABORT/,
    );
    const throwingBinding = new Proxy(
      {},
      {
        get() {
          throw new Error('FAKE_DETAIL');
        },
      },
    );
    await assert.rejects(
      runSyntheticBrokeredLaunch({
        ...options,
        provider,
        launcher,
        surface: 'orca-codex',
        dispatchBinding: throwingBinding,
      }),
      /STOP_DISPATCH_BINDING/,
    );
    assert.equal(provider.issued.length, 0);
  });
});

test('throwing lease proxy yields a bounded STOP without a child', async () => {
  await fixture(async ({ output, script, options }) => {
    const provider = fakeProvider({
      changeLease: () =>
        new Proxy(
          {},
          {
            get(_target, property) {
              if (property === 'then') return undefined;
              throw new Error('FAKE_PROVIDER_DETAIL');
            },
          },
        ),
    });
    const launcher = createSyntheticFixtureLauncher({ script, profile: options.profile });
    await assert.rejects(
      runSyntheticBrokeredLaunch({ ...options, provider, launcher }),
      (error) => error.message === 'STOP_FAKE_LEASE_INVALID',
    );
    assert.deepEqual(provider.revoked, []);
    await assert.rejects(readFile(output, 'utf8'), { code: 'ENOENT' });
  });
});

test('one throwing lease field retains a callable STOP revoke in both paths', async () => {
  await fixture(async ({ output, script, options }) => {
    const launcher = createSyntheticFixtureLauncher({ script, profile: options.profile });
    for (const property of ['kind', 'fakeKey', 'expiresAtMs']) {
      for (const run of ['synthetic', 'prior-fake']) {
        const provider = fakeProvider({
          changeLease: (lease) =>
            Object.defineProperty({ ...lease }, property, {
              get() {
                throw new Error('FAKE_PROVIDER_DETAIL');
              },
            }),
        });
        const operation =
          run === 'synthetic'
            ? runSyntheticBrokeredLaunch({ ...options, provider, launcher })
            : runFakeBrokeredPilot({ ...options, provider });
        await assert.rejects(operation, (error) => error.message === 'STOP_FAKE_LEASE_INVALID');
        assert.deepEqual(provider.revoked, ['STOP']);
        await assert.rejects(readFile(output, 'utf8'), { code: 'ENOENT' });
      }
    }
  });
});

test('synthetic lease mismatch, abort, expiry and child failure revoke on STOP', async () => {
  await fixture(async ({ script, options }) => {
    const launcher = createSyntheticFixtureLauncher({ script, profile: options.profile });
    const badLease = fakeProvider({
      changeLease: (lease) => ({ ...lease, dispatchId: 'ctx_FAKE_other' }),
    });
    await assert.rejects(
      runSyntheticBrokeredLaunch({ ...options, provider: badLease, launcher }),
      /STOP_FAKE_LEASE_INVALID/,
    );
    assert.deepEqual(badLease.revoked, ['STOP']);

    const controller = new AbortController();
    const aborted = fakeProvider();
    const issue = aborted.issue;
    aborted.issue = async (request) => {
      const lease = await issue(request);
      controller.abort();
      return lease;
    };
    await assert.rejects(
      runSyntheticBrokeredLaunch({
        ...options,
        provider: aborted,
        launcher,
        signal: controller.signal,
      }),
      /STOP_SYNTHETIC_ABORT/,
    );
    assert.deepEqual(aborted.revoked, ['STOP']);

    const expired = fakeProvider();
    let calls = 0;
    await assert.rejects(
      runSyntheticBrokeredLaunch({
        ...options,
        provider: expired,
        launcher,
        clock: () => 1_800_000_000_000 + (calls++ === 0 ? 0 : 61_000),
      }),
      /STOP_FAKE_LEASE_EXPIRED/,
    );
    assert.deepEqual(expired.revoked, ['STOP']);

    await writeFile(script, 'process.exit(2);');
    const failed = fakeProvider();
    await assert.rejects(
      runSyntheticBrokeredLaunch({ ...options, provider: failed, launcher }),
      /STOP_SYNTHETIC_LAUNCH/,
    );
    assert.deepEqual(failed.revoked, ['STOP']);
  });
});

test('synthetic launch drift revokes and keeps content out of result', async () => {
  await fixture(async ({ script, options }) => {
    const configDir = path.join(options.projectRoot, '.claude');
    await mkdir(configDir);
    const config = path.join(configDir, 'settings.json');
    await writeFile(config, 'FAKE_BEFORE');
    await writeFile(
      script,
      `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(config)}, 'FAKE_AFTER');`,
    );
    const provider = fakeProvider();
    const launcher = createSyntheticFixtureLauncher({ script, profile: options.profile });
    await assert.rejects(
      runSyntheticBrokeredLaunch({ ...options, provider, launcher }),
      /STOP_DEFAULT_OR_PROJECT_DRIFT/,
    );
    assert.deepEqual(provider.revoked, ['STOP']);
  });
});

test('a synthetic release callback that drifts protected config is stopped', async () => {
  await fixture(async ({ script, options }) => {
    const configDir = path.join(options.userHome, '.codex');
    await mkdir(configDir);
    const config = path.join(configDir, 'config.toml');
    await writeFile(config, 'FAKE_BEFORE');
    const provider = fakeProvider({
      changeLease: (lease) => ({
        ...lease,
        async revoke(reason) {
          provider.revoked.push(reason);
          if (reason === 'RELEASE') await writeFile(config, 'FAKE_AFTER');
        },
      }),
    });
    const launcher = createSyntheticFixtureLauncher({ script, profile: options.profile });
    await assert.rejects(
      runSyntheticBrokeredLaunch({ ...options, provider, launcher }),
      /STOP_DEFAULT_OR_PROJECT_DRIFT/,
    );
    assert.deepEqual(provider.revoked, ['RELEASE', 'STOP']);
  });
});

test('rejected RELEASE requests one STOP and preserves the first failure', async () => {
  await fixture(async ({ script, options }) => {
    const launcher = createSyntheticFixtureLauncher({ script, profile: options.profile });
    const rejected = fakeProvider({ revokeError: new Error('FAKE_REVOKE_DETAIL') });
    await assert.rejects(
      runSyntheticBrokeredLaunch({ ...options, provider: rejected, launcher }),
      (error) => error.message === 'STOP_FAKE_LEASE_REVOKE',
    );
    assert.deepEqual(rejected.revoked, ['RELEASE', 'STOP']);

    const configDir = path.join(options.userHome, '.codex');
    await mkdir(configDir);
    const config = path.join(configDir, 'config.toml');
    await writeFile(config, 'FAKE_BEFORE');
    const changedThenRejected = fakeProvider({
      changeLease: (lease) => ({
        ...lease,
        async revoke(reason) {
          changedThenRejected.revoked.push(reason);
          if (reason === 'RELEASE') {
            await writeFile(config, 'FAKE_AFTER');
            throw new Error('FAKE_REVOKE_DETAIL');
          }
        },
      }),
    });
    await assert.rejects(
      runSyntheticBrokeredLaunch({ ...options, provider: changedThenRejected, launcher }),
      (error) => error.message === 'STOP_FAKE_LEASE_REVOKE',
    );
    assert.deepEqual(changedThenRejected.revoked, ['RELEASE', 'STOP']);
  });

  await fixture(async ({ script, options }) => {
    const configDir = path.join(options.userHome, '.codex');
    await mkdir(configDir);
    const config = path.join(configDir, 'config.toml');
    await writeFile(config, 'FAKE_BEFORE');
    await writeFile(
      script,
      `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(config)}, 'FAKE_AFTER');`,
    );
    const provider = fakeProvider({ revokeError: new Error('FAKE_REVOKE_DETAIL') });
    const launcher = createSyntheticFixtureLauncher({ script, profile: options.profile });
    await assert.rejects(
      runSyntheticBrokeredLaunch({ ...options, provider, launcher }),
      (error) => error.message === 'STOP_DEFAULT_OR_PROJECT_DRIFT',
    );
    assert.deepEqual(provider.revoked, ['STOP']);
  });
});
