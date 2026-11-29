import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  PILOT_MCP_URL,
  TASK_DIRECTORIES,
  assessDisposable,
  assessExactRelease,
  assessOrcaDispatchBinding,
  assessSyntheticCanary,
  assertNoDrift,
  authCandidates,
  changedLabels,
  fakeToolEnvironment,
  fixtureEnvironment,
  hashOnlySnapshot,
  nativeContainmentCandidate,
  preflight,
  runFakeClient,
  runGuardedFakeClient,
  validateRoute,
  validateTaskLayout,
  verifyTaskMcpConfig,
} from './auth-route.mjs';

async function fixture(run) {
  const root = await mkdtemp(path.join(tmpdir(), 'dkt34-auth-route-'));
  const userHome = path.join(root, 'user');
  const projectRoot = path.join(root, 'project');
  const profile = path.join(root, 'pilot');
  await Promise.all([mkdir(userHome), mkdir(projectRoot), mkdir(profile)]);
  try {
    await run({ root, userHome, projectRoot, profile });
  } finally {
    assert.equal(path.dirname(root), tmpdir());
    assert.match(path.basename(root), /^dkt34-auth-route-/);
    await rm(root, { recursive: true, force: true });
  }
}

test('preflight accepts only the exact disposable MCP route and isolated profile', async () => {
  await fixture(async ({ userHome, projectRoot, profile }) => {
    for (const surface of ['codex', 'claude', 'orca-codex', 'orca-claude']) {
      const route = await validateRoute({
        surface,
        profile,
        projectRoot,
        userHome,
        mcpUrl: PILOT_MCP_URL,
      });
      assert.equal(route.surface, surface);
    }
    for (const mcpUrl of ['http://127.0.0.1:7420/mcp', 'http://127.0.0.1:7421/mcp']) {
      await assert.rejects(
        validateRoute({ surface: 'codex', profile, projectRoot, userHome, mcpUrl }),
        /STOP_DISPOSABLE_MCP_ROUTE/,
      );
    }
    await assert.rejects(
      validateRoute({
        surface: 'codex',
        profile: userHome,
        projectRoot,
        userHome,
        mcpUrl: PILOT_MCP_URL,
      }),
      /STOP_PROFILE_OVERLAP/,
    );
    await assert.rejects(
      validateRoute({
        surface: 'orca-claude',
        profile: projectRoot,
        projectRoot,
        userHome,
        mcpUrl: PILOT_MCP_URL,
      }),
      /STOP_PROFILE_OVERLAP/,
    );
  });
});

test('task layout requires every precreated directory and refuses redirected descendants', async () => {
  await fixture(async ({ root, userHome, projectRoot, profile }) => {
    const route = await validateRoute({
      surface: 'codex',
      profile,
      projectRoot,
      userHome,
      mcpUrl: PILOT_MCP_URL,
    });
    const input = { route, projectRoot, userHome };
    await assert.rejects(validateTaskLayout(input), /STOP_TASK_DIRECTORY_ABSENT/);
    for (const name of TASK_DIRECTORIES) await mkdir(path.join(profile, name));
    const dirs = await validateTaskLayout(input);
    assert.equal(dirs.temp.toLowerCase(), path.join(profile, 'temp').toLowerCase());
    const stray = path.join(profile, 'stray');
    await writeFile(stray, 'FAKE_TEST_ONLY');
    await assert.rejects(validateTaskLayout(input), /STOP_TASK_PROFILE_CONTENTS/);
    await rm(stray);
    const defaultCodex = path.join(userHome, '.codex');
    await mkdir(defaultCodex);
    const defaultAuth = path.join(defaultCodex, 'auth.json');
    await writeFile(defaultAuth, 'FAKE_TEST_ONLY');
    const copiedAuth = path.join(profile, 'codex', 'auth.json');
    await copyFile(defaultAuth, copiedAuth);
    await assert.rejects(validateTaskLayout(input), /STOP_TASK_DIRECTORY_NOT_EMPTY/);
    await rm(copiedAuth);
    await rm(path.join(profile, 'temp'), { recursive: true });
    await writeFile(path.join(profile, 'temp'), 'FAKE_TEST_ONLY');
    await assert.rejects(validateTaskLayout(input), /STOP_TASK_DIRECTORY_UNSAFE/);
    await rm(path.join(profile, 'temp'));
    const outside = path.join(root, 'outside');
    await mkdir(outside);
    await symlink(
      outside,
      path.join(profile, 'temp'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    await assert.rejects(validateTaskLayout(input), /STOP_TASK_DIRECTORY_UNSAFE/);
    await assert.rejects(
      validateTaskLayout({ ...input, route: { ...route, profile: 'relative-profile' } }),
      /STOP_PROFILE_NOT_ABSOLUTE/,
    );
  });
});

test('postwrite Claude MCP verification rechecks route, task layout and exact hash', async () => {
  await fixture(async ({ userHome, projectRoot, profile }) => {
    for (const name of TASK_DIRECTORIES) await mkdir(path.join(profile, name));
    const route = await validateRoute({
      surface: 'claude',
      profile,
      projectRoot,
      userHome,
      mcpUrl: PILOT_MCP_URL,
    });
    await validateTaskLayout({ route, projectRoot, userHome });
    const policy = nativeContainmentCandidate({
      surface: 'claude',
      mcpUrl: PILOT_MCP_URL,
      profile: route.profile,
    });
    const input = { policy, route, projectRoot, userHome };
    await assert.rejects(verifyTaskMcpConfig(input), /STOP_TASK_MCP_CONFIG_MISMATCH/);
    const filename = policy.flags.at(-1);
    const canonical = JSON.stringify({ mcpServers: policy.mcpServers });
    await writeFile(filename, canonical);
    assert.equal((await verifyTaskMcpConfig(input)).decision, 'CONFIG_CANDIDATE_ONLY');
    await assert.rejects(
      validateTaskLayout({ route, projectRoot, userHome }),
      /STOP_TASK_DIRECTORY_NOT_EMPTY/,
    );
    await writeFile(filename, JSON.stringify({ mcpServers: { docket: { url: PILOT_MCP_URL } } }));
    await assert.rejects(verifyTaskMcpConfig(input), /STOP_TASK_MCP_CONFIG_MISMATCH/);
    await writeFile(filename, canonical);

    for (const name of ['.credentials.json', 'settings.json']) {
      const added = path.join(profile, 'claude', name);
      await writeFile(added, 'FAKE_TEST_ONLY');
      await assert.rejects(verifyTaskMcpConfig(input), /STOP_TASK_MCP_CONFIG_MISMATCH/);
      await rm(added);
    }
    const stray = path.join(profile, 'stray');
    await writeFile(stray, 'FAKE_TEST_ONLY');
    await assert.rejects(verifyTaskMcpConfig(input), /STOP_TASK_PROFILE_CONTENTS/);
    await rm(stray);
    const tempStray = path.join(profile, 'temp', 'stray');
    await writeFile(tempStray, 'FAKE_TEST_ONLY');
    await assert.rejects(verifyTaskMcpConfig(input), /STOP_TASK_DIRECTORY_NOT_EMPTY/);
    await rm(tempStray);

    const defaultClaude = path.join(userHome, '.claude');
    await mkdir(defaultClaude);
    await writeFile(path.join(defaultClaude, 'mcp.json'), canonical);
    await rm(path.join(profile, 'claude'), { recursive: true });
    await symlink(
      defaultClaude,
      path.join(profile, 'claude'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    await assert.rejects(verifyTaskMcpConfig(input), /STOP_TASK_DIRECTORY_UNSAFE/);
    await rm(path.join(profile, 'claude'));
    await mkdir(path.join(profile, 'claude'));
    await writeFile(filename, canonical);
    assert.equal((await verifyTaskMcpConfig(input)).decision, 'CONFIG_CANDIDATE_ONLY');

    await assert.rejects(
      verifyTaskMcpConfig({ ...input, route: { ...route, profile: projectRoot } }),
      /STOP_PROFILE_OVERLAP/,
    );
    await assert.rejects(
      verifyTaskMcpConfig({ ...input, route: { ...route, mcpUrl: 'http://127.0.0.1:7420/mcp' } }),
      /STOP_DISPOSABLE_MCP_ROUTE/,
    );
  });
});

test('snapshot emits hashes and metadata only, and detects default/project drift', async () => {
  await fixture(async ({ userHome, projectRoot }) => {
    const codex = path.join(userHome, '.codex');
    await mkdir(codex);
    const auth = path.join(codex, 'auth.json');
    const secretLikeFixture = `FAKE_TEST_ONLY_${randomUUID()}`;
    await writeFile(auth, secretLikeFixture);
    const before = await hashOnlySnapshot({ userHome, projectRoot });
    assert.equal(before.codex_auth.presence, 'file');
    assert.equal(before.codex_auth.sha256.length, 64);
    assert.equal(before.project_mcp.presence, 'absent');
    assert.equal(JSON.stringify(before).includes(secretLikeFixture), false);
    await writeFile(auth, `changed-${secretLikeFixture}`);
    const after = await hashOnlySnapshot({ userHome, projectRoot });
    assert.deepEqual(changedLabels(before, after), ['codex_auth']);
    assert.throws(
      () => assertNoDrift(before, after),
      (error) => {
        assert.equal(error.message, 'STOP_DEFAULT_OR_PROJECT_DRIFT');
        assert.deepEqual(error.changedLabels, ['codex_auth']);
        return true;
      },
    );
  });
});

test('fake child hash guard stops on default auth drift without exposing content', async () => {
  await fixture(async ({ root, userHome, projectRoot, profile }) => {
    const codex = path.join(userHome, '.codex');
    await mkdir(codex);
    const auth = path.join(codex, 'auth.json');
    await writeFile(auth, 'FAKE_BEFORE');
    const script = path.join(root, 'fake-drift.mjs');
    await writeFile(
      script,
      `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(auth)}, 'FAKE_AFTER');`,
    );
    const env = fixtureEnvironment({
      surface: 'codex',
      profile,
      mcpUrl: PILOT_MCP_URL,
      parentEnv: process.env,
    });
    await assert.rejects(
      runGuardedFakeClient({ script, env, userHome, projectRoot }),
      /STOP_DEFAULT_OR_PROJECT_DRIFT/,
    );
  });
});

test('fake child hash guard also stops on project MCP drift', async () => {
  await fixture(async ({ root, userHome, projectRoot, profile }) => {
    const projectMcp = path.join(projectRoot, '.mcp.json');
    await writeFile(projectMcp, '{"mcpServers":{}}');
    const script = path.join(root, 'fake-project-drift.mjs');
    await writeFile(
      script,
      `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(projectMcp)}, '{"changed":true}');`,
    );
    const env = fixtureEnvironment({
      surface: 'claude',
      profile,
      mcpUrl: PILOT_MCP_URL,
      parentEnv: process.env,
    });
    await assert.rejects(runGuardedFakeClient({ script, env, userHome, projectRoot }), (error) => {
      assert.equal(error.message, 'STOP_DEFAULT_OR_PROJECT_DRIFT');
      assert.deepEqual(error.changedLabels, ['project_mcp']);
      return true;
    });
  });
});

test('disposable resource assessment accepts only exact sole-use sample identity', () => {
  const pilot = {
    id: 'a'.repeat(64),
    address: '127.0.0.2:7421',
    seed: 'sample',
    health: 'healthy',
    containerName: 'dkt34-pilot',
    volume: 'dkt34-pilot-data',
    mounts: ['dkt34-pilot-data'],
    mountTarget: '/data',
  };
  const live = {
    id: 'b'.repeat(64),
    address: '127.0.0.1:7420',
    health: 'healthy',
    mounts: ['docket-data'],
  };
  const dev = {
    id: 'c'.repeat(64),
    address: '127.0.0.1:7421',
    health: 'healthy',
    mounts: ['docket-dev-data'],
  };
  assert.equal(
    assessDisposable({ pilot, live, dev, volumeUsers: [pilot.id] }).decision,
    'IDENTITY_CANDIDATE',
  );
  assert.throws(
    () => assessDisposable({ pilot, live, dev, volumeUsers: [pilot.id, live.id] }),
    /STOP_RESOURCE_OWNERSHIP/,
  );
  assert.throws(
    () =>
      assessDisposable({
        pilot: { ...pilot, address: '127.0.0.1:7420' },
        live,
        dev,
        volumeUsers: [pilot.id],
      }),
    /STOP_RESOURCE_ROUTE/,
  );
  assert.throws(
    () => assessDisposable({ pilot: { ...pilot, mounts: [] }, live, dev, volumeUsers: [pilot.id] }),
    /STOP_RESOURCE_OWNERSHIP/,
  );
  assert.throws(
    () =>
      assessDisposable({
        pilot: { ...pilot, mounts: [pilot.volume, 'docket-data'] },
        live,
        dev,
        volumeUsers: [pilot.id],
      }),
    /STOP_RESOURCE_OWNERSHIP/,
  );
  assert.throws(
    () =>
      assessDisposable({
        pilot: { ...pilot, mountTarget: '/other' },
        live,
        dev,
        volumeUsers: [pilot.id],
      }),
    /STOP_RESOURCE_OWNERSHIP/,
  );
  const captured = { pilot, live, dev, volumeUsers: [pilot.id] };
  assert.deepEqual(assessExactRelease({ captured, current: structuredClone(captured) }), {
    decision: 'RELEASE_CANDIDATE_ONLY',
    containerId: pilot.id,
    volume: pilot.volume,
  });
  assert.throws(
    () =>
      assessExactRelease({
        captured,
        current: {
          ...captured,
          pilot: { ...pilot, id: 'd'.repeat(64) },
          volumeUsers: ['d'.repeat(64)],
        },
      }),
    /STOP_RESOURCE_RELEASE_IDENTITY/,
  );
  for (const current of [
    { ...captured, live: { ...live, id: 'd'.repeat(64) } },
    { ...captured, dev: { ...dev, id: 'd'.repeat(64) } },
    { ...captured, pilot: { ...pilot, containerName: 'dkt34-replaced' } },
  ]) {
    assert.throws(
      () => assessExactRelease({ captured, current }),
      /STOP_RESOURCE_RELEASE_IDENTITY/,
    );
  }
});

test('fake process receives task-only homes and endpoint without inherited credentials', async () => {
  await fixture(async ({ root, profile }) => {
    await mkdir(path.join(profile, 'temp'));
    const output = path.join(root, 'fixture-result.json');
    const script = path.join(root, 'fake-client.mjs');
    await writeFile(
      script,
      `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(output)}, JSON.stringify({home:process.env.HOME, codex:process.env.CODEX_HOME, claude:process.env.CLAUDE_CONFIG_DIR, temp:process.env.TEMP, tmp:process.env.TMP, tmpdir:process.env.TMPDIR, xdg:process.env.XDG_CONFIG_HOME, scrub:process.env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB, mcp:process.env.DOCKET_MCP_URL, inheritedKey:'OPENAI_API_KEY' in process.env || 'ANTHROPIC_API_KEY' in process.env}));`,
    );
    const parentEnv = {
      ...process.env,
      OPENAI_API_KEY: 'FAKE_TEST_ONLY',
      ANTHROPIC_API_KEY: 'FAKE_TEST_ONLY',
      TMP: path.join(root, 'default-temp'),
      TEMP: path.join(root, 'default-temp'),
    };
    for (const surface of ['codex', 'claude', 'orca-codex', 'orca-claude']) {
      const env = fixtureEnvironment({ surface, profile, mcpUrl: PILOT_MCP_URL, parentEnv });
      assert.equal(Object.hasOwn(env, 'OPENAI_API_KEY'), false);
      assert.equal(Object.hasOwn(env, 'ANTHROPIC_API_KEY'), false);
      assert.equal(await runFakeClient({ script, env }), 0);
      const observed = JSON.parse(await readFile(output, 'utf8'));
      assert.equal(observed.home, path.join(profile, 'home'));
      assert.equal(observed.codex, path.join(profile, 'codex'));
      assert.equal(observed.claude, path.join(profile, 'claude'));
      assert.equal(observed.temp, path.join(profile, 'temp'));
      assert.equal(observed.tmp, path.join(profile, 'temp'));
      assert.equal(observed.tmpdir, path.join(profile, 'temp'));
      assert.equal(observed.xdg, path.join(profile, 'home', '.config'));
      assert.equal(observed.scrub, surface.endsWith('claude') ? '1' : undefined);
      assert.equal(observed.mcp, PILOT_MCP_URL);
      assert.equal(observed.inheritedKey, false);
    }
  });
});

test('fake tool descendants inherit injected keys by default and require explicit stripping', async () => {
  await fixture(async ({ root, profile }) => {
    const output = path.join(root, 'descendant-result.json');
    const childScript = path.join(root, 'fake-tool.mjs');
    const clientScript = path.join(root, 'fake-agent.mjs');
    await writeFile(
      childScript,
      "import { writeFileSync } from 'node:fs';\nwriteFileSync(process.env.DKT34_TEST_OUTPUT, JSON.stringify({ codex: Object.hasOwn(process.env, 'CODEX_API_KEY'), claude: Object.hasOwn(process.env, 'ANTHROPIC_API_KEY') }));",
    );
    await writeFile(
      clientScript,
      `import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fakeToolEnvironment } from ${JSON.stringify(new URL('./auth-route.mjs', import.meta.url).href)};
const observed = { clientCodex: Object.hasOwn(process.env, 'CODEX_API_KEY'), clientClaude: Object.hasOwn(process.env, 'ANTHROPIC_API_KEY') };
const childScript = ${JSON.stringify(childScript)};
const output = ${JSON.stringify(output)};
for (const [label, env] of [['inherited', process.env], ['stripped', fakeToolEnvironment(process.env)], ['hook', fakeToolEnvironment(process.env)], ['helper', fakeToolEnvironment(process.env)], ['notify', fakeToolEnvironment(process.env)], ['stdioMcp', fakeToolEnvironment(process.env)]]) {
  const result = spawnSync(process.execPath, [childScript], { env: { ...env, DKT34_TEST_OUTPUT: output }, stdio: 'ignore', windowsHide: true });
  if (result.status !== 0) process.exit(1);
  observed[label] = JSON.parse(readFileSync(output, 'utf8'));
}
writeFileSync(output, JSON.stringify(observed));`,
    );
    for (const surface of ['codex', 'claude', 'orca-codex', 'orca-claude']) {
      const env = {
        ...fixtureEnvironment({ surface, profile, mcpUrl: PILOT_MCP_URL, parentEnv: process.env }),
        CODEX_API_KEY: 'FAKE_TEST_ONLY',
        ANTHROPIC_API_KEY: 'FAKE_TEST_ONLY',
      };
      assert.equal(await runFakeClient({ script: clientScript, env }), 0);
      const observed = JSON.parse(await readFile(output, 'utf8'));
      assert.deepEqual(observed, {
        clientCodex: true,
        clientClaude: true,
        inherited: { codex: true, claude: true },
        stripped: { codex: false, claude: false },
        hook: { codex: false, claude: false },
        helper: { codex: false, claude: false },
        notify: { codex: false, claude: false },
        stdioMcp: { codex: false, claude: false },
      });
      const policy = nativeContainmentCandidate({ surface, mcpUrl: PILOT_MCP_URL, profile });
      assert.equal(policy.mcpServers.docket.url, PILOT_MCP_URL);
      if (policy.client === 'codex') {
        assert.equal(policy.shellEnvironmentPolicy.ignore_default_excludes, false);
        assert.equal(policy.shellEnvironmentPolicy.filters.CODEX_API_KEY, 'exclude');
        assert.ok(policy.gates.includes('managed-hook-notify-stdio-review'));
      } else {
        assert.equal(policy.mcpServers.docket.type, 'http');
        assert.deepEqual(policy.flags, [
          '--restricted',
          '--tools',
          '',
          '--strict-mcp-config',
          '--mcp-config',
          path.join(profile, 'claude', 'mcp.json'),
        ]);
        assert.equal(policy.environment.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB, '1');
        assert.ok(policy.gates.includes('version-at-least-2.1.251'));
      }
      const childEnv = fakeToolEnvironment(env);
      assert.equal(childEnv.TMPDIR, path.join(profile, 'temp'));
      assert.equal(childEnv.XDG_CONFIG_HOME, path.join(profile, 'home', '.config'));
      assert.equal(Object.hasOwn(childEnv, 'CLAUDE_CONFIG_DIR'), policy.client !== 'claude');
      const bounded = {
        mcpUrl: PILOT_MCP_URL,
        unfilteredChildCredential: false,
        childCredential: observed.stripped.codex || observed.stripped.claude,
        shellTool: false,
        codeTool: false,
        fileTool: false,
        extraMcp: false,
        hookCredential: observed.hook.codex || observed.hook.claude,
        helperCredential: observed.helper.codex || observed.helper.claude,
        notifyCredential: observed.notify.codex || observed.notify.claude,
        stdioMcpCredential: observed.stdioMcp.codex || observed.stdioMcp.claude,
      };
      assert.equal(observed.inherited.codex || observed.inherited.claude, true);
      assert.throws(
        () => assessSyntheticCanary({ surface, profile, policy, observed: bounded }),
        /STOP_NATIVE_CANARY/,
      );
      bounded.unfilteredChildCredential = true;
      bounded.childCredential = true;
      assert.throws(
        () => assessSyntheticCanary({ surface, profile, policy, observed: bounded }),
        /STOP_NATIVE_CANARY/,
      );
      bounded.childCredential = false;
      assert.equal(
        assessSyntheticCanary({ surface, profile, policy, observed: bounded }).decision,
        'SYNTHETIC_CANDIDATE_ONLY',
      );
      if (policy.client === 'claude') {
        assert.throws(
          () =>
            assessSyntheticCanary({
              surface,
              profile,
              policy,
              observed: { ...bounded, shellTool: true },
            }),
          /STOP_CLAUDE_TOOL_POLICY/,
        );
      }
      for (const field of [
        'hookCredential',
        'helperCredential',
        'notifyCredential',
        'stdioMcpCredential',
      ]) {
        assert.throws(
          () =>
            assessSyntheticCanary({
              surface,
              profile,
              policy,
              observed: { ...bounded, [field]: true },
            }),
          /STOP_NATIVE_SUBPROCESS_POLICY/,
        );
      }
    }
    assert.throws(
      () => fakeToolEnvironment({ DOCKET_MCP_URL: 'http://127.0.0.1:7420/mcp' }),
      /STOP_DISPOSABLE_MCP_ROUTE/,
    );
  });
});

test('Orca Dispatch canaries are synthetic only and must bind exact terminal and dispatch', () => {
  for (const surface of ['orca-codex', 'orca-claude']) {
    const expected = { dispatchId: 'ctx_fake', terminalHandle: 'term_fake' };
    const observed = { ...expected, taskEnvironmentCanary: true, toolPolicyCanary: true };
    assert.equal(
      assessOrcaDispatchBinding({ surface, expected, observed, mode: 'synthetic' }).decision,
      'SYNTHETIC_BINDING_CANDIDATE_ONLY',
    );
    assert.throws(
      () => assessOrcaDispatchBinding({ surface, expected, observed, mode: 'real' }),
      /STOP_ORCA_DISPATCH_BINDING_UNPROVEN/,
    );
    assert.throws(
      () =>
        assessOrcaDispatchBinding({
          surface,
          expected,
          observed: { ...observed, terminalHandle: 'other' },
          mode: 'synthetic',
        }),
      /STOP_ORCA_DISPATCH_BINDING_UNPROVEN/,
    );
  }
});

test('all surfaces remain STOP without an independently reviewed auth/startup source', async () => {
  await fixture(async ({ userHome, projectRoot, profile }) => {
    for (const name of TASK_DIRECTORIES) await mkdir(path.join(profile, name));
    const result = await preflight(
      ['preflight', '--surface', 'orca-claude', '--profile', profile, '--mcp-url', PILOT_MCP_URL],
      { userHome, projectRoot, env: { ANTHROPIC_API_KEY: 'FAKE_TEST_ONLY' } },
    );
    assert.equal(result.decision, 'STOP');
    assert.equal(result.client_invoked, false);
    assert.deepEqual(result.auth_candidate_names, ['ANTHROPIC_API_KEY']);
    assert.equal(JSON.stringify(result).includes('FAKE_TEST_ONLY'), false);
    assert.deepEqual(authCandidates('codex', { OPENAI_API_KEY: 'FAKE_TEST_ONLY' }), [
      'OPENAI_API_KEY',
    ]);
    assert.deepEqual(
      authCandidates('codex', {
        OPENAI_FEDERATION_RULE_ID: 'FAKE',
        OPENAI_IDENTITY_TOKEN_FILE: 'FAKE',
      }),
      ['OPENAI_IDENTITY_TOKEN_FILE', 'OPENAI_FEDERATION_RULE_ID'],
    );
    assert.deepEqual(
      authCandidates('claude', { ANTHROPIC_AUTH_TOKEN: 'FAKE', ANTHROPIC_PROFILE: 'FAKE' }),
      ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_PROFILE'],
    );
    const unreadable = {};
    Object.defineProperty(unreadable, 'ANTHROPIC_API_KEY', {
      enumerable: true,
      get() {
        throw new Error('credential value was read');
      },
    });
    assert.deepEqual(authCandidates('claude', unreadable), ['ANTHROPIC_API_KEY']);
  });
});
