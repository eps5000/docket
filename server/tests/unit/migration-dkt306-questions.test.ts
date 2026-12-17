/**
 * Migration dkt306_questions (DKT-646): several questions can be open on one
 * item, and nothing an item already had changes. Every existing row comes
 * through as it was, except that an answered question now names the relay its
 * answer went with.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrateDb, migrationsFolder, openDb, type Db } from '../../src/db/client.js';
import { insertItem, insertProject, tempDir, type TempDir } from '../helpers.js';

const TS = '2026-12-01T00:00:00.000Z';
type Rows = Record<string, unknown>[];
interface Journal {
  entries: { tag: string; when: number }[];
}

const journalOf = (dir: string) =>
  JSON.parse(readFileSync(join(dir, 'meta', '_journal.json'), 'utf8')) as Journal;
const isThisMigration = (entry: { tag: string }) => entry.tag.endsWith('_dkt306_questions');

/** The migrations as they were before this one. */
function beforeFolder(dir: string): string {
  const src = migrationsFolder();
  const out = join(dir, 'migrations-before');
  mkdirSync(join(out, 'meta'), { recursive: true });
  const journal = journalOf(src);
  const at = journal.entries.findIndex(isThisMigration);
  expect(at, 'the migration is in the journal').toBeGreaterThan(0);
  journal.entries = journal.entries.slice(0, at);
  for (const { tag } of journal.entries)
    copyFileSync(join(src, `${tag}.sql`), join(out, `${tag}.sql`));
  writeFileSync(join(out, 'meta', '_journal.json'), JSON.stringify(journal));
  return out;
}

const run = (db: Db, sql: string, ...params: unknown[]) => db.sqlite.prepare(sql).run(...params);

function question(db: Db, id: string, item: string, more: Record<string, unknown> = {}) {
  const row = {
    id,
    item_id: item,
    text: `Question ${id}?`,
    asked_by: 'codex · orca-w3',
    created_at: TS,
    updated_at: TS,
    ...more,
  };
  const keys = Object.keys(row);
  run(
    db,
    `INSERT INTO questions (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
    ...Object.values(row),
  );
}

const LATER = '2026-12-02T00:00:00.000Z';

const relay = (
  db: Db,
  id: string,
  questionId: string,
  coordinator: string,
  { at = TS, state = 'pending' }: { at?: string; state?: string } = {},
) =>
  run(
    db,
    `INSERT INTO question_relays (id, question_id, coordinator, state, attempt_count, version, created_at, updated_at)
     VALUES (?, ?, ?, ?, 0, 1, ?, ?)`,
    id,
    questionId,
    coordinator,
    state,
    at,
    at,
  );

const tables = ['questions', 'question_relays', 'packets', 'decision_records', 'events'] as const;
const snapshot = (db: Db): Record<string, Rows> =>
  Object.fromEntries(
    tables.map((table) => [
      table,
      db.sqlite.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all() as Rows,
    ]),
  );

const NEW = {
  questions: {
    reach: null,
    rule: null,
    rule_replaces: null,
    waits_for: null,
    replaces_id: null,
    agreed: null,
    discussion_at: null,
    discussion_text: null,
    // DKT-608 (0089): this test migrates to the latest schema.
    discussion_told_at: null,
    answer_ready_at: null,
    answer_reach: null,
    decision_id: null,
    revision: 1,
  },
  // DKT-657 (0092): this test migrates to the latest schema.
  packets: { discussion_at: null, discussion_text: null, agreed: null, discussion_told_at: null },
  decision_records: { question_id: null, all_projects: 0, agent_version: 1 },
};

describe('migration dkt306_questions', () => {
  let tmp: TempDir;
  let db: Db;
  let before: Record<string, Rows>;
  beforeEach(() => {
    tmp = tempDir('docket-migrate-');
    db = openDb(join(tmp.dir, 'docket.db'));
    migrate(drizzle(db.sqlite), { migrationsFolder: beforeFolder(tmp.dir) });
    insertProject(db);
    for (const id of ['RCP-1', 'RCP-2', 'RCP-3', 'RCP-4']) insertItem(db, { id });
    question(db, 'q_open', 'RCP-1', { form: '{"context":"Why","options":[]}' });
    question(db, 'q_relayed', 'RCP-2', { answer: 'Per serving', answered_at: TS });
    question(db, 'q_plain', 'RCP-3', {
      answer: 'Chose: Yes',
      answered_at: TS,
      read_by_agent_at: TS,
      answer_choice: '{"option":"Yes","recommended":true,"note":null}',
    });
    question(db, 'q_gone', 'RCP-4', { withdrawn_at: TS, withdrawn_by: 'owner' });
    relay(db, 'qrl_old', 'q_relayed', 'first-coordinator');
    relay(db, 'qrl_new', 'q_relayed', 'second-coordinator', { at: LATER });
    run(
      db,
      `INSERT INTO packets (id, item_id, round, content_hash, created_by, state, version, created_at, updated_at)
       VALUES ('pkt_1', 'RCP-1', 1, 'abcd', 'codex', 'open', 1, ?, ?)`,
      TS,
      TS,
    );
    run(
      db,
      `INSERT INTO decision_records (id, project_key, scope_kind, title, decision_md, authority, author, status, version, created_at, updated_at)
       VALUES ('dec_1', 'RCP', 'project', 'Units', 'Per serving.', 'owner', 'owner', 'active', 1, ?, ?)`,
      TS,
      TS,
    );
    before = snapshot(db);
  });
  afterEach(() => {
    db.sqlite.close();
    tmp.cleanup();
  });

  it('keeps every row as it was and names the relay of each answer', () => {
    migrateDb(db);
    const after = snapshot(db);
    expect(after.question_relays).toEqual(before.question_relays);
    expect(after.events).toEqual(before.events);
    expect(after.packets).toEqual(before.packets!.map((row) => ({ ...row, ...NEW.packets })));
    expect(after.decision_records).toEqual(
      before.decision_records!.map((row) => ({ ...row, ...NEW.decision_records })),
    );
    expect(after.questions).toEqual(
      before.questions!.map((row) => ({
        ...row,
        ...NEW.questions,
        relay_id: row.id === 'q_relayed' ? 'qrl_new' : null,
      })),
    );
    const open = db.sqlite
      .prepare('SELECT id FROM questions WHERE answered_at IS NULL AND withdrawn_at IS NULL')
      .all();
    expect(open).toEqual([{ id: 'q_open' }]);
  });

  it.each<[string, 'answered' | 'open' | 'withdrawn', [string, string, string][], string | null]>([
    ['no relay', 'answered', [], null],
    ['a pending one', 'answered', [['qrl_a', 'pending', TS]], 'qrl_a'],
    ['an acknowledged one', 'answered', [['qrl_a', 'acknowledged', TS]], 'qrl_a'],
    ['only a withdrawn one', 'answered', [['qrl_a', 'withdrawn', TS]], null],
    [
      'a withdrawn one newer than the acknowledged one',
      'answered',
      [
        ['qrl_a', 'acknowledged', TS],
        ['qrl_b', 'withdrawn', LATER],
      ],
      'qrl_a',
    ],
    [
      'a withdrawn one newer than the pending one',
      'answered',
      [
        ['qrl_a', 'pending', TS],
        ['qrl_b', 'withdrawn', LATER],
      ],
      'qrl_a',
    ],
    [
      'two that count: the newest',
      'answered',
      [
        ['qrl_b', 'acknowledged', TS],
        ['qrl_a', 'pending', LATER],
      ],
      'qrl_a',
    ],
    ['a pending one left over without an answer', 'open', [['qrl_a', 'pending', TS]], null],
    [
      'an acknowledged one left over without an answer',
      'open',
      [['qrl_a', 'acknowledged', TS]],
      null,
    ],
    [
      'one left over on a question withdrawn unanswered',
      'withdrawn',
      [['qrl_a', 'pending', TS]],
      null,
    ],
  ])('names the relay of the current answer: %s', (_name, state, relays, named) => {
    insertItem(db, { id: 'RCP-5' });
    question(db, 'q_case', 'RCP-5', {
      ...(state === 'answered' ? { answer: 'Grams.', answered_at: TS } : {}),
      ...(state === 'withdrawn' ? { withdrawn_at: TS, withdrawn_by: 'owner' } : {}),
    });
    for (const [id, relayState, at] of relays)
      relay(db, id, 'q_case', `coordinator-${id}`, { at, state: relayState });
    migrateDb(db);
    expect(db.sqlite.prepare("SELECT relay_id FROM questions WHERE id = 'q_case'").get()).toEqual({
      relay_id: named,
    });
  });

  it('lets an item have several open questions and an answer a second relay', () => {
    expect(() => question(db, 'q_second', 'RCP-1')).toThrow(/UNIQUE/);
    expect(() => relay(db, 'qrl_again', 'q_relayed', 'second-coordinator')).toThrow(/UNIQUE/);
    migrateDb(db);
    question(db, 'q_second', 'RCP-1');
    relay(db, 'qrl_again', 'q_relayed', 'second-coordinator');
    expect(
      db.sqlite
        .prepare('SELECT count(*) AS n FROM questions WHERE item_id = ? AND answered_at IS NULL')
        .get('RCP-1'),
    ).toEqual({ n: 2 });
  });

  it('keeps both indexes by name, for the reads that ask for them', () => {
    migrateDb(db);
    const indexes = db.sqlite
      .prepare('SELECT name, "unique" AS u, partial FROM pragma_index_list(\'questions\')')
      .all();
    expect(indexes).toContainEqual({ name: 'questions_one_open', u: 0, partial: 1 });
    expect(() =>
      db.sqlite
        .prepare(
          'SELECT item_id FROM questions INDEXED BY questions_one_open WHERE answered_at IS NULL AND withdrawn_at IS NULL',
        )
        .all(),
    ).not.toThrow();
    expect(
      db.sqlite
        .prepare('SELECT name, "unique" AS u FROM pragma_index_list(\'question_relays\')')
        .all(),
    ).toContainEqual({ name: 'question_relays_question_coordinator', u: 0 });
  });

  it('checks the reach, and forgets a deleted relay, decision or question instead of failing', () => {
    migrateDb(db);
    expect(() => run(db, "UPDATE questions SET reach = 'team' WHERE id = 'q_open'")).toThrow(
      /CHECK/,
    );
    run(
      db,
      "UPDATE questions SET reach = 'all', decision_id = 'dec_1', replaces_id = 'q_gone' WHERE id = 'q_open'",
    );
    run(db, "UPDATE decision_records SET question_id = 'q_gone' WHERE id = 'dec_1'");
    run(db, "DELETE FROM question_relays WHERE id = 'qrl_new'");
    run(db, "DELETE FROM questions WHERE id = 'q_gone'");
    expect(
      db.sqlite.prepare("SELECT question_id FROM decision_records WHERE id = 'dec_1'").get(),
    ).toEqual({ question_id: null });
    run(db, "DELETE FROM decision_records WHERE id = 'dec_1'");
    expect(
      db.sqlite
        .prepare('SELECT id, decision_id, replaces_id, relay_id FROM questions ORDER BY id LIMIT 3')
        .all(),
    ).toEqual([
      { id: 'q_open', decision_id: null, replaces_id: null, relay_id: null },
      { id: 'q_plain', decision_id: null, replaces_id: null, relay_id: null },
      { id: 'q_relayed', decision_id: null, replaces_id: null, relay_id: null },
    ]);
  });

  it('comes after every earlier migration', () => {
    const { entries } = journalOf(migrationsFolder());
    const at = entries.findIndex(isThisMigration);
    for (const earlier of entries.slice(0, at))
      expect(entries[at]!.when).toBeGreaterThan(earlier.when);
  });
});
