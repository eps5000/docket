/** Host command decisions; entrypoints supply only read-only adapters and gated deploy. */
export const isSha = (value) => typeof value === 'string' && /^[0-9a-f]{40}$/i.test(value);
const fail = (reason) => ({ ok: false, reason });
const PREFLIGHT_HOLDS = new Set([
  'invalid_accepted_commit',
  'updater_active_or_unreadable',
  'deploy_process_active',
  'live_commit_unreadable',
  'history_unrelated_or_unreadable',
]);
export function promoteExitCode(reason) {
  if (reason === 'deploy_process_inventory_unreadable') return 25;
  if (PREFLIGHT_HOLDS.has(reason)) return 20;
  if (reason === 'deploy_exit_10') return 10;
  if (reason === 'deploy_exit_2') return 22;
  if (reason === 'deploy_exit_3') return 23;
  if (reason === 'deploy_exit_4') return 24;
  return 21;
}
export function promoteResultCategory(code) {
  return (
    {
      10: 'promote_ci_or_image_pending',
      20: 'promote_preflight_hold',
      21: 'promote_host_error_inspect_log',
      22: 'promote_held',
      23: 'promote_rolled_back',
      24: 'promote_rollback_failed_inspect_log',
      25: 'promote_process_inventory_unreadable',
    }[code] ?? `promote_exit_${Number.isInteger(code) ? code : 'signal'}`
  );
}

export function updaterIdle(state) {
  if (state === null) return true; // No owner-requested update has started.
  return (
    state &&
    state.format === 1 &&
    typeof state.id === 'string' &&
    typeof state.version === 'string' &&
    Array.isArray(state.reports) &&
    ['updated', 'held', 'rolled_back', 'rollback_failed'].includes(state.outcome)
  );
}

export async function promoteDecision(deps) {
  if (!isSha(deps.accepted) || !deps.config) return fail('invalid_accepted_commit');
  try {
    const live = await deps.readLive();
    if (!isSha(live)) return fail('live_commit_unreadable');
    const relation = await deps.compare(deps.accepted, live);
    if (relation === 'identical' || relation === 'ahead')
      return { ok: true, action: 'already_live' };
    if (relation !== 'behind') return fail('history_unrelated_or_unreadable');
    if (!updaterIdle(await deps.updaterState())) return fail('updater_active_or_unreadable');
    const running = await deps.deployProcesses();
    if (!Array.isArray(running) || running.length) return fail('deploy_process_active');
    const code = await deps.deploy(deps.accepted, deps.config);
    return code === 0 ? { ok: true, action: 'deployed' } : fail(`deploy_exit_${code}`);
  } catch (error) {
    if (error?.code === 'DEPLOY_PROCESS_UNREADABLE')
      return fail('deploy_process_inventory_unreadable');
    return fail('host_preflight_or_deploy_failed');
  }
}

export async function smokeDecision({
  accepted,
  codeRelease = true,
  request,
  resolveCommit,
  compare,
  url,
}) {
  if (!url || (codeRelease && !isSha(accepted))) return fail('invalid_accepted_commit');
  try {
    const ready = await request(new URL('/readyz', url), { signal: AbortSignal.timeout(10_000) });
    if (!ready.ok || (await ready.json()).status !== 'ready') return fail('not_ready');
    if (!codeRelease) return { ok: true, action: 'smoke_passed_no_code_release' };
    const bootstrap = await request(new URL('/api/bootstrap', url), {
      signal: AbortSignal.timeout(10_000),
    });
    if (!bootstrap.ok) return fail('bootstrap_failed');
    const version = (await bootstrap.json()).server_version;
    const short = /^.+\+g([0-9a-f]{7,40})$/i.exec(version)?.[1];
    if (!short) return fail('live_commit_unreadable');
    const live = await resolveCommit(short);
    if (!isSha(live) || !live.toLowerCase().startsWith(short.toLowerCase()))
      return fail('live_commit_unreadable');
    const relation = await compare(accepted, live);
    return relation === 'identical' || relation === 'ahead'
      ? { ok: true, action: 'smoke_passed' }
      : fail('accepted_commit_not_live');
  } catch {
    return fail('smoke_read_failed');
  }
}
