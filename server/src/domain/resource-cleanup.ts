/** Host cleanup admission, receipts and the Release resource gate (DKT-167). */
import {
  registerIdentity,
  type RegisterCleanupRecord,
  type RegisterIdentity,
  type ResourceCleanupRecord,
} from '@docket/shared';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { hostRepoPath } from './host-worktrees.js';

/**
 * DKT-753: a box or remote worktree row is Docket's own record of a runner's box; the host helper
 * never holds or cleans it, and it changes nothing in how its run is cleaned up or gated.
 */
const HOST_KINDS = "rr.kind NOT IN ('box', 'remote_worktree')";

/** The same configured capability threshold governs host auth and gate admission. */
export function hostCapabilityConfigured(key: string | null | undefined): key is string {
  return (key?.trim().length ?? 0) >= 32;
}

export interface CleanupTarget {
  run_id: string;
  item_id: string;
  dispatch_id: string | null;
  state: 'done' | 'canceled';
  /** Whether a merged PR is linked; host safety is decided by the exact git tree. */
  merged: boolean;
  path: string;
  repo_path: string;
  main_branch: string;
  closed_at: string;
  run_ended_at: string;
}

export interface RegisterCleanupTarget {
  resource_id: string;
  request_key: string;
  item_id: string;
  run_id: string;
  ticket_state: 'done' | 'canceled';
  kind: RegisterIdentity['kind'];
  state: string;
  custody: string;
  host_id: string;
  identity: RegisterIdentity | null;
  dispatch_id: string | null;
  pending_transfer_key: string | null;
  hold_at: string;
  closed_at: string;
  run_ended_at: string;
  main_branch: string;
}

/** A register resource is eligible only after its owner ticket and run end. */
export function registerCleanupTargets(db: Db): {
  targets: RegisterCleanupTarget[];
  more: boolean;
} {
  const rows = db.sqlite
    .prepare(
      `
    SELECT rr.id AS resource_id, rr.request_key, rr.item_id, rr.run_id, i.status AS ticket_state, rr.kind,
           rr.state, rr.custody, rr.host_id, rr.identity, rr.dispatch_id,
           rr.pending_transfer_key, rr.updated_at AS hold_at,
           COALESCE(i.closed_at, i.updated_at) AS closed_at,
           r.last_signal_at AS run_ended_at, p.main_branch
    FROM resource_register rr JOIN items i ON i.id = rr.item_id
    JOIN runs r ON r.id = rr.run_id JOIN projects p ON p.key = i.project_key
    WHERE i.status IN ('done', 'canceled') AND ${HOST_KINDS}
      AND r.state IN ('finished', 'failed', 'interrupted')
      AND (rr.state NOT IN ('released', 'failed') OR
           (rr.kind = 'worker' AND EXISTS (
             SELECT 1 FROM resource_register tree
             WHERE tree.run_id = rr.run_id AND tree.kind = 'worktree' AND tree.state = 'active')))
    ORDER BY CASE rr.kind WHEN 'port' THEN 0 WHEN 'worker' THEN 1
             WHEN 'process' THEN 2 WHEN 'container' THEN 3 WHEN 'temp_dir' THEN 4
             WHEN 'worktree' THEN 5 ELSE 6 END, rr.id LIMIT 501
  `,
    )
    .all() as (Omit<RegisterCleanupTarget, 'identity'> & { identity: string | null })[];
  return {
    targets: rows.slice(0, 500).map((r) => ({
      ...r,
      identity: parseRegisterIdentity(r.identity),
    })),
    more: rows.length > 500,
  };
}

function parseRegisterIdentity(raw: string | null): RegisterIdentity | null {
  try {
    return registerIdentity.safeParse(JSON.parse(raw ?? '')).data ?? null;
  } catch {
    return null;
  }
}

const dispatchOf = (raw: string | null): string | null => {
  try {
    const value = JSON.parse(raw ?? '') as { dispatch_id?: unknown };
    return typeof value.dispatch_id === 'string' &&
      /^ctx_[A-Za-z0-9_-]{1,96}$/.test(value.dispatch_id)
      ? value.dispatch_id
      : null;
  } catch {
    return null;
  }
};

const pathOf = (raw: string | null): string | null => {
  try {
    const value = JSON.parse(raw ?? '') as { path?: unknown };
    return typeof value.path === 'string' ? value.path : null;
  } catch {
    return null;
  }
};

type Candidate = {
  run_id: string;
  item_id: string;
  orchestrator: string | null;
  workspace: string | null;
  repo_path: string | null;
  main_branch: string;
  state: 'done' | 'canceled';
  merged: number;
  closed_at: string | null;
  run_ended_at: string;
};

/** All settled ticket runs need observation, including canceled and document-only work. */
export function cleanupTargets(
  db: Db,
  config: Config,
  pendingOnly = false,
): { targets: CleanupTarget[]; more: boolean } {
  const rows = db.sqlite
    .prepare(
      `
    SELECT r.id AS run_id, r.item_id, r.orchestrator, r.workspace,
           r.last_signal_at AS run_ended_at, i.status AS state,
           COALESCE(i.closed_at, i.updated_at) AS closed_at,
           p.repo_path, p.main_branch,
           (EXISTS (SELECT 1 FROM artifacts a WHERE a.item_id = i.id
                    AND a.kind = 'pr' AND lower(a.state) = 'merged')
            OR EXISTS (SELECT 1 FROM github_pr_links l JOIN github_prs pr ON pr.id = l.pr_id
                       WHERE l.item_id = i.id AND l.kind = 'primary' AND pr.state = 'merged')) AS merged
    FROM runs r JOIN items i ON i.id = r.item_id
    JOIN projects p ON p.key = i.project_key
    WHERE i.status IN ('done', 'canceled')
      AND r.state IN ('finished', 'failed', 'interrupted')
      AND (r.orchestrator IS NOT NULL OR r.workspace IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM resource_register rr WHERE rr.run_id = r.id AND ${HOST_KINDS})
    ORDER BY r.id LIMIT 5001`,
    )
    .all() as Candidate[];
  const prior =
    pendingOnly && !hostCapabilityConfigured(config.hostReceiptKey) ? cleanupDetail(db).rows : {};
  const targets: CleanupTarget[] = [];
  for (const row of rows) {
    if (prior[row.run_id]?.state === 'clean') continue;
    // Historical path and dispatch observations remain held, even if an older
    // path-based pass once reported clean or an absent folder.
    const dispatch_id = dispatchOf(row.orchestrator);
    const path = pathOf(row.workspace);
    const repo_path = row.repo_path ? hostRepoPath(config, row.repo_path) : null;
    targets.push({
      run_id: row.run_id,
      item_id: row.item_id,
      dispatch_id,
      state: row.state,
      merged: !!row.merged,
      path: path ?? '',
      repo_path: repo_path ?? '',
      main_branch: row.main_branch,
      closed_at: row.closed_at ?? '',
      run_ended_at: row.run_ended_at,
    });
  }
  return { targets: targets.slice(0, 500), more: rows.length > 5000 || targets.length > 500 };
}

export interface CleanupDetail {
  rows: Record<
    string,
    ResourceCleanupRecord & { resources: CleanupResource[]; host_verified_absence?: boolean }
  >;
  register_rows: Record<string, RegisterCleanupRecord & { host_verified_presence?: boolean }>;
}

export interface CleanupResource {
  kind: 'worker' | 'process' | 'worktree' | 'folder';
  name: string;
  state: 'released' | 'present' | 'absent' | 'unknown';
  pid?: number;
  started_at?: string;
  next: string;
}

export interface RemainingTicketResource extends Omit<CleanupResource, 'kind'> {
  item_id: string;
  run_id: string;
  kind: string;
}

/** Only the new read-only host absence proof can retire a historical run. */
export function legacyAbsentReceipt(record: ResourceCleanupRecord | undefined): boolean {
  return !!(
    record?.state === 'clean' &&
    record.actions?.includes('worktree_absent') &&
    record.actions.includes('folder_absent') &&
    record.resources.some((r) => r.kind === 'worker' && ['released', 'absent'].includes(r.state)) &&
    record.resources.some((r) => r.kind === 'process' && r.state === 'absent') &&
    record.resources.some((r) => r.kind === 'worktree' && r.state === 'absent') &&
    record.resources.some((r) => r.kind === 'folder' && r.state === 'absent') &&
    record.resources.every((r) => ['released', 'absent'].includes(r.state))
  );
}

/** A Release reads the host's last exact observations, not a guessed process or worker state. */
export function remainingTicketResources(
  db: Db,
  config: Config,
  epic: string,
): RemainingTicketResource[] {
  const capabilityConfigured = hostCapabilityConfigured(config.hostReceiptKey);
  const registered = db.sqlite
    .prepare(
      `SELECT rr.id, rr.item_id, rr.run_id, rr.kind, rr.state, rr.custody,
              rr.pending_transfer_key, rr.hold_reason
       FROM resource_register rr JOIN items i ON i.id = rr.item_id
       WHERE i.epic_id = ? AND i.type NOT IN ('Epic', 'Release') AND ${HOST_KINDS}
       ORDER BY rr.item_id, rr.run_id, rr.id`,
    )
    .all(epic) as {
    id: string;
    item_id: string;
    run_id: string;
    kind: string;
    state: string;
    custody: string;
    pending_transfer_key: string | null;
    hold_reason: string | null;
  }[];
  const managedRuns = new Set(registered.map((r) => r.run_id));
  const remaining: RemainingTicketResource[] = registered
    .filter((r) => r.state !== 'released' && r.state !== 'failed')
    .map((r) => ({
      item_id: r.item_id,
      run_id: r.run_id,
      kind: r.kind,
      name: r.id,
      state: r.state === 'active' ? 'present' : 'unknown',
      next:
        r.custody !== 'exact' || r.hold_reason
          ? 'producer triage: verify exact host custody; do not mutate the host'
          : r.pending_transfer_key
            ? 'reconcile the pending transfer with the host'
            : 'run resource-cleanup host sync; release only after fresh identity and safety checks',
    }));
  // Explicit legacy declarations are bound to an epic ticket, unlike global
  // shared-service coverage observations. They remain held until released.
  const declarations = db.sqlite
    .prepare(
      `
    SELECT rr.id, rr.kind, rr.run_id, r.item_id
    FROM run_resources rr JOIN runs r ON r.id = rr.run_id
    JOIN items i ON i.id = r.item_id
    WHERE i.epic_id = ? AND i.type NOT IN ('Epic', 'Release') AND rr.released_at IS NULL
    ORDER BY r.item_id, rr.run_id, rr.id
  `,
    )
    .all(epic) as { id: string; kind: string; run_id: string; item_id: string }[];
  remaining.push(
    ...declarations.map((r) => ({
      item_id: r.item_id,
      run_id: r.run_id,
      kind: r.kind,
      name: r.id,
      state: 'unknown' as const,
      next: 'producer triage: release the ticket declaration after verifying host state',
    })),
  );
  const records = cleanupDetail(db).rows;
  const runs = db.sqlite
    .prepare(
      `SELECT r.id AS run_id, r.item_id, r.state, r.workspace, r.orchestrator
       FROM runs r JOIN items i ON i.id = r.item_id
       WHERE i.epic_id = ? AND i.type NOT IN ('Epic', 'Release')
       ORDER BY i.id, r.id`,
    )
    .all(epic) as {
    run_id: string;
    item_id: string;
    state: string;
    workspace: string | null;
    orchestrator: string | null;
  }[];
  for (const run of runs) {
    // Managed runs use the register as their authority. Historical run claims
    // and path-based cleanup receipts must not override a released register.
    if (managedRuns.has(run.run_id)) continue;
    const record = records[run.run_id];
    if (
      record?.item_id === run.item_id &&
      (capabilityConfigured
        ? record.host_verified_absence === true && legacyAbsentReceipt(record)
        : record.state === 'clean')
    )
      continue;
    // An ended run with no recorded resource identity has nothing for the host to inspect.
    if (
      !record &&
      !run.workspace &&
      !run.orchestrator &&
      ['finished', 'failed', 'interrupted'].includes(run.state)
    )
      continue;
    const path = pathOf(run.workspace) ?? `(unknown worktree for ${run.run_id})`;
    const dispatch = dispatchOf(run.orchestrator) ?? `(unknown dispatch for ${run.run_id})`;
    const resources: CleanupResource[] =
      record?.item_id === run.item_id && record.state !== 'clean'
        ? record.resources
        : [
            {
              kind: 'worker',
              name: dispatch,
              state: 'unknown',
              next: 'run resource-cleanup host sync; verify exact custody and release or triage',
            },
            {
              kind: 'process',
              name: path,
              state: 'unknown',
              next: 'run resource-cleanup host sync; prove parentage through DKT-175 and triage unknown candidates without stopping them',
            },
            {
              kind: 'worktree',
              name: path,
              state: 'unknown',
              next: 'run resource-cleanup host sync; verify clean pushed merged state, then remove without force',
            },
            {
              kind: 'folder',
              name: path,
              state: 'unknown',
              next: 'run resource-cleanup host sync; classify contents and remove inside the configured root',
            },
          ];
    for (const resource of resources) {
      if (resource.state === 'released' || resource.state === 'absent') continue;
      remaining.push({ item_id: run.item_id, run_id: run.run_id, ...resource });
    }
  }
  return remaining;
}

/** Store explicit resource names and next actions for producer triage and DKT-169. */
export function cleanupResources(
  _target: CleanupTarget,
  record: ResourceCleanupRecord,
): CleanupResource[] {
  return record.resources.map((resource) => ({
    ...resource,
    next:
      resource.state === 'absent' || resource.state === 'released'
        ? 'verified clear'
        : resource.kind === 'worker'
          ? `verify exact custody and release, or triage dispatch candidates${record.candidates?.length ? ` ${record.candidates.join(', ')}` : ''}`
          : resource.kind === 'process'
            ? 'prove parentage through DKT-175; triage unknown candidates without stopping them'
            : resource.kind === 'worktree'
              ? 'verify clean pushed merged state, then remove without force'
              : 'classify artifact contents and remove inside the configured root',
  }));
}

const cleanupDetailCache = new WeakMap<Db, { text: string; value: CleanupDetail }>();

export function cleanupDetail(db: Db): CleanupDetail {
  const row = db.sqlite
    .prepare("SELECT detail FROM sync_sources WHERE name = 'resource-cleanup'")
    .get() as { detail: string | null } | undefined;
  const text = row?.detail ?? '';
  const cached = cleanupDetailCache.get(db);
  if (cached?.text === text) return cached.value;
  let value: CleanupDetail = { rows: {}, register_rows: {} };
  try {
    const parsed = JSON.parse(text) as CleanupDetail;
    if (parsed?.rows && typeof parsed.rows === 'object')
      value = { rows: parsed.rows, register_rows: parsed.register_rows ?? {} };
  } catch {
    // Missing or malformed helper detail is an empty observation.
  }
  cleanupDetailCache.set(db, { text, value });
  return value;
}

/** Sync results are bookkeeping only. A clean receipt needs the durable host release. */
export function currentRegisterCleanupRecord(
  db: Db,
  record: RegisterCleanupRecord,
  now: string,
): boolean {
  const resource = db.sqlite
    .prepare(
      `
    SELECT rr.item_id, rr.run_id, rr.kind, rr.state, i.status AS item_status
    FROM resource_register rr JOIN items i ON i.id = rr.item_id WHERE rr.id = ?
  `,
    )
    .get(record.key) as
    | { item_id: string; run_id: string; kind: string; state: string; item_status: string }
    | undefined;
  const age = Date.parse(now) - Date.parse(record.observed_at);
  return (
    !!resource &&
    resource.item_id === record.item_id &&
    resource.run_id === record.run_id &&
    resource.kind === record.kind &&
    ['done', 'canceled'].includes(resource.item_status) &&
    age >= -5_000 &&
    age <= 5 * 60_000 &&
    (record.state === 'clean'
      ? resource.state === 'released' && record.action === 'host_released' && !record.reason
      : resource.state !== 'released' && !!record.reason && !record.action)
  );
}

export function currentCleanupRecord(
  record: ResourceCleanupRecord,
  targets: ReadonlyMap<string, Pick<CleanupTarget, 'item_id' | 'dispatch_id' | 'path'>>,
  now: string,
): boolean {
  const target = targets.get(record.key);
  const age = Date.parse(now) - Date.parse(record.observed_at);
  const path = target?.path || '(missing worktree path)';
  const worker = record.resources.find((r) => r.kind === 'worker');
  const processes = record.resources.filter((r) => r.kind === 'process');
  const worktree = record.resources.find((r) => r.kind === 'worktree');
  const folders = record.resources.filter((r) => r.kind === 'folder');
  return (
    !!target &&
    target.item_id === record.item_id &&
    (target.dispatch_id === record.dispatch_id ||
      (target.dispatch_id === null &&
        record.resolution === 'workspace_unique' &&
        /^ctx_[A-Za-z0-9_-]{1,96}$/.test(record.dispatch_id ?? '')) ||
      (target.dispatch_id === null && record.dispatch_id === null)) &&
    age >= -5_000 &&
    age <= 5 * 60_000 &&
    worker?.name === (record.dispatch_id ?? '(unknown dispatch)') &&
    processes.length > 0 &&
    processes.every(
      (r) => r.name === path && (r.pid === undefined) === (r.started_at === undefined),
    ) &&
    worktree?.name === path &&
    folders.length > 0 &&
    folders.every(
      (r) =>
        r.name === path ||
        r.name.replaceAll('\\', '/').startsWith(`${path.replaceAll('\\', '/')}/`),
    ) &&
    (record.state !== 'clean' ||
      (['released', 'absent'].includes(worker.state) &&
        processes.every((r) => r.state === 'absent') &&
        worktree.state === 'absent' &&
        folders.every((r) => r.state === 'absent'))) &&
    (!legacyAbsentReceipt(record) ||
      (record.dispatch_id === null
        ? record.resolution === 'none'
        : record.resolution === 'recorded')) &&
    (record.state !== 'clean' || (record.actions !== undefined && !record.reason)) &&
    (record.state !== 'triage' || !!record.reason)
  );
}
