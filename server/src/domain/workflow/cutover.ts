import type { Status } from '@docket/shared';
import type { Config } from '../../config.js';
import type { Db } from '../../db/client.js';
import { evaluate } from './engine.js';

const CAPTURED = 'cutover_disagreements_captured';

/** Capture each disagreement once at the migration boundary. This is a startup
 * write, never a read side effect. Later ordinary events cannot silently turn
 * a historical stored status into a different computed one. */
export function captureCutoverDisagreements(db: Db, config: Config, now: string): number {
  if (db.sqlite.prepare('SELECT 1 FROM workflow_meta WHERE key = ?').get(CAPTURED)) return 0;
  return db.sqlite
    .transaction(() => {
      const rows = db.sqlite.prepare('SELECT id, status FROM items ORDER BY id').all() as {
        id: string;
        status: Status;
      }[];
      const insert = db.sqlite.prepare(
        'INSERT INTO workflow_cutover_disagreements (item_id, stored_status, computed_status) VALUES (?, ?, ?)',
      );
      let count = 0;
      for (const row of rows) {
        const state = evaluate(db, row.id, now, { config });
        if (!state.flags.disagrees) continue;
        insert.run(row.id, row.status, state.status);
        count++;
      }
      db.sqlite.prepare('INSERT INTO workflow_meta (key, value) VALUES (?, ?)').run(CAPTURED, now);
      return count;
    })
    .immediate();
}

/** Manual status changes can move past the snapshot; undo restores its guard. */
export function keepsCutoverStatus(db: Db, itemId: string, status: Status): boolean {
  const row = db.sqlite
    .prepare('SELECT stored_status FROM workflow_cutover_disagreements WHERE item_id = ?')
    .get(itemId) as { stored_status: Status } | undefined;
  return row?.stored_status === status;
}
