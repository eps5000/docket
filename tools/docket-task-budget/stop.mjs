/** One exact, supervised Dispatch. Orca performs the host action; Docket retains the worktree. */
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { verifiedCustody } from '../docket-sync/sources/orca-audit.mjs';
import { orcaExecutable } from '../docket-sync/sources/orca-presence.mjs';
import { createDocket, hostKeyPath } from '../docket-sync/lib/docket.mjs';

const RUN = /^run_[A-Za-z0-9_-]{1,96}$/;
const DISPATCH = /^ctx_[A-Za-z0-9_-]{1,96}$/;
const DOCUMENT_VERSION = /^dv_[A-Za-z0-9_-]+$/;
const hold = (reason) => ({ state: 'hold', reason, next_actor: 'producer' });
const sampleKey = (sample) =>
  sample &&
  JSON.stringify([
    sample.status,
    sample.observed_at,
    sample.turns,
    sample.fresh_input,
    sample.cached_input,
    sample.output,
    sample.collection_lag_ms,
  ]);
const same = (a, b) =>
  a?.run_id === b?.run_id &&
  a?.item_id === b?.item_id &&
  a?.dispatch_id === b?.dispatch_id &&
  a?.path === b?.path &&
  a?.contract_document_version_id === b?.contract_document_version_id &&
  sampleKey(a?.sample) === sampleKey(b?.sample) &&
  a?.state === b?.state;
const liveCustody = (target, worker) =>
  verifiedCustody(target, worker) &&
  worker.dispatch?.hostScope?.kind === 'local' &&
  worker.dispatch?.completedAt === null &&
  worker.projection?.host?.kind === 'local' &&
  worker.projection?.liveness?.verdict === 'live' &&
  worker.observation?.status === 'live' &&
  worker.observation?.exactWorker === true &&
  worker.observation?.addressable === true;

export async function runBudgetStop(runId, ports) {
  if (!RUN.test(runId)) return hold('invalid_run');
  let target;
  try {
    target = await ports.readBudget(runId);
  } catch {
    return hold('docket_unavailable');
  }
  if (target?.state === 'stopped')
    return { state: 'stopped', replayed: true, next_actor: 'producer' };
  if (target?.state === 'within_budget' || target?.state === 'warning') return target;
  if (target?.state !== 'stop')
    return hold(target?.state === 'ended' ? 'run_ended' : 'usage_unknown_or_below');
  if (
    target.sample?.status !== 'complete' ||
    target.sample.turns < 1 ||
    typeof target.sample.observed_at !== 'string' ||
    !Number.isFinite(Date.parse(target.sample.observed_at)) ||
    ![
      target.sample.turns,
      target.sample.fresh_input,
      target.sample.cached_input,
      target.sample.output,
      target.sample.source_age_ms,
      target.sample.collection_lag_ms,
    ].every((value) => Number.isSafeInteger(value) && value >= 0)
  )
    return hold('usage_unknown');
  if (
    target.run_id !== runId ||
    !DISPATCH.test(target.dispatch_id ?? '') ||
    !DOCUMENT_VERSION.test(target.contract_document_version_id ?? '') ||
    typeof target.path !== 'string' ||
    !target.path
  )
    return hold('custody_unknown');
  let worker;
  try {
    worker = await ports.workerShow(target.dispatch_id);
  } catch {
    return hold('orca_unavailable');
  }
  if (!liveCustody(target, worker)) return hold('custody_unknown');
  // Re-read both authorities immediately before the irreversible fence.
  let fresh;
  try {
    fresh = await ports.readBudget(runId);
    worker = await ports.workerShow(target.dispatch_id);
  } catch {
    return hold('pre_stop_read_unavailable');
  }
  if (!same(target, fresh) || !liveCustody(fresh, worker)) return hold('pre_stop_changed');
  const began = ports.clock?.() ?? performance.now();
  let receipt;
  try {
    receipt = await ports.workerStop(target.dispatch_id);
  } catch {
    return hold('stop_unknown');
  }
  if (receipt?.processAction !== 'closed_agent_terminal') return hold('stop_unverified');
  try {
    worker = await ports.workerShow(target.dispatch_id);
  } catch {
    return hold('post_stop_read_unavailable');
  }
  if (
    !verifiedCustody(target, worker) ||
    !['completed', 'failed'].includes(worker.dispatch?.status) ||
    !['succeeded', 'failed'].includes(worker.worker?.state)
  )
    return hold('stop_unverified');
  const stopLatencyMs = Math.max(0, Math.round((ports.clock?.() ?? performance.now()) - began));
  try {
    fresh = await ports.readBudget(runId);
  } catch {
    return hold('docket_after_stop_unavailable');
  }
  if (fresh?.state === 'stopped')
    return { state: 'stopped', replayed: true, next_actor: 'producer' };
  if (!same(target, fresh)) return hold('docket_after_stop_changed');
  try {
    return await ports.recordStop(runId, {
      dispatch_id: target.dispatch_id,
      contract_document_version_id: target.contract_document_version_id,
      observed_at: target.sample.observed_at,
      stop_request_id: `budget-stop-${runId}`,
      stop_latency_ms: stopLatencyMs,
    });
  } catch {
    return hold('handoff_write_unknown');
  }
}

function orcaCall(exe, args) {
  return new Promise((resolveCall, reject) =>
    execFile(
      exe,
      args,
      {
        shell: false,
        windowsHide: true,
        timeout: 20_000,
        maxBuffer: 2 * 1024 * 1024,
        env: Object.fromEntries(
          Object.entries(process.env).filter(([key]) => !/^ORCA_/i.test(key)),
        ),
      },
      (error, stdout) => {
        try {
          const parsed = JSON.parse(stdout);
          if (error || !parsed.ok) reject(Error('orca_unavailable'));
          else resolveCall(parsed.result);
        } catch {
          reject(Error('orca_unavailable'));
        }
      },
    ),
  );
}

async function main() {
  const runId = process.argv[2];
  const exe = orcaExecutable();
  if (!exe || !RUN.test(runId ?? '')) {
    process.stderr.write('Usage: node tools/docket-task-budget/stop.mjs run_...\n');
    process.exitCode = 2;
    return;
  }
  const baseUrl = (process.env.DOCKET_BASE_URL ?? 'http://127.0.0.1:7420').replace(/\/+$/, '');
  const targetUrl = new URL(baseUrl);
  if (
    targetUrl.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(targetUrl.hostname) ||
    targetUrl.username ||
    targetUrl.password ||
    targetUrl.pathname !== '/' ||
    targetUrl.search ||
    targetUrl.hash
  ) {
    process.stderr.write('budget_stop_requires_local_docket\n');
    process.exitCode = 2;
    return;
  }
  const docket = createDocket({ baseUrl });
  const host = async (path, body) => {
    const keyFile = hostKeyPath();
    if (!keyFile) throw Error('host_capability_absent');
    const key = (await readFile(keyFile, 'utf8')).trim();
    if (key.length < 32) throw Error('host_capability_invalid');
    const response = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'x-docket-host-capability': key,
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw Error('docket_stop_refused');
    return response.json();
  };
  const result = await runBudgetStop(runId, {
    readBudget: (id) => docket.reader().get(`/api/runs/${id}/task-budget`, { host: true }),
    workerShow: (id) =>
      orcaCall(exe, ['orchestration', 'worker-show', '--dispatch', id, '--full', '--json']),
    workerStop: (id) =>
      orcaCall(exe, ['orchestration', 'worker-stop', '--dispatch', id, '--full', '--json']),
    recordStop: (id, body) => host(`/api/runs/${id}/budget-stop`, body),
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (result.state === 'hold') process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  main().catch(() => {
    process.stderr.write('budget_stop_unavailable\n');
    process.exitCode = 1;
  });
