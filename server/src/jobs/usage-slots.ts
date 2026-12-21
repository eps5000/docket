import type { Db } from '../db/client.js';
import type { Runtime } from '../runtime.js';
import { type HistoryCursor, historyPage, rebuildChatSession } from '../domain/usage-slots.js';

const KEY = 'usage_slots_backfill_v1';
type Cursor = HistoryCursor | { chat: number } | { done: true };

/** Commit up to 256 responses in eight groups or one chat turn and its checkpoint together.
 * New and late uploads use the same writer independently of this high-water mark. */
export function backfillUsageStep(db: Db, now: string): boolean {
  const sql = db.sqlite;
  return sql
    .transaction(() => {
      const stored = sql.prepare('SELECT value FROM settings WHERE key=?').pluck().get(KEY) as
        string | undefined;
      const cursor: Cursor = stored ? JSON.parse(stored) : { after: ['', '', '', ''] };
      if ('done' in cursor) return false;
      let next: Cursor;
      if ('after' in cursor) {
        next = historyPage(db, now, cursor) ?? { chat: 0 };
      } else {
        const turn = sql
          .prepare(
            `SELECT rowid,id FROM chat_turns WHERE rowid>? AND ended_at IS NOT NULL ORDER BY rowid LIMIT 1`,
          )
          .get(cursor.chat) as { rowid: number; id: string } | undefined;
        if (turn) {
          rebuildChatSession(db, now, turn.id, true);
          next = { chat: turn.rowid };
        } else next = { done: true };
      }
      sql
        .prepare(
          `INSERT INTO settings(key,value,created_at,updated_at) VALUES (?,?,?,?)
  ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`,
        )
        .run(KEY, JSON.stringify(next), now, now);
      return !('done' in next);
    })
    .immediate();
}

export function startUsageSlots(runtime: Runtime) {
  let timer: ReturnType<typeof setTimeout>;
  function tick() {
    try {
      if (backfillUsageStep(runtime.db, runtime.clock().toISOString()))
        timer = setTimeout(tick, 10);
    } catch {
      runtime.log('Usage history step failed. Retrying in one minute.');
      timer = setTimeout(tick, 60000);
    }
  }
  timer = setTimeout(tick, 1000);
  return { stop: () => clearTimeout(timer) };
}
