/**
 * DKT-789: one rule says whether a box row is this instance's, and every database connection that
 * Docket opens knows it. A connection opened without the instance says so when a box read runs on
 * it; it never counts another instance's boxes as its own.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boxName } from '@docket/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { openDb } from '../../src/db/client.js';
import { ownBox } from '../../src/domain/box-instance.js';

const OURS = 'k3q7m2xa';
const OTHER = 'zzzzzzzz';
const ID = 'dp_01KCV2X9P4T7GQ0M5N8R3S6W1Y';
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

describe('DKT-789 whose box row it is', () => {
  it("is this instance's with no box name yet, or with the name this instance gives its dispatch", () => {
    expect(ownBox(null, ID, OURS)).toBe(true);
    expect(ownBox(boxName(ID, OURS), ID, OURS)).toBe(true);
  });

  it("is not this instance's with another instance's name, an older name, or another dispatch's name", () => {
    expect(ownBox(boxName(ID, OTHER), ID, OURS)).toBe(false);
    expect(ownBox(`docket-dp--${ID.slice(3)}`, ID, OURS)).toBe(false);
    expect(ownBox(boxName('dp_01KCV2X9P4T7GQ0M5N8R3S6W1Z', OURS), ID, OURS)).toBe(false);
  });
});

describe('DKT-789 every connection knows the rule', () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });
  const fresh = () => {
    dir = mkdtempSync(join(tmpdir(), 'dkt789-'));
    return join(dir, 'docket.db');
  };
  const own = (db: ReturnType<typeof openDb>, name: string | null) =>
    db.sqlite.prepare('SELECT docket_own_box(?, ?) AS own').pluck().get(name, ID);

  it('answers in SQL as ownBox does, on a connection opened with the instance', () => {
    const db = openDb(fresh(), { instance: OURS });
    try {
      expect([
        own(db, null),
        own(db, boxName(ID, OURS)),
        own(db, boxName(ID, OTHER)),
        own(db, `docket-dp--${ID.slice(3)}`),
      ]).toEqual([1, 1, 0, 0]);
    } finally {
      db.sqlite.close();
    }
  });

  it('says that the connection has no instance, rather than counting any box, when opened without one', () => {
    const db = openDb(fresh());
    try {
      expect(() => own(db, boxName(ID, OTHER))).toThrow(
        /opened without its Docket instance \(DKT-789\)/,
      );
    } finally {
      db.sqlite.close();
    }
  });

  /**
   * Each place that opens Docket's database, and why it may do so without the instance: none of
   * them runs a box read (the planner's slots, the strip, the weekly cost, the left-behind line, the
   * box Problem). Only the runtime serves routes, and it opens the database with the instance. A
   * new opener fails here until it is added with its reason.
   */
  const OPENERS: Record<string, string> = {
    'server/src/runtime.ts': 'the server: opens with secrets.instanceId()',
    'server/src/db/client.ts': 'openDb itself',
    'server/src/cli/index.ts': 'backup, export and the sample seed: their own SQL and migrations',
    'server/src/cli/export.ts': 'a read-only snapshot for the export archive',
    'server/src/cli/read-only-export.ts': 'a read-only snapshot for the export archive',
    'server/src/jobs/backup.ts': 'backup and restore checks of a snapshot',
    'tools/dkt455-large-rehearsal.sh': 'EXPLAIN of the loss-wake query on a synthetic copy',
    'tools/dkt455-seed-rehearsal.mjs': 'inserts a synthetic fixture',
    'tools/docket-deploy/probe-cutover-events.mjs': 'the workflow engine on a disposable copy',
    'tools/docket-deploy/report-workflow-copy.mjs': 'the workflow engine on a disposable copy',
    'tools/docket-measure/measure.cjs': 'its own read-only counts',
    'tools/docket-measure/measure.test.cjs': "its own test's fixture",
  };
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (name === 'node_modules' || name === 'dist') return [];
      return statSync(path).isDirectory()
        ? files(path)
        : /\.(ts|mjs|cjs|js|sh)$/.test(name)
          ? [path]
          : [];
    });

  it('lists every place that opens the database, and the runtime opens it with the instance', () => {
    const found = [join(ROOT, 'server/src'), join(ROOT, 'tools')]
      .flatMap(files)
      .filter((path) => /\bopenDb\(|new Database\(/.test(readFileSync(path, 'utf8')))
      .map((path) => relative(ROOT, path).replaceAll('\\', '/'))
      .sort();
    expect(found).toEqual(Object.keys(OPENERS).sort());
    expect(readFileSync(join(ROOT, 'server/src/runtime.ts'), 'utf8')).toMatch(
      /openDb\(config\.paths\.db, \{ instance: secrets\.instanceId\(\) \}\)/,
    );
  });
});
