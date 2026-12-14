#!/usr/bin/env node
// DKT-455: run only inside an offline disposable container with a database copy.
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(new URL('../server/package.json', import.meta.url));
const Database = require('better-sqlite3');
const retained = ['projects', 'runs', 'documents', 'document_versions', 'events'];
class RehearsalError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
class StageError extends Error {
  constructor(stage, cause) {
    super(stage);
    this.stage = stage;
    this.code = String(cause?.code ?? cause?.name ?? 'Error')
      .replace(/[^A-Za-z0-9_]/g, '_')
      .slice(0, 40);
  }
}
async function atStage(stage, fn) {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof RehearsalError || error instanceof StageError) throw error;
    throw new StageError(stage, error);
  }
}
export function failureCode(error) {
  return error instanceof RehearsalError
    ? error.code
    : error instanceof StageError
      ? `${error.stage}_${error.code}`
      : 'runtime_Error';
}
const normalize = (value) =>
  typeof value === 'bigint'
    ? value.toString()
    : Buffer.isBuffer(value)
      ? value.toString('base64')
      : value;
const canonical = (row) =>
  JSON.stringify(
    Object.fromEntries(
      Object.keys(row)
        .sort()
        .map((key) => [key, normalize(row[key])]),
    ),
  );
const hash = (rows) => {
  const digest = createHash('sha256');
  for (const row of rows) digest.update(`${row.key ?? ''}:${row.digest ?? ''}\n`);
  return digest.digest('hex');
};
const quote = (name) => '"' + name.replaceAll('"', '""') + '"';
const detailColumns = {
  runs: ['item_id', 'state', 'is_lead'],
  events: ['at', 'type', 'project_key', 'item_id'],
  dispatches: ['id', 'project_key', 'item_id', 'role', 'requested_by', 'state', 'run_id', 'reason'],
  worker_settings: ['project_key', 'started_by'],
  worker_machines: ['id', 'kind', 'project_key'],
  idempotency: ['id', 'client', 'expires_at'],
};

/** Stream rows into keys, digests and only the columns needed for admission rules. */
export function snapshot(sqlite, projection) {
  const tables = sqlite
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__drizzle_%' ORDER BY name",
    )
    .all()
    .map((row) => row.name);
  const out = new Map();
  for (const table of tables) {
    const schema = sqlite.pragma(`table_info(${quote(table)})`);
    const keys = schema
      .filter((column) => column.pk)
      .sort((a, b) => a.pk - b.pk)
      .map((column) => column.name);
    const columns = projection?.get(table)?.columns ?? schema.map((column) => column.name);
    const select = columns.map(quote).join(',');
    const order = keys.length ? keys.map(quote).join(',') : 'rowid';
    const rows = [];
    const statement = sqlite.prepare(
      `SELECT ${select}${keys.length ? '' : ',rowid AS __rowid'} FROM ${quote(table)} ORDER BY ${order}`,
    );
    for (const row of statement.iterate()) {
      const key = keys.length
        ? JSON.stringify(keys.map((column) => normalize(row[column])))
        : String(row.__rowid);
      const details = Object.fromEntries(
        (detailColumns[table] ?? [])
          .filter((column) => column in row)
          .map((column) => [column, row[column]]),
      );
      if (table === 'idempotency') details.receipt_key = row.key;
      delete row.__rowid;
      rows.push({
        key,
        digest: createHash('sha256').update(canonical(row)).digest('hex'),
        ...(table === 'worker_settings'
          ? {
              stable_digest: createHash('sha256')
                .update(
                  canonical(
                    Object.fromEntries(
                      Object.entries(row).filter(
                        ([name]) => !['version', 'created_at', 'updated_at'].includes(name),
                      ),
                    ),
                  ),
                )
                .digest('hex'),
            }
          : {}),
        ...details,
      });
    }
    out.set(table, { columns, keys, rows });
  }
  return out;
}
function originalRows(before, after, table) {
  const older = before.get(table);
  if (!older) return { missing: 0, changed: 0, hash: hash([]) };
  const newer = after.get(table);
  if (!newer) return { missing: older.rows.length, changed: 0, hash: hash([]) };
  const byKey = new Map(newer.rows.map((row) => [row.key, row]));
  let missing = 0,
    changed = 0;
  const kept = createHash('sha256');
  for (const row of older.rows) {
    const found = byKey.get(row.key);
    if (!found) {
      missing++;
      continue;
    }
    if (row.digest !== found.digest) changed++;
    kept.update(`${found.key ?? ''}:${found.digest ?? ''}\n`);
  }
  return { missing, changed, hash: kept.digest('hex') };
}
function addedRows(before, after, table) {
  const old = before.get(table),
    next = after.get(table);
  if (!next) return [];
  if (!old) return next.rows;
  const keys = new Set(old.rows.map((row) => row.key));
  return next.rows.filter((row) => !keys.has(row.key));
}

/** Pure audit; seeded tests mutate snapshots to prove each rule fails. */
export function audit(before, docket, orca, project, counts, asOf) {
  const failures = [];
  const rule = (name, table, rows) => {
    if (rows) failures.push({ rule: name, table, rows });
  };
  const leaseTables = [...before.keys()].filter((table) => table.includes('lease'));
  for (const table of [...new Set([...retained, ...leaseTables])]) {
    const check = originalRows(before, orca, table);
    rule('preserved', table, check.missing + check.changed);
  }
  const baselineRuns = before.get('runs')?.rows ?? [];
  const openItems = new Set(
    baselineRuns
      .filter((row) => row.is_lead === 1 && ['open', 'needs_input', 'parked'].includes(row.state))
      .map((row) => row.item_id),
  );
  const newDispatches = addedRows(before, docket, 'dispatches');
  rule('open_run', 'dispatches', newDispatches.filter((row) => openItems.has(row.item_id)).length);
  rule(
    'dispatch_project',
    'dispatches',
    newDispatches.filter((row) => row.project_key !== project || row.requested_by !== 'docket')
      .length,
  );
  const docketIds = new Set(docket.get('dispatches')?.rows.map((row) => row.id) ?? []);
  rule(
    'switch_back',
    'dispatches',
    (orca.get('dispatches')?.rows ?? []).filter((row) => !docketIds.has(row.id)).length,
  );
  const settingsBefore = before
    .get('worker_settings')
    ?.rows.find((row) => row.project_key === project);
  const settingsDocket = docket
    .get('worker_settings')
    ?.rows.find((row) => row.project_key === project);
  const settingsOrca = orca.get('worker_settings')?.rows.find((row) => row.project_key === project);
  rule(
    'settings',
    'worker_settings',
    Number(
      !settingsBefore ||
        settingsBefore.started_by !== 'orca' ||
        settingsDocket?.started_by !== 'docket' ||
        settingsOrca?.started_by !== 'orca',
    ),
  );
  rule(
    'settings_restored',
    'worker_settings',
    Number(
      (settingsBefore?.stable_digest ?? settingsBefore?.digest) !==
        (settingsOrca?.stable_digest ?? settingsOrca?.digest),
    ),
  );
  const allowedEventItems = new Set(newDispatches.map((row) => row.item_id));
  rule(
    'event_scope',
    'events',
    addedRows(before, orca, 'events').filter(
      (row) =>
        row.type !== 'worker.updated' ||
        (row.item_id && !allowedEventItems.has(row.item_id)) ||
        (row.project_key && row.project_key !== project),
    ).length,
  );
  const routeReceipts = addedRows(before, orca, 'idempotency');
  rule(
    'route_receipts',
    'idempotency',
    routeReceipts.filter(
      (row) =>
        row.client !== 'owner' ||
        !['dkt455-docket-', 'dkt455-orca-'].some((prefix) => row.receipt_key?.startsWith(prefix)),
    ).length + Math.abs(routeReceipts.length - 2),
  );
  const originalReceipts = before.get('idempotency')?.rows ?? [];
  const finalReceipts = new Map((orca.get('idempotency')?.rows ?? []).map((row) => [row.id, row]));
  const cutoff = Date.parse(asOf ?? '');
  const expired = new Set();
  const missing = new Set();
  let invalidExpiry = 0;
  let changedReceipts = 0;
  for (const row of originalReceipts) {
    const expiry = Date.parse(row.expires_at ?? '');
    if (!Number.isFinite(cutoff) || !Number.isFinite(expiry)) invalidExpiry++;
    else if (expiry <= cutoff) expired.add(row.id);
    const final = finalReceipts.get(row.id);
    if (!final) missing.add(row.id);
    else if (final.digest !== row.digest) changedReceipts++;
  }
  const expiryMismatch =
    [...expired].filter((id) => !missing.has(id)).length +
    [...missing].filter((id) => !expired.has(id)).length +
    invalidExpiry;
  rule('receipt_expiry_set', 'idempotency', expiryMismatch);
  rule('receipt_changed', 'idempotency', changedReceipts);
  const newMachines = addedRows(before, orca, 'worker_machines');
  const hadLocalMachine = before
    .get('worker_machines')
    ?.rows.some((row) => row.kind === 'local' && row.project_key === null);
  rule(
    'local_machine_bootstrap',
    'worker_machines',
    newMachines.filter((row) => row.kind !== 'local' || row.project_key !== null).length +
      (hadLocalMachine ? newMachines.length : Math.max(0, newMachines.length - 1)),
  );
  for (const table of orca.keys()) {
    if (
      ['events', 'dispatches', 'worker_settings', 'idempotency', 'worker_machines'].includes(table)
    )
      continue;
    rule('new_rows', table, addedRows(before, orca, table).length);
  }
  for (const table of before.keys()) {
    if (
      [
        'events',
        'dispatches',
        'worker_settings',
        'idempotency',
        ...retained,
        ...leaseTables,
      ].includes(table)
    )
      continue;
    const check = originalRows(before, orca, table);
    rule('changed_rows', table, check.missing + check.changed);
  }
  const oldSettings = before.get('worker_settings')?.rows ?? [];
  const newSettings = orca.get('worker_settings')?.rows ?? [];
  rule(
    'settings_scope',
    'worker_settings',
    addedRows(before, orca, 'worker_settings').length +
      oldSettings.filter((row) => {
        if (row.project_key === project) return false;
        const next = newSettings.find((item) => item.project_key === row.project_key);
        return row.digest !== next?.digest || row.started_by !== next?.started_by;
      }).length,
  );
  const oldDispatch = originalRows(before, orca, 'dispatches');
  rule('dispatch_preserved', 'dispatches', oldDispatch.missing + oldDispatch.changed);
  const tables = [...new Set([...before.keys(), ...orca.keys()])].map((table) => {
    const old = before.get(table)?.rows ?? [],
      next = orca.get(table)?.rows ?? [];
    return {
      table,
      before: old.length,
      after: next.length,
      before_hash: hash(old),
      after_hash: hash(next),
      retained_hash: originalRows(before, orca, table).hash,
    };
  });
  const notExercised = counts && counts.dispatches_queued === 0;
  return {
    status: failures.length ? 'fail' : notExercised ? 'not_exercised' : 'pass',
    rules: failures.length
      ? failures
      : notExercised
        ? [{ rule: 'queue_exercised', table: 'dispatches', rows: 0, status: 'not_exercised' }]
        : [{ rule: 'all', status: 'pass' }],
    tables,
    local_machine_bootstrap: {
      count: newMachines.length,
      hash: hash(newMachines),
      status: failures.some((row) => row.rule === 'local_machine_bootstrap') ? 'fail' : 'pass',
    },
    idempotency_expiry: {
      expired: expired.size,
      missing: missing.size,
      status: expiryMismatch || changedReceipts ? 'fail' : 'pass',
    },
    ...(counts ? { counts } : {}),
  };
}
export function preservedBeforeMigration(before, after) {
  const failures = [];
  const retainedBeforeStart = [
    ...retained,
    ...[...before.keys()].filter((name) => name.includes('lease')),
    'chat_wakes',
    'chat_turns',
    'owner_sessions',
    'dispatches',
    'worker_machines',
    'worker_settings',
  ];
  for (const table of new Set(retainedBeforeStart)) {
    if (!before.has(table)) continue;
    const result = originalRows(before, after, table);
    if (result.missing + result.changed)
      failures.push({ rule: 'migration_preserved', table, rows: result.missing + result.changed });
    // A due startup wake or dispatcher timer must not be absorbed into the
    // later baseline. No listener or runner is part of this rehearsal.
    if (table !== 'worker_settings') {
      const added = addedRows(before, after, table).length;
      if (added) failures.push({ rule: 'startup_new_rows', table, rows: added });
    }
  }
  return failures;
}
function waitCategory(reason) {
  if (reason.startsWith('No working agent')) return 'no_working_agent';
  if (reason.startsWith('Waits for free memory')) return 'free_memory';
  if (reason.startsWith('Waits for ') && reason.endsWith('(same files)')) return 'shared_files';
  if (reason.startsWith('Starts wait for GitHub')) return 'github_limit';
  if (reason.startsWith('Waiting for a free slot')) return 'free_slot';
  if (reason.startsWith('Producer review:')) return 'producer_review';
  if (reason.startsWith('Restarted twice')) return 'restart_limit';
  if (reason.startsWith('Three tries failed')) return 'start_limit';
  const fixed = {
    'Orca starts workers for this project': 'orca_starts',
    'Worker parked': 'worker_parked',
    'Project paused': 'project_paused',
    'Project held': 'project_held',
    'Epic paused': 'epic_paused',
    'Epic held': 'epic_held',
    'Worker settings need repair': 'settings_repair',
    'Agent fallback settings need repair': 'fallback_repair',
    'Capacity facts need repair': 'capacity_repair',
    'Machine facts need repair': 'machine_repair',
  };
  return fixed[reason] ?? 'other';
}
async function settingsRequest(app, project, method, body) {
  const response = await app.request(
    `http://127.0.0.1:7420/api/projects/${project}/worker-settings`,
    {
      method,
      headers: { 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    },
  );
  if (!response.ok) throw new RehearsalError('settings_route');
  return (await response.json()).settings;
}

/** Real migrations, owner route and dispatcher code, with no listener or runner. */
export async function rehearse(file, project, asOf, deps) {
  const beforeDb = await atStage(
    'open_copy',
    () => new deps.Database(file, { readonly: true, fileMustExist: true }),
  );
  let raw;
  try {
    if (
      (await atStage('integrity', () => beforeDb.pragma('integrity_check', { simple: true }))) !==
      'ok'
    )
      throw new RehearsalError('integrity');
    raw = await atStage('snapshot', () => snapshot(beforeDb));
    const latestEvent =
      raw
        .get('events')
        ?.rows.reduce((latest, row) => Math.max(latest, Date.parse(row.at ?? 0) || 0), 0) ?? 0;
    if (latestEvent > Date.parse(asOf)) throw new RehearsalError('backup_clock');
  } finally {
    beforeDb.close();
  }
  const runtime = await atStage('migrate', () =>
    deps.createRuntime({
      dataDir: dirname(file),
      clock: () => new Date(asOf),
      env: { DOCKET_PROTECTED_MODE: 'off', DOCKET_DRIFT_CHECK_INTERVAL: 'off' },
      log: () => {},
    }),
  );
  try {
    if (realpathSync(runtime.config.paths.db) !== realpathSync(file))
      throw new RehearsalError('copy_path');
    const app = await atStage('app', () => deps.createApp(runtime, { webRoot: '/app/web/dist' }));
    let migratedLegacy = await atStage('snapshot_migrated', () => snapshot(runtime.db.sqlite, raw));
    const migrationFailures = preservedBeforeMigration(raw, migratedLegacy);
    if (migrationFailures.length) return { status: 'fail', rules: migrationFailures, tables: [] };
    const originalReceipts = raw.get('idempotency');
    raw = null;
    migratedLegacy = null;
    const migrated = await atStage('snapshot_migrated', () => snapshot(runtime.db.sqlite));
    // A startup wake may use a keyed write before this snapshot and purge
    // expired receipts. Compare to the untouched copy, not that later view.
    if (originalReceipts) migrated.set('idempotency', originalReceipts);
    const initial = await atStage('settings_get', () => settingsRequest(app, project, 'GET'));
    if (initial.started_by !== 'orca') throw new RehearsalError('initial_setting');
    const switchTo = async (started_by, current, overrides = {}) =>
      settingsRequest(app, project, 'PUT', {
        started_by,
        total_workers: Object.hasOwn(overrides, 'total_workers')
          ? overrides.total_workers
          : current.total_workers,
        role_agents: overrides.role_agents ?? current.role_agents,
        own_starts: current.own_starts,
        remote_sign_in: current.remote_sign_in,
        memory_threshold_mb: current.memory_threshold_mb,
        held: current.held,
        expected_version: current.version,
        idempotency_key: `dkt455-${started_by}-${current.version}`,
      });
    const docketSettings = await atStage('settings_to_docket', () =>
      switchTo('docket', initial, {
        total_workers: 100,
        role_agents: { ...initial.role_agents, implementer: 'codex' },
      }),
    );
    const { dispatchState, planDispatch } = deps;
    const state = await atStage('planning', () => dispatchState(runtime.db, runtime.config, asOf));
    const projectTickets = state.tickets.filter((ticket) => ticket.project === project);
    await atStage('dispatch_to_docket', () =>
      deps.runDispatcherPass(runtime.write, runtime.config),
    );
    const postPlan = await atStage('planning_after_pass', () =>
      planDispatch(dispatchState(runtime.db, runtime.config, asOf)),
    );
    const waits = {};
    for (const wait of postPlan.waits.filter((item) => item.project === project)) {
      const reason = waitCategory(wait.reason);
      waits[reason] = (waits[reason] ?? 0) + 1;
    }
    const docket = await atStage('snapshot_docket', () => snapshot(runtime.db.sqlite));
    await atStage('settings_to_orca', () =>
      switchTo('orca', docketSettings, {
        total_workers: initial.total_workers,
        role_agents: initial.role_agents,
      }),
    );
    await atStage('dispatch_to_orca', () => deps.runDispatcherPass(runtime.write, runtime.config));
    const orca = await atStage('snapshot_orca', () => snapshot(runtime.db.sqlite));
    const ready = runtime.db.sqlite
      .prepare(
        "SELECT count(*) AS n FROM items WHERE project_key=? AND status='ready' AND type!='Epic' AND archived_at IS NULL",
      )
      .get(project).n;
    const newDispatches = addedRows(migrated, docket, 'dispatches').filter(
      (row) => row.project_key === project,
    );
    const runs = migrated.get('runs')?.rows ?? [];
    const active = runs.filter((row) => ['open', 'needs_input', 'parked'].includes(row.state));
    const lead = new Set(active.filter((row) => row.is_lead === 1).map((row) => row.item_id));
    const child = new Set(
      active.filter((row) => row.is_lead !== 1 && !lead.has(row.item_id)).map((row) => row.item_id),
    );
    return audit(
      migrated,
      docket,
      orca,
      project,
      {
        tickets_ready: ready,
        tickets_eligible: projectTickets.length,
        dispatches_queued: newDispatches.length,
        tickets_with_open_lead: lead.size,
        tickets_with_child_only: child.size,
        waits,
      },
      asOf,
    );
  } finally {
    await runtime.close();
  }
}
async function main() {
  const started = process.hrtime.bigint();
  const [path, project, asOf] = process.argv.slice(2);
  if (
    process.env.DKT455_REHEARSAL_CONTAINER !== '1' ||
    !path ||
    !/^[A-Z]{2,5}$/.test(project ?? '') ||
    !Number.isFinite(Date.parse(asOf ?? ''))
  )
    throw new RehearsalError('arguments');
  const file = await atStage('copy_path', () => realpathSync(path));
  const { databaseFile } = await atStage(
    'load_code',
    () => import(new URL('../server/dist/config.js', import.meta.url)),
  );
  const validCopy = await atStage(
    'copy_path',
    () =>
      statSync(file).isFile() &&
      file.startsWith('/data/') &&
      realpathSync(databaseFile(dirname(file)).path) === file,
  );
  if (!validCopy) throw new RehearsalError('copy_path');
  const { createRuntime } = await atStage(
    'load_code',
    () => import(new URL('../server/dist/runtime.js', import.meta.url)),
  );
  const { createApp } = await atStage(
    'load_code',
    () => import(new URL('../server/dist/app.js', import.meta.url)),
  );
  const { runDispatcherPass, dispatchState, planDispatch } = await atStage(
    'load_code',
    () => import(new URL('../server/dist/domain/dispatcher.js', import.meta.url)),
  );
  const result = await rehearse(file, project, asOf, {
    Database,
    createRuntime,
    createApp,
    runDispatcherPass,
    dispatchState,
    planDispatch,
  });
  for (const table of result.tables ?? []) process.stdout.write(JSON.stringify(table) + '\n');
  if (result.local_machine_bootstrap)
    process.stdout.write(
      JSON.stringify({ rule: 'local_machine_bootstrap', ...result.local_machine_bootstrap }) + '\n',
    );
  if (result.idempotency_expiry)
    process.stdout.write(
      JSON.stringify({ rule: 'expired_receipts', ...result.idempotency_expiry }) + '\n',
    );
  let peakMemoryBytes = process.resourceUsage().maxRSS * 1024;
  try {
    peakMemoryBytes = Number(readFileSync('/sys/fs/cgroup/memory.peak', 'utf8').trim());
  } catch {
    /* cgroup v1 uses the process peak instead. */
  }
  process.stdout.write(
    JSON.stringify({
      status: result.status,
      rules: result.rules,
      counts: {
        ...result.counts,
        peak_memory_bytes: peakMemoryBytes,
        elapsed_ms: Number((process.hrtime.bigint() - started) / 1_000_000n),
      },
    }) + '\n',
  );
  if (result.status !== 'pass') process.exitCode = 1;
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => {
    process.stdout.write(
      JSON.stringify({
        status: 'fail',
        rules: [{ rule: failureCode(error), table: 'runtime', rows: 1 }],
        counts: {},
      }) + '\n',
    );
    process.exitCode = 1;
  });
}
