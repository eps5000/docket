const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const Database = require('../../server/node_modules/better-sqlite3');

test('counts the new records on a copied database within one project and window', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-measure-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dbPath = path.join(dir, 'docket.db');
  const db = new Database(dbPath);
  db.exec(`
    create table items (id text, project_key text, type text, status text, epic_id text, created_at text, title text, imported integer, producer text, producer_at text);
    create table events (seq integer primary key, at text, actor_kind text, client text, label text, run_id text, project_key text, item_id text, type text, summary text, data text);
    create table runs (id text, item_id text, client text, label text, producer text, is_lead integer, state text, created_at text, updated_at text);
    create table decision_records (id text, project_key text, scope_kind text, scope_id text, provenance text, created_at text);
    create table epic_lessons (id text, epic_id text, project_key text, created_at text);
  `);
  const addItem = db.prepare('insert into items values (?,?,?,?,?,?,?,?,?,?)');
  addItem.run(
    'DKT-1',
    'DKT',
    'Epic',
    'done',
    null,
    '2026-11-24T00:00:00Z',
    'One',
    0,
    'lead-alpha',
    '2026-11-24T00:00:00Z',
  );
  addItem.run(
    'DKT-2',
    'DKT',
    'Implementation',
    'done',
    'DKT-1',
    '2026-11-25T01:00:00Z',
    'Two',
    0,
    null,
    null,
  );
  addItem.run('DKT-3', 'DKT', 'Epic', 'done', null, '2026-11-24T00:00:00Z', 'Three', 0, null, null);
  addItem.run(
    'GF-1',
    'GF',
    'Epic',
    'done',
    null,
    '2026-11-24T00:00:00Z',
    'Other',
    0,
    'other',
    '2026-11-24T00:00:00Z',
  );
  const event = db.prepare('insert into events values (?,?,?,?,?,?,?,?,?,?,?)');
  let seq = 0;
  const addEvent = (at, item, type, data, label = 'lead-alpha') =>
    event.run(
      ++seq,
      at,
      'agent',
      'claude',
      label,
      null,
      item.split('-')[0],
      item,
      type,
      type,
      JSON.stringify(data),
    );
  addEvent('2026-11-24T01:00:00Z', 'DKT-1', 'item.status_changed', {
    status: { old: 'ready', new: 'progress' },
  });
  addEvent('2026-11-25T01:00:00Z', 'DKT-2', 'item.created', {});
  addEvent('2026-11-25T01:01:00Z', 'DKT-2', 'item.status_changed', {
    status: { old: 'inbox', new: 'ready' },
  });
  addEvent('2026-11-25T02:00:00Z', 'DKT-2', 'claim.granted', { producer_session: true });
  addEvent('2026-11-25T03:00:00Z', 'DKT-2', 'item.status_changed', {
    status: { old: 'progress', new: 'done' },
  });
  addEvent('2026-11-25T04:00:00Z', 'DKT-1', 'item.status_changed', {
    status: { old: 'progress', new: 'done' },
  });
  addEvent('2026-11-25T04:01:00Z', 'DKT-3', 'item.status_changed', {
    status: { old: 'progress', new: 'done' },
  });
  addEvent('2026-11-25T05:00:00Z', 'DKT-2', 'claim.rejected', { code: 'producer_cannot_lead' });
  addEvent('2026-11-26T05:00:00Z', 'DKT-2', 'claim.rejected', { code: 'producer_cannot_lead' });
  addEvent('2026-11-25T05:00:00Z', 'GF-1', 'claim.rejected', { code: 'producer_cannot_lead' });
  db.prepare('insert into runs values (?,?,?,?,?,?,?,?,?)').run(
    'run-1',
    'DKT-2',
    'claude',
    'lead-alpha',
    null,
    1,
    'finished',
    '2026-11-25T02:00:00Z',
    '2026-11-25T03:00:00Z',
  );
  db.prepare('insert into decision_records values (?,?,?,?,?,?)').run(
    'dec-1',
    'DKT',
    'epic',
    'DKT-1',
    'relayed',
    '2026-11-25T03:00:00Z',
  );
  db.prepare('insert into epic_lessons values (?,?,?,?)').run(
    'lesson-1',
    'DKT-1',
    'DKT',
    '2026-11-25T04:00:00Z',
  );
  db.close();

  const result = spawnSync(
    process.execPath,
    [
      path.join(__dirname, 'measure.cjs'),
      '--db',
      dbPath,
      '--from',
      '2026-11-24',
      '--to',
      '2026-11-26',
      '--project',
      'DKT',
      '--json',
    ],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.results.length, 1);
  const measured = report.results[0];
  assert.equal(measured.selfClaims.n, 1);
  assert.equal(measured.selfClaims.sameEpic, 1);
  assert.equal(measured.producerSessionClaims, 1);
  assert.equal(measured.selfReadiedMidflight, 1);
  assert.equal(measured.relayedDecisions, 1);
  assert.deepEqual(measured.lessonsPerClosedEpic, { 'DKT-1': 1, 'DKT-3': 0 });
  assert.equal(measured.refusals.producer_cannot_lead, 1);
  assert.equal(measured.refusals.acceptance_protected, 0);
});

test('rejects a live database path', () => {
  const result = spawnSync(
    process.execPath,
    [
      path.join(__dirname, 'measure.cjs'),
      '--db',
      '/data/docket.db',
      '--from',
      '2026-11-24',
      '--to',
      '2026-11-26',
      '--project',
      'DKT',
    ],
    { encoding: 'utf8' },
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /copy|temp/i);
});
