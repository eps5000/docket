#!/usr/bin/env node
// DKT-455: offline rehearsal only. The caller supplies a disposable SQLite copy.
import { createRequire } from 'node:module';
import { realpathSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';

const require = createRequire(new URL('../server/package.json', import.meta.url));
const Database = require('better-sqlite3');

function main(path, project) {
  if (!path || !/^[A-Z]{2,5}$/.test(project || '')) throw new Error('arguments');
  const file = realpathSync(path);
  const repository = realpathSync(new URL('..', import.meta.url));
  if (file.startsWith(repository + sep) || !statSync(file).isFile())
    throw new Error('copy_location');
  const db = new Database(file, { fileMustExist: true });
  try {
    if (db.pragma('integrity_check', { simple: true }) !== 'ok') throw new Error('integrity');
    const setting = db.prepare('SELECT started_by FROM worker_settings WHERE project_key = ?');
    if (setting.get(project)?.started_by !== 'orca') throw new Error('initial_setting');
    const count = () => ({
      runs: db
        .prepare(
          'SELECT count(*) AS n FROM runs r JOIN items i ON i.id=r.item_id WHERE i.project_key=?',
        )
        .get(project).n,
      claims: db
        .prepare(
          'SELECT count(*) AS n FROM runs r JOIN items i ON i.id=r.item_id WHERE i.project_key=? AND r.is_lead=1',
        )
        .get(project).n,
      briefs: db
        .prepare(
          "SELECT count(*) AS n FROM document_versions v JOIN documents d ON d.id=v.document_id WHERE d.project_key=? AND d.kind='brief'",
        )
        .get(project).n,
      events: db.prepare('SELECT count(*) AS n FROM events WHERE project_key=?').get(project).n,
    });
    const before = count();
    const after = db.transaction(() => {
      db.prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key=?").run(project);
      if (setting.get(project)?.started_by !== 'docket') throw new Error('switch_to_docket');
      if (JSON.stringify(count()) !== JSON.stringify(before)) throw new Error('counts_changed');
      db.prepare("UPDATE worker_settings SET started_by='orca' WHERE project_key=?").run(project);
      if (setting.get(project)?.started_by !== 'orca') throw new Error('switch_to_orca');
      return count();
    })();
    if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error('counts_changed');
    process.stdout.write(
      JSON.stringify({ before, after, switched_to: 'docket', switched_back: 'orca' }) + '\n',
    );
  } finally {
    db.close();
  }
}

try {
  main(process.argv[2], process.argv[3]);
} catch (error) {
  process.stderr.write(
    `Cutover rehearsal failed: ${error.message === 'arguments' ? 'pass a SQLite copy path and project key' : 'invalid or changed copy'}\n`,
  );
  process.exitCode = 1;
}
