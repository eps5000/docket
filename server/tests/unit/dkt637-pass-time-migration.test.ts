import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';

it('dates historical pass and evidence assertions only from exact audit records', () => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE agent_checks (
    id text PRIMARY KEY, item_id text, state text, evidence text,
    version integer, created_at text
  );
  CREATE TABLE events (seq integer PRIMARY KEY, item_id text, type text, at text, data text);`);
  const insertCheck = db.prepare(
    "INSERT INTO agent_checks VALUES (?, 'RCP-1', 'pass', 'review evidence', ?, ?)",
  );
  insertCheck.run('pass_event', 3, '2026-01-01T00:00:00Z');
  insertCheck.run('evidence_event', 3, '2026-01-01T00:00:00Z');
  insertCheck.run('renamed_only', 3, '2026-01-01T00:00:00Z');
  insertCheck.run('untouched', 1, '2026-01-02T00:00:00Z');
  const insertEvent = db.prepare('INSERT INTO events VALUES (?, ?, ?, ?, ?)');
  insertEvent.run(
    1,
    'RCP-1',
    'check.updated',
    '2026-01-03T00:00:00Z',
    JSON.stringify({
      check_id: 'pass_event',
      state: { old: 'todo', new: 'pass' },
    }),
  );
  insertEvent.run(
    2,
    'RCP-1',
    'checks.updated',
    '2026-01-04T00:00:00Z',
    JSON.stringify({
      changed: { evidence_event: { evidence: 'review evidence' } },
    }),
  );
  insertEvent.run(
    3,
    'RCP-1',
    'checks.updated',
    '2026-01-05T00:00:00Z',
    JSON.stringify({
      changed: { renamed_only: { text: 'new name' } },
    }),
  );
  const migration = readFileSync(
    fileURLToPath(
      new URL('../../src/db/migrations/0078_dkt637_check_pass_time.sql', import.meta.url),
    ),
    'utf8',
  );
  for (const statement of migration.split('--> statement-breakpoint')) {
    if (statement.trim()) db.exec(statement);
  }
  const rows = db.prepare('SELECT id, pass_evidence_at AS at FROM agent_checks').all() as {
    id: string;
    at: string | null;
  }[];
  expect(Object.fromEntries(rows.map((row) => [row.id, row.at]))).toEqual({
    pass_event: '2026-01-03T00:00:00Z',
    evidence_event: '2026-01-04T00:00:00Z',
    renamed_only: null,
    untouched: '2026-01-02T00:00:00Z',
  });
  db.close();
});
