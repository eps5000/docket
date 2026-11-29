import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import {
  PILOT_MCP_URL,
  assessDisposable,
  assertNoDrift,
  fixtureEnvironment,
  hashOnlySnapshot,
  runFakeClient,
  validateRoute,
} from './auth-route.mjs';

const PILOT_TASK = 'DKT-10';
const PILOT_SCOPE = 'docket:sample:pilot';
const MAX_LEASE_MS = 5 * 60 * 1000;
const syntheticLaunchers = new WeakMap();
const STOP_CODES = new Set([
  'STOP_SURFACE_UNKNOWN',
  'STOP_DISPOSABLE_MCP_ROUTE',
  'STOP_PROFILE_NOT_ABSOLUTE',
  'STOP_PROFILE_ABSENT',
  'STOP_PROFILE_UNSAFE',
  'STOP_PROFILE_OVERLAP',
  'STOP_RESOURCE_PROVENANCE',
  'STOP_RESOURCE_UNKNOWN',
  'STOP_RESOURCE_IDENTITY',
  'STOP_RESOURCE_ROUTE',
  'STOP_RESOURCE_OWNERSHIP',
  'STOP_TASK_PROFILE_DIRECTORY',
  'STOP_FAKE_SCRIPT_PATH',
  'STOP_HASH_TARGET_CHANGED',
  'STOP_DEFAULT_OR_PROJECT_DRIFT',
  'STOP_FAKE_LEASE_INVALID',
  'STOP_FAKE_LEASE_EXPIRED',
  'STOP_FAKE_CLIENT_EXIT',
  'STOP_DISPATCH_BINDING',
  'STOP_SYNTHETIC_LAUNCHER',
  'STOP_SYNTHETIC_LAUNCH',
  'STOP_SYNTHETIC_ABORT',
]);

function keyName(surface) {
  if (surface === 'codex' || surface === 'orca-codex') return 'CODEX_API_KEY';
  if (surface === 'claude' || surface === 'orca-claude') return 'ANTHROPIC_API_KEY';
  throw new Error('STOP_SURFACE_UNKNOWN');
}

function syntheticBinding(value) {
  return typeof value === 'string' && /^FAKE_[A-Z0-9_]{1,80}$/.test(value);
}

function stop(error) {
  if (error instanceof Error && STOP_CODES.has(error.message)) return new Error(error.message);
  return new Error('STOP_FAKE_BROKER_ERROR');
}

async function assertTaskDirectories(profile, env) {
  const realProfile = await realpath(profile);
  for (const directory of [
    env.HOME,
    env.APPDATA,
    env.LOCALAPPDATA,
    env.TMP,
    env.CODEX_HOME,
    env.CLAUDE_CONFIG_DIR,
    path.join(profile, 'fixture'),
  ]) {
    const stat = await lstat(directory).catch(() => null);
    if (!stat?.isDirectory() || stat.isSymbolicLink())
      throw new Error('STOP_TASK_PROFILE_DIRECTORY');
    const realDirectory = await realpath(directory);
    const relative = path.relative(realProfile, realDirectory);
    if (
      relative === '' ||
      relative === '..' ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      throw new Error('STOP_TASK_PROFILE_DIRECTORY');
    }
  }
}

async function assertFakeScript(script, profile) {
  if (typeof script !== 'string' || !path.isAbsolute(script))
    throw new Error('STOP_FAKE_SCRIPT_PATH');
  const expected = path.join(profile, 'fixture', 'fake-client.mjs');
  const stat = await lstat(script).catch(() => null);
  if (!stat?.isFile() || stat.isSymbolicLink()) throw new Error('STOP_FAKE_SCRIPT_PATH');
  if ((await realpath(script)) !== (await realpath(expected)))
    throw new Error('STOP_FAKE_SCRIPT_PATH');
}

function snapshotFakeLease(lease, revocation) {
  try {
    revocation.fn = lease?.revoke;
  } catch {
    throw new Error('STOP_FAKE_LEASE_INVALID');
  }
  try {
    return Object.freeze({
      kind: lease?.kind,
      taskId: lease?.taskId,
      surface: lease?.surface,
      scope: lease?.scope,
      mcpUrl: lease?.mcpUrl,
      keyName: lease?.keyName,
      accountBinding: lease?.accountBinding,
      billingBinding: lease?.billingBinding,
      dispatchId: lease?.dispatchId,
      leastPrivilege: lease?.leastPrivilege,
      revocable: lease?.revocable,
      issuedAtMs: lease?.issuedAtMs,
      expiresAtMs: lease?.expiresAtMs,
      fakeKey: lease?.fakeKey,
      revoke: revocation.fn,
    });
  } catch {
    throw new Error('STOP_FAKE_LEASE_INVALID');
  }
}

function assertFakeLease(lease, request, nowMs) {
  if (
    lease.kind !== 'fake' ||
    lease.taskId !== PILOT_TASK ||
    lease.surface !== request.surface ||
    lease.scope !== PILOT_SCOPE ||
    lease.mcpUrl !== PILOT_MCP_URL ||
    lease.keyName !== keyName(request.surface) ||
    lease.accountBinding !== request.accountBinding ||
    lease.billingBinding !== request.billingBinding ||
    lease.leastPrivilege !== true ||
    lease.revocable !== true ||
    !Number.isSafeInteger(lease.issuedAtMs) ||
    !Number.isSafeInteger(lease.expiresAtMs) ||
    lease.issuedAtMs !== nowMs ||
    lease.expiresAtMs <= nowMs ||
    lease.expiresAtMs - nowMs > MAX_LEASE_MS ||
    typeof lease.fakeKey !== 'string' ||
    !/^FAKE_DKT35_[A-Za-z0-9_-]{8,100}$/.test(lease.fakeKey) ||
    typeof lease.revoke !== 'function'
  ) {
    throw new Error('STOP_FAKE_LEASE_INVALID');
  }
}

/**
 * Synthetic contract probe only. A real provider and client command cannot be passed here.
 * The fake key is scoped to a Node fixture process and never returned or logged.
 */
export async function runFakeBrokeredPilot({
  provider,
  surface,
  profile,
  projectRoot,
  userHome,
  mcpUrl,
  manifest,
  script,
  accountBinding,
  billingBinding,
  parentEnv = process.env,
  clock = Date.now,
}) {
  let providerKind;
  let issue;
  try {
    providerKind = provider?.kind;
    issue = provider?.issue;
  } catch {
    throw new Error('STOP_BROKER_UNAVAILABLE');
  }
  if (providerKind !== 'fake' || typeof issue !== 'function')
    throw new Error('STOP_BROKER_UNAVAILABLE');
  if (!syntheticBinding(accountBinding) || !syntheticBinding(billingBinding))
    throw new Error('STOP_BINDING_UNREVIEWED');
  if (typeof clock !== 'function') throw new Error('STOP_CLOCK_UNKNOWN');
  let nowMs;
  try {
    nowMs = clock();
  } catch {
    throw new Error('STOP_CLOCK_UNKNOWN');
  }
  if (!Number.isSafeInteger(nowMs) || nowMs <= 0) throw new Error('STOP_CLOCK_UNKNOWN');
  let route;
  let resource;
  let env;
  let before;
  try {
    route = await validateRoute({ surface, profile, projectRoot, userHome, mcpUrl });
    if (manifest?.kind !== 'fake') throw new Error('STOP_RESOURCE_PROVENANCE');
    resource = assessDisposable(manifest);
    env = fixtureEnvironment({ surface, profile, mcpUrl, parentEnv });
    await assertTaskDirectories(profile, env);
    await assertFakeScript(script, profile);
    before = await hashOnlySnapshot({ userHome, projectRoot });
  } catch (error) {
    throw stop(error);
  }
  const request = Object.freeze({
    taskId: PILOT_TASK,
    surface,
    scope: PILOT_SCOPE,
    mcpUrl: PILOT_MCP_URL,
    accountBinding,
    billingBinding,
    nowMs,
  });

  let lease;
  let leaseSnapshot;
  const revocation = { fn: undefined };
  let failure;
  try {
    try {
      lease = await issue.call(provider, request);
    } catch {
      // Provider errors are untrusted, including errors that mimic local STOP codes.
      throw new Error('STOP_FAKE_BROKER_ERROR');
    }
    leaseSnapshot = snapshotFakeLease(lease, revocation);
    assertFakeLease(leaseSnapshot, request, nowMs);
    env[leaseSnapshot.keyName] = leaseSnapshot.fakeKey;
    const code = await runFakeClient({ script, env });
    if (code !== 0) throw new Error('STOP_FAKE_CLIENT_EXIT');
    const afterMs = clock();
    if (!Number.isSafeInteger(afterMs) || afterMs < nowMs || afterMs >= leaseSnapshot.expiresAtMs)
      throw new Error('STOP_FAKE_LEASE_EXPIRED');
  } catch (error) {
    failure = stop(error);
  }

  try {
    assertNoDrift(before, await hashOnlySnapshot({ userHome, projectRoot }));
  } catch (error) {
    failure ??= stop(error);
  }
  try {
    if (typeof revocation.fn === 'function') {
      await revocation.fn.call(lease, failure ? 'STOP' : 'RELEASE');
    }
  } catch {
    failure ??= new Error('STOP_FAKE_LEASE_REVOKE');
  }
  if (failure) throw failure;
  return {
    decision: 'FAKE_ONLY',
    surface: route.surface,
    resource_assessment: resource.decision,
    fake_child_invoked: true,
    real_client_invoked: false,
    // Completion of a provider callback does not prove that a lease was revoked.
    revoke_call_completed: true,
  };
}

function assertSyntheticDispatch(surface, binding) {
  const orca = surface === 'orca-codex' || surface === 'orca-claude';
  if (!orca) {
    if (binding !== null) throw new Error('STOP_DISPATCH_BINDING');
    return null;
  }
  let kind;
  let taskId;
  let boundSurface;
  let dispatchId;
  let terminalId;
  try {
    kind = binding?.kind;
    taskId = binding?.taskId;
    boundSurface = binding?.surface;
    dispatchId = binding?.dispatchId;
    terminalId = binding?.terminalId;
  } catch {
    throw new Error('STOP_DISPATCH_BINDING');
  }
  if (
    kind !== 'synthetic' ||
    taskId !== PILOT_TASK ||
    boundSurface !== surface ||
    typeof dispatchId !== 'string' ||
    !/^ctx_[A-Za-z0-9_-]{1,96}$/.test(dispatchId) ||
    typeof terminalId !== 'string' ||
    !/^FAKE_TERMINAL_[A-Za-z0-9_-]{1,80}$/.test(terminalId)
  ) {
    throw new Error('STOP_DISPATCH_BINDING');
  }
  return Object.freeze({ dispatchId, terminalId });
}

/**
 * The only launcher this module accepts for its additive pilot seam. It invokes
 * an exact task-profile Node fixture, never a native Codex, Claude or Orca CLI.
 */
export function createSyntheticFixtureLauncher({ script, profile }) {
  const launcher = Object.freeze({
    kind: 'synthetic',
    async launch({ env, dispatch }) {
      await assertFakeScript(script, profile);
      const exitCode = await runFakeClient({ script, env });
      return Object.freeze({ exitCode, dispatchId: dispatch?.dispatchId ?? null });
    },
  });
  syntheticLaunchers.set(launcher, Object.freeze({ script, profile }));
  return launcher;
}

/**
 * Source-only provider/launcher integration. The branded launcher and FAKE key
 * format make native client or real credential startup unavailable by design.
 * Caller-supplied Dispatch fields are matched, not independently attested.
 */
export async function runSyntheticBrokeredLaunch({
  provider,
  launcher,
  surface,
  profile,
  projectRoot,
  userHome,
  mcpUrl,
  manifest,
  dispatchBinding = null,
  accountBinding,
  billingBinding,
  parentEnv = process.env,
  clock = Date.now,
  signal,
}) {
  let issue;
  try {
    if (provider?.kind === 'fake') issue = provider.issue;
  } catch {
    throw new Error('STOP_BROKER_UNAVAILABLE');
  }
  if (typeof issue !== 'function') throw new Error('STOP_BROKER_UNAVAILABLE');
  const fixture = syntheticLaunchers.get(launcher);
  if (!fixture) throw new Error('STOP_SYNTHETIC_LAUNCHER');
  if (!syntheticBinding(accountBinding) || !syntheticBinding(billingBinding))
    throw new Error('STOP_BINDING_UNREVIEWED');
  if (signal !== undefined && !(signal instanceof AbortSignal))
    throw new Error('STOP_SYNTHETIC_ABORT');
  if (signal?.aborted) throw new Error('STOP_SYNTHETIC_ABORT');
  if (typeof clock !== 'function') throw new Error('STOP_CLOCK_UNKNOWN');
  let nowMs;
  try {
    nowMs = clock();
  } catch {
    throw new Error('STOP_CLOCK_UNKNOWN');
  }
  if (!Number.isSafeInteger(nowMs) || nowMs <= 0) throw new Error('STOP_CLOCK_UNKNOWN');

  let route;
  let resource;
  let env;
  let before;
  let dispatch;
  try {
    route = await validateRoute({ surface, profile, projectRoot, userHome, mcpUrl });
    dispatch = assertSyntheticDispatch(surface, dispatchBinding);
    if (manifest?.kind !== 'fake') throw new Error('STOP_RESOURCE_PROVENANCE');
    resource = assessDisposable(manifest);
    env = fixtureEnvironment({ surface, profile, mcpUrl, parentEnv });
    await assertTaskDirectories(profile, env);
    if (fixture.profile !== profile) throw new Error('STOP_SYNTHETIC_LAUNCHER');
    await assertFakeScript(fixture.script, profile);
    before = await hashOnlySnapshot({ userHome, projectRoot });
  } catch (error) {
    throw stop(error);
  }

  const request = Object.freeze({
    taskId: PILOT_TASK,
    surface,
    scope: PILOT_SCOPE,
    mcpUrl: PILOT_MCP_URL,
    accountBinding,
    billingBinding,
    dispatchId: dispatch?.dispatchId ?? null,
    nowMs,
  });
  let lease;
  let leaseSnapshot;
  const revocation = { fn: undefined };
  let failure;
  let launched = false;
  let credentialName;
  try {
    if (signal?.aborted) throw new Error('STOP_SYNTHETIC_ABORT');
    try {
      lease = await issue.call(provider, request);
    } catch {
      throw new Error('STOP_FAKE_BROKER_ERROR');
    }
    leaseSnapshot = snapshotFakeLease(lease, revocation);
    assertFakeLease(leaseSnapshot, request, nowMs);
    if (leaseSnapshot.dispatchId !== request.dispatchId) throw new Error('STOP_FAKE_LEASE_INVALID');
    if (signal?.aborted) throw new Error('STOP_SYNTHETIC_ABORT');
    const credential = leaseSnapshot.fakeKey;
    credentialName = keyName(surface);
    env[credentialName] = credential;
    if (dispatch) {
      env.DOCKET_DISPATCH_ID = dispatch.dispatchId;
      env.DOCKET_TASK_ID = PILOT_TASK;
    }
    const beforeLaunchMs = clock();
    if (
      !Number.isSafeInteger(beforeLaunchMs) ||
      beforeLaunchMs < nowMs ||
      beforeLaunchMs >= leaseSnapshot.expiresAtMs
    )
      throw new Error('STOP_FAKE_LEASE_EXPIRED');
    let launch;
    try {
      launched = true;
      launch = await launcher.launch({ env, dispatch });
    } catch {
      throw new Error('STOP_SYNTHETIC_LAUNCH');
    }
    if (launch?.exitCode !== 0 || launch.dispatchId !== request.dispatchId)
      throw new Error('STOP_SYNTHETIC_LAUNCH');
    const afterMs = clock();
    if (!Number.isSafeInteger(afterMs) || afterMs < nowMs || afterMs >= leaseSnapshot.expiresAtMs)
      throw new Error('STOP_FAKE_LEASE_EXPIRED');
    if (signal?.aborted) throw new Error('STOP_SYNTHETIC_ABORT');
  } catch (error) {
    failure ??= stop(error);
  } finally {
    // Do not retain even a synthetic key in the mutable environment after launch.
    if (credentialName) delete env[credentialName];
  }

  try {
    assertNoDrift(before, await hashOnlySnapshot({ userHome, projectRoot }));
  } catch (error) {
    failure ??= stop(error);
  }
  const releaseAttempted = !failure;
  let releaseRejected = false;
  try {
    if (typeof revocation.fn === 'function')
      await revocation.fn.call(lease, releaseAttempted ? 'RELEASE' : 'STOP');
  } catch {
    releaseRejected = releaseAttempted;
    failure ??= new Error('STOP_FAKE_LEASE_REVOKE');
  }
  let postRevokeDrift = false;
  try {
    assertNoDrift(before, await hashOnlySnapshot({ userHome, projectRoot }));
  } catch (error) {
    postRevokeDrift = true;
    failure ??= stop(error);
  }
  if (releaseAttempted && (releaseRejected || postRevokeDrift)) {
    try {
      if (typeof revocation.fn === 'function') await revocation.fn.call(lease, 'STOP');
    } catch {
      failure ??= new Error('STOP_FAKE_LEASE_REVOKE');
    }
  }
  if (failure) throw failure;
  return {
    decision: 'SYNTHETIC_ONLY',
    surface: route.surface,
    resource_assessment: resource.decision,
    fake_child_invoked: launched,
    real_client_invoked: false,
    synthetic_dispatch_matched: dispatch !== null,
    revoke_call_completed: true,
  };
}
