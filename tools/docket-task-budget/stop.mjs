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
  a?.orca_run_id === b?.orca_run_id &&
  a?.orca_task_id === b?.orca_task_id &&
  a?.orca_session_id === b?.orca_session_id &&
  a?.path === b?.path &&
  a?.contract_document_version_id === b?.contract_document_version_id &&
  sampleKey(a?.sample) === sampleKey(b?.sample) &&
  a?.state === b?.state;
const noOwnedHelpers = (worker) =>
  Array.isArray(worker.worker?.residualResources) &&
  worker.worker.residualResources.every(
    (resource) =>
      resource?.kind !== 'helper' &&
      !(resource?.kind === 'terminal' && resource?.role === 'helper'),
  ) &&
  (worker.worker?.helpers === undefined ||
    (Array.isArray(worker.worker.helpers) && worker.worker.helpers.length === 0));
const exactOrcaIdentity = (target, worker) =>
  worker.dispatch?.runId === target.orca_run_id &&
  worker.dispatch?.taskId === target.orca_task_id &&
  worker.dispatch?.processIncarnation === target.orca_session_id &&
  worker.projection?.runId === target.orca_run_id &&
  worker.projection?.taskId === target.orca_task_id &&
  worker.projection?.role === 'worker' &&
  worker.terminalResource?.endpointIncarnation === target.orca_session_id &&
  worker.terminalResource?.ownerDispatchId === target.dispatch_id &&
  worker.terminalResource?.terminalHandle === worker.dispatch?.assigneeHandle;
const liveCustody = (target, worker) =>
  verifiedCustody(target, worker) &&
  exactOrcaIdentity(target, worker) &&
  DISPATCH.test(worker.dispatch?.creatorDispatchId ?? '') &&
  /^task_[A-Za-z0-9_-]{1,96}$/.test(worker.projection?.parent?.taskId ?? '') &&
  worker.projection.parent.taskId !== target.orca_task_id &&
  noOwnedHelpers(worker) &&
  worker.dispatch?.hostScope?.kind === 'local' &&
  worker.dispatch?.completedAt === null &&
  worker.projection?.host?.kind === 'local' &&
  worker.projection?.liveness?.verdict === 'live' &&
  worker.observation?.status === 'live' &&
  worker.observation?.exactWorker === true &&
  worker.observation?.addressable === true;
/** Orca's own task tree, not the Docket run's agent-supplied orchestrator fields. */
const namedLeafTask = (target, worker, tree) => {
  if (
    tree?.runId !== target.orca_run_id ||
    tree.legacyReadOnly !== false ||
    !Number.isSafeInteger(tree.count) ||
    tree.count < 2 ||
    !Array.isArray(tree.tasks) ||
    tree.tasks.length !== tree.count ||
    new Set(tree.tasks.map((task) => task.id)).size !== tree.count
  )
    return false;
  const task = tree.tasks.find((row) => row.id === target.orca_task_id);
  const parent = tree.tasks.find((row) => row.id === task?.parent_id);
  return (
    !!task &&
    !!parent &&
    task.run_id === target.orca_run_id &&
    task.dispatch_id === target.dispatch_id &&
    task.assignee_handle === worker.dispatch?.assigneeHandle &&
    task.parent_id === worker.projection?.parent?.taskId &&
    task.status === 'dispatched' &&
    (task.task_title === `Implement ${target.item_id}` ||
      task.task_title === `Implement Docket ticket ${target.item_id}`) &&
    parent.run_id === target.orca_run_id &&
    parent.dispatch_id === worker.dispatch?.creatorDispatchId &&
    tree.tasks.every((row) => row.parent_id !== task.id)
  );
};
const custodyRow = (row) => [
  row.dispatchId,
  row.taskId,
  row.runId,
  row.workerState,
  row.dispatchStatus,
  row.agentTerminalHandle,
  row.terminalState,
  row.resource?.id,
  row.resource?.ownershipState,
  row.resource?.releaseState,
  row.resource?.terminalHandle,
  row.resource?.worktreeId,
  row.resource?.endpointIncarnation,
  row.resource?.originDispatchId,
  row.resource?.ownerDispatchId,
  row.projection?.role,
  row.projection?.parent?.taskId,
  row.projection?.workspace?.id,
  row.projection?.stage?.worker,
  row.projection?.stage?.dispatch,
  row.projection?.resource?.state,
];
const inventoryKey = (inventory) =>
  JSON.stringify(
    inventory.workers.map(custodyRow).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  );
const collateralAfterStop = (planned, observed, ownId) => {
  if (observed?.complete !== true || observed.scope !== 'all' || !Array.isArray(observed.workers))
    return hold('post_stop_inventory_unknown');
  const before = new Map(planned.workers.map((row) => [row.dispatchId, row]));
  const after = new Map(observed.workers.map((row) => [row.dispatchId, row]));
  if (before.size !== planned.workers.length || after.size !== observed.workers.length)
    return hold('post_stop_inventory_unknown');
  const unexpected = [...after.keys()].filter((id) => !before.has(id));
  const missing = [...before.keys()].filter((id) => !after.has(id));
  const changed = [...before.keys()].filter(
    (id) =>
      id !== ownId &&
      after.has(id) &&
      JSON.stringify(custodyRow(before.get(id))) !== JSON.stringify(custodyRow(after.get(id))),
  );
  const selfBefore = before.get(ownId);
  const selfAfter = after.get(ownId);
  if (
    selfBefore &&
    selfAfter &&
    (selfBefore.taskId !== selfAfter.taskId ||
      selfBefore.runId !== selfAfter.runId ||
      selfBefore.agentTerminalHandle !== selfAfter.agentTerminalHandle ||
      selfBefore.terminalState !== selfAfter.terminalState ||
      selfBefore.resource?.id !== selfAfter.resource?.id ||
      selfBefore.resource?.ownershipState !== selfAfter.resource?.ownershipState ||
      selfBefore.resource?.releaseState !== selfAfter.resource?.releaseState ||
      selfBefore.resource?.worktreeId !== selfAfter.resource?.worktreeId ||
      selfBefore.resource?.endpointIncarnation !== selfAfter.resource?.endpointIncarnation ||
      selfBefore.projection?.workspace?.id !== selfAfter.projection?.workspace?.id ||
      selfAfter.terminalState === 'released')
  )
    changed.push(ownId);
  if (!selfAfter) missing.push(ownId);
  if (!unexpected.length && !missing.length && !changed.length) return null;
  return {
    ...hold('collateral_stop'),
    evidence: {
      unexpected_dispatches: unexpected.slice(0, 20),
      missing_dispatches: [...new Set(missing)].slice(0, 20),
      changed_dispatches: changed.slice(0, 20),
      planned_count: planned.workers.length,
      observed_count: observed.workers.length,
      truncated: Math.max(unexpected.length, missing.length, changed.length) > 20,
    },
  };
};
const isolatedDispatch = (worker, inventory) => {
  if (
    inventory?.complete !== true ||
    inventory.scope !== 'all' ||
    !Array.isArray(inventory.workers)
  )
    return false;
  const ownId = worker.dispatch?.id;
  const ownTask = worker.dispatch?.taskId;
  const ownWorktree = worker.worker?.worktreeId;
  if (!ownId || !ownTask || !ownWorktree) return false;
  const self = inventory.workers.filter((row) => row.dispatchId === ownId);
  if (
    self.length !== 1 ||
    self[0].taskId !== ownTask ||
    self[0].resource?.worktreeId !== ownWorktree ||
    self[0].agentTerminalHandle !== worker.dispatch?.assigneeHandle
  )
    return false;
  const descendants = new Set([ownTask]);
  for (let pass = 0; pass < inventory.workers.length; pass++) {
    let added = false;
    for (const row of inventory.workers) {
      if (
        row.taskId &&
        row.projection?.parent?.taskId &&
        descendants.has(row.projection.parent.taskId) &&
        !descendants.has(row.taskId)
      ) {
        descendants.add(row.taskId);
        added = true;
      }
    }
    if (!added) break;
  }
  return inventory.workers.every((row) => {
    if (row.dispatchId === ownId || row.terminalState === 'released') return true;
    return (
      row.taskId &&
      row.dispatchId &&
      row.projection?.workspace?.id &&
      !descendants.has(row.taskId) &&
      row.resource?.worktreeId !== ownWorktree &&
      row.projection.workspace.id !== ownWorktree &&
      row.agentTerminalHandle !== worker.dispatch?.assigneeHandle
    );
  });
};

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
    !RUN.test(target.orca_run_id ?? '') ||
    !/^task_[A-Za-z0-9_-]{1,96}$/.test(target.orca_task_id ?? '') ||
    typeof target.orca_session_id !== 'string' ||
    !target.orca_session_id ||
    !DOCUMENT_VERSION.test(target.contract_document_version_id ?? '') ||
    typeof target.path !== 'string' ||
    !target.path
  )
    return hold('custody_unknown');
  let worker;
  let inventory;
  let taskTree;
  try {
    worker = await ports.workerShow(target.dispatch_id);
    inventory = await ports.workerList(target.orca_run_id, true);
    taskTree = await ports.taskList(target.orca_run_id);
  } catch {
    return hold('orca_unavailable');
  }
  if (
    !liveCustody(target, worker) ||
    !isolatedDispatch(worker, inventory) ||
    !namedLeafTask(target, worker, taskTree)
  )
    return hold('custody_unknown');
  const firstInventoryKey = inventoryKey(inventory);
  // Re-read both authorities immediately before the irreversible fence.
  let fresh;
  try {
    fresh = await ports.readBudget(runId);
    worker = await ports.workerShow(target.dispatch_id);
    inventory = await ports.workerList(fresh.orca_run_id, true);
    taskTree = await ports.taskList(fresh.orca_run_id);
  } catch {
    return hold('pre_stop_read_unavailable');
  }
  if (
    !same(target, fresh) ||
    !liveCustody(fresh, worker) ||
    !isolatedDispatch(worker, inventory) ||
    !namedLeafTask(fresh, worker, taskTree) ||
    inventoryKey(inventory) !== firstInventoryKey
  )
    return hold('pre_stop_changed');
  const plannedInventory = inventory;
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
    !exactOrcaIdentity(target, worker) ||
    !['completed', 'failed'].includes(worker.dispatch?.status) ||
    !['succeeded', 'failed'].includes(worker.worker?.state)
  )
    return hold('stop_unverified');
  let postInventory;
  try {
    postInventory = await ports.workerList(target.orca_run_id, true);
  } catch {
    return hold('post_stop_inventory_unknown');
  }
  const collateral = collateralAfterStop(plannedInventory, postInventory, target.dispatch_id);
  if (collateral) return collateral;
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

/** Complete bounded inventory for one Orca Run or one global terminal state. */
async function workerPages(listPage, filters, scopeOk) {
  const workers = [];
  let cursor;
  let total = null;
  for (let pageNo = 0; pageNo < 10; pageNo++) {
    const args = ['orchestration', 'worker-list', ...filters, '--limit', '100', '--full', '--json'];
    if (cursor) args.push('--cursor', cursor);
    const page = await listPage(args);
    if (
      !scopeOk(page?.scope) ||
      !Array.isArray(page?.workers) ||
      !Number.isSafeInteger(page?.page?.total) ||
      page.page.total < 0 ||
      (total !== null && total !== page.page.total)
    )
      return null;
    total = page.page.total;
    workers.push(...page.workers);
    if (page.page.hasMore === false) return workers.length === total ? workers : null;
    cursor = page.page.nextCursor;
    if (typeof cursor !== 'string' || !cursor) return null;
  }
  return null;
}

/** The target Run's ancestry plus every nonreleased terminal across Orca Runs. */
export async function inventoryAcrossRuns(orcaRunId, listPage) {
  const uncertain = { complete: false, scope: 'unknown', workers: [] };
  if (!RUN.test(orcaRunId ?? '')) return uncertain;
  const ownRun = await workerPages(
    listPage,
    ['--run', orcaRunId],
    (scope) => scope?.run === orcaRunId,
  );
  if (!ownRun) return uncertain;
  const byDispatch = new Map(ownRun.map((row) => [row.dispatchId, row]));
  if (byDispatch.size !== ownRun.length) return uncertain;
  for (const state of ['active', 'reclaimable', 'retained', 'release_pending', 'release_unknown']) {
    const rows = await workerPages(
      listPage,
      ['--terminal-state', state],
      (scope) => scope?.source === 'all',
    );
    if (!rows || rows.some((row) => row.terminalState !== state)) return uncertain;
    for (const row of rows) {
      const prior = byDispatch.get(row.dispatchId);
      if (prior && JSON.stringify(custodyRow(prior)) !== JSON.stringify(custodyRow(row)))
        return uncertain;
      byDispatch.set(row.dispatchId, row);
    }
  }
  return { complete: true, scope: 'all', workers: [...byDispatch.values()] };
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
    workerList: (orcaRunId, acrossRuns) =>
      acrossRuns
        ? inventoryAcrossRuns(orcaRunId, (args) => orcaCall(exe, args))
        : Promise.resolve({ complete: false, scope: 'unknown', workers: [] }),
    taskList: (orcaRunId) =>
      orcaCall(exe, ['orchestration', 'task-list', '--run', orcaRunId, '--full', '--json']),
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
