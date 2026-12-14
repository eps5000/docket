#!/usr/bin/env node
// DKT-455: run only inside an offline disposable container with a database copy.
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { realpathSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(new URL('../server/package.json', import.meta.url));
const Database = require('better-sqlite3');
const retained = ['projects', 'runs', 'documents', 'document_versions', 'events'];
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
const hash = (rows) =>
  createHash('sha256').update(rows.map(canonical).sort().join('\n')).digest('hex');
const quote = (name) => '"' + name.replaceAll('"', '""') + '"';

/** Capture all application tables so unexpected additions are visible. */
export function snapshot(sqlite) {
  const tables = sqlite
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__drizzle_%' ORDER BY name",
    )
    .all()
    .map((row) => row.name);
  const out = new Map();
  for (const table of tables) {
    const columns = sqlite.pragma(`table_info(${quote(table)})`);
    const keys = columns
      .filter((column) => column.pk)
      .sort((a, b) => a.pk - b.pk)
      .map((column) => column.name);
    const rows = sqlite.prepare(`SELECT * FROM ${quote(table)}`).all();
    out.set(table, { columns: columns.map((column) => column.name), keys, rows });
  }
  return out;
}
function rowKey(row, keys) {
  return keys.length ? JSON.stringify(keys.map((key) => normalize(row[key]))) : canonical(row);
}
function originalRows(before, after, table) {
  const older = before.get(table);
  if (!older) return { missing: 0, changed: 0, rows: [], hash: hash([]) };
  const newer = after.get(table);
  if (!newer) return { missing: older.rows.length, changed: 0, rows: [], hash: hash([]) };
  const byKey = new Map(newer.rows.map((row) => [rowKey(row, older.keys), row]));
  let missing = 0,
    changed = 0;
  const rows = [];
  for (const row of older.rows) {
    const found = byKey.get(rowKey(row, older.keys));
    if (!found) {
      missing++;
      continue;
    }
    const projected = Object.fromEntries(older.columns.map((column) => [column, found[column]]));
    if (canonical(row) !== canonical(projected)) changed++;
    rows.push(projected);
  }
  return { missing, changed, rows, hash: hash(rows) };
}
function addedRows(before, after, table) {
  const old = before.get(table),
    next = after.get(table);
  if (!next) return [];
  if (!old) return next.rows;
  const keys = new Set(old.rows.map((row) => rowKey(row, old.keys)));
  return next.rows.filter((row) => !keys.has(rowKey(row, old.keys)));
}

/** Pure audit; seeded tests mutate snapshots to prove each rule fails. */
export function audit(before, docket, orca, project) {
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
      .filter((row) => ['open', 'needs_input', 'parked'].includes(row.state))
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
        !['dkt455-docket-', 'dkt455-orca-'].some((prefix) => row.key.startsWith(prefix)),
    ).length + Math.abs(routeReceipts.length - 2),
  );
  for (const table of orca.keys()) {
    if (['events', 'dispatches', 'worker_settings', 'idempotency'].includes(table)) continue;
    rule('new_rows', table, addedRows(before, orca, table).length);
  }
  for (const table of before.keys()) {
    if (['events', 'dispatches', 'worker_settings', ...retained, ...leaseTables].includes(table))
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
      oldSettings.filter(
        (row) =>
          row.project_key !== project &&
          canonical(row) !==
            canonical(newSettings.find((next) => next.project_key === row.project_key) ?? {}),
      ).length,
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
      retained_hash: originalRows(before, orca, table).hash,
    };
  });
  return {
    status: failures.length ? 'fail' : 'pass',
    rules: failures.length ? failures : [{ rule: 'all', status: 'pass' }],
    tables,
  };
}
export function preservedBeforeMigration(before, after) {
  const failures = [];
  for (const table of [
    ...retained,
    ...[...before.keys()].filter((name) => name.includes('lease')),
  ]) {
    const result = originalRows(before, after, table);
    if (result.missing + result.changed)
      failures.push({ rule: 'migration_preserved', table, rows: result.missing + result.changed });
  }
  return failures;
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
  if (!response.ok) throw new Error('settings_route');
  return (await response.json()).settings;
}

/** Real migrations, owner route and dispatcher code, with no listener or runner. */
export async function rehearse(file, project, asOf, deps) {
  const beforeDb = new deps.Database(file, { readonly: true, fileMustExist: true });
  let raw;
  try {
    if (beforeDb.pragma('integrity_check', { simple: true }) !== 'ok') throw new Error('integrity');
    raw = snapshot(beforeDb);
    const latestEvent =
      raw
        .get('events')
        ?.rows.reduce((latest, row) => Math.max(latest, Date.parse(row.at ?? 0) || 0), 0) ?? 0;
    if (latestEvent > Date.parse(asOf)) throw new Error('backup_clock');
  } finally {
    beforeDb.close();
  }
  const runtime = deps.createRuntime({
    dataDir: dirname(file),
    clock: () => new Date(asOf),
    env: { DOCKET_PROTECTED_MODE: 'off', DOCKET_DRIFT_CHECK_INTERVAL: 'off' },
    log: () => {},
  });
  try {
    if (realpathSync(runtime.config.paths.db) !== realpathSync(file)) throw new Error('copy_path');
    const app = deps.createApp(runtime, { webRoot: '/app/web/dist' });
    const migrated = snapshot(runtime.db.sqlite);
    const migrationFailures = preservedBeforeMigration(raw, migrated);
    if (migrationFailures.length) return { status: 'fail', rules: migrationFailures, tables: [] };
    const initial = await settingsRequest(app, project, 'GET');
    if (initial.started_by !== 'orca') throw new Error('initial_setting');
    const switchTo = async (started_by, current) =>
      settingsRequest(app, project, 'PUT', {
        started_by,
        total_workers: current.total_workers,
        role_agents: current.role_agents,
        own_starts: current.own_starts,
        remote_sign_in: current.remote_sign_in,
        memory_threshold_mb: current.memory_threshold_mb,
        held: current.held,
        expected_version: current.version,
        idempotency_key: `dkt455-${started_by}-${current.version}`,
      });
    const docketSettings = await switchTo('docket', initial);
    deps.runDispatcherPass(runtime.write, runtime.config);
    const docket = snapshot(runtime.db.sqlite);
    await switchTo('orca', docketSettings);
    deps.runDispatcherPass(runtime.write, runtime.config);
    const orca = snapshot(runtime.db.sqlite);
    return audit(migrated, docket, orca, project);
  } finally {
    await runtime.close();
  }
}
async function main() {
  const [path, project, asOf] = process.argv.slice(2);
  if (
    process.env.DKT455_REHEARSAL_CONTAINER !== '1' ||
    !path ||
    !/^[A-Z]{2,5}$/.test(project ?? '') ||
    !Number.isFinite(Date.parse(asOf ?? ''))
  )
    throw new Error('arguments');
  const file = realpathSync(path);
  const { databaseFile } = await import(new URL('../server/dist/config.js', import.meta.url));
  if (
    !statSync(file).isFile() ||
    !file.startsWith('/data/') ||
    realpathSync(databaseFile(dirname(file)).path) !== file
  )
    throw new Error('copy_location');
  const { createRuntime } = await import(new URL('../server/dist/runtime.js', import.meta.url));
  const { createApp } = await import(new URL('../server/dist/app.js', import.meta.url));
  const { runDispatcherPass } = await import(
    new URL('../server/dist/domain/dispatcher.js', import.meta.url)
  );
  const result = await rehearse(file, project, asOf, {
    Database,
    createRuntime,
    createApp,
    runDispatcherPass,
  });
  process.stdout.write(JSON.stringify(result) + '\n');
  if (result.status !== 'pass') process.exitCode = 1;
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(() => {
    process.stdout.write(
      JSON.stringify({
        status: 'fail',
        rules: [{ rule: 'runtime', table: 'runtime', rows: 1 }],
        tables: [],
      }) + '\n',
    );
    process.exitCode = 1;
  });
}
