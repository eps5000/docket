/**
 * A fixed calculation that says how fast this machine is right now (DKT-670).
 *
 * It does the kind of work a cold Work page read does: open a database file
 * with an empty page cache, turn rows into objects, compile statements, scan
 * and group, then write and hash a large JSON body. It uses no Docket code and
 * its own made-up rows, so a Docket change can't move it.
 *
 * The mix was chosen from hosted-runner samples: across the AMD and Intel
 * processors GitHub hands out, these parts rise and fall with the Work read.
 * A loop of many tiny statements was tried and left out, because it runs about
 * twice as fast on Intel while Docket does not (docs/decisions/DKT-670.md).
 *
 * Changing anything here changes the unit the speed limits are stated in:
 * measure REFERENCE_PASS_MS and the limits again on hosted runners if you do.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import Database from 'better-sqlite3';

const ROWS = 12_000;
const GROUPS = 120;
const REPEATS = 3;
const LOOPS = 3;

interface Row {
  id: string;
  title: string;
  at: string;
}

export interface Calibration {
  /** Run the calculation once and return its time in ms. */
  pass(): number;
  close(): void;
}

export function createCalibration(): Calibration {
  const dir = mkdtempSync(join(tmpdir(), 'docket-calibration-'));
  const path = join(dir, 'calibration.db');
  const setup = new Database(path);
  setup.exec(`
    CREATE TABLE things (id TEXT PRIMARY KEY, grp INTEGER NOT NULL, state TEXT NOT NULL,
                         title TEXT NOT NULL, body TEXT NOT NULL, at TEXT NOT NULL);
    CREATE INDEX things_grp ON things (grp, at);
  `);
  const insert = setup.prepare('INSERT INTO things VALUES (?, ?, ?, ?, ?, ?)');
  setup.transaction(() => {
    for (let i = 0; i < ROWS; i++)
      insert.run(
        `T-${String(i).padStart(6, '0')}`,
        (i * 7) % GROUPS,
        ['open', 'busy', 'done'][i % 3],
        `Thing ${(i * 7_919) % ROWS}: part ${i} of a fixed calculation`,
        `A fixed body for row ${i}. `.repeat(5),
        new Date(1_700_000_000_000 + ((i * 104_729) % 31_536_000) * 1_000).toISOString(),
      );
  })();
  setup.close();

  // A pass lasts about as long as a cold Work read. A much shorter one can fit
  // between two stalls of a busy or throttled machine, where the read can't,
  // and then the machine looks fast and Docket looks slow.
  const pass = () => {
    const started = performance.now();
    for (let repeat = 0; repeat < REPEATS; repeat++) {
      const db = new Database(path);
      const rows = db.prepare('SELECT * FROM things ORDER BY rowid').all() as Row[];
      for (let loop = 0; loop < LOOPS; loop++) {
        for (let g = 0; g < GROUPS; g++)
          db.prepare(`SELECT id, at FROM things WHERE grp = ${g} ORDER BY at DESC LIMIT 5`).all();
        db.prepare(
          'SELECT grp, state, count(*) AS n, max(body) AS body FROM things GROUP BY grp, state',
        ).all();
        createHash('sha256').update(JSON.stringify(rows)).digest('hex');
      }
      db.close();
    }
    return performance.now() - started;
  };
  // Settle the compiled code, so the first pass that counts is like the rest.
  for (let i = 0; i < 2; i++) pass();
  return { pass, close: () => rmSync(dir, { recursive: true, force: true }) };
}
