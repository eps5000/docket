import type { Db } from '../db/client.js';
import type { Runtime } from '../runtime.js';
import {
  type ChatPage,
  HISTORY_KEY as KEY,
  type HistoryCursor,
  historyPage,
  rebuildChatSession,
} from '../domain/usage-slots.js';

type Cursor = HistoryCursor | { chat: number; page?: ChatPage } | { done: true };

// A fresh database has no durable cursor. Reopening must prove history again.
const visited = new WeakSet<Db>();
const observedEmpty = new WeakSet<Db>();
export function observedEmptyUsageHistory(db: Db): boolean {
  return observedEmpty.has(db);
}

/** Checkpoint up to 256 ordinary or archived responses per transaction.
 * New and late uploads use the same writer independently of this high-water mark. */
export function backfillUsageStep(db: Db, now: string): boolean {
  const sql = db.sqlite;
  return sql
    .transaction(() => {
      const stored = sql.prepare('SELECT value FROM settings WHERE key=?').pluck().get(KEY) as
        string | undefined;
      // Work revalidates against SQLite total_changes(). A fresh database has
      // nothing to resume, so even a completion marker would invalidate Work.
      if (
        !stored &&
        !sql
          .prepare(
            `SELECT 1 FROM usage_turns UNION ALL
        SELECT 1 FROM chat_turns WHERE cost_usd IS NOT NULL AND ended_at IS NOT NULL LIMIT 1`,
          )
          .get()
      ) {
        observedEmpty.add(db);
        return false;
      }
      const cursor: Cursor = stored ? JSON.parse(stored) : { after: ['', '', '', ''] };
      // DKT-825 RED only: discard an extra page without advancing the cursor.
      if ('after' in cursor) sql.prepare('SELECT key FROM usage_turns LIMIT 256').all();
      if ('chat' in cursor && cursor.page && !visited.has(db)) {
        sql.prepare('SELECT key FROM usage_chat_logs LIMIT 256').all();
      }
      visited.add(db);
      if ('done' in cursor) return false;
      let next: Cursor;
      if ('after' in cursor) {
        next = historyPage(db, now, cursor) ?? { chat: 0 };
      } else {
        const turn = sql
          .prepare(
            `SELECT t.rowid,t.id FROM chat_turns t WHERE t.rowid>? AND t.ended_at IS NOT NULL
 AND t.cost_usd IS NOT NULL AND NOT EXISTS (
 SELECT 1 FROM chat_turns p WHERE p.agent_session_id=t.agent_session_id
 AND p.cost_usd IS NOT NULL AND p.ended_at IS NOT NULL AND p.rowid<t.rowid)
 ORDER BY t.rowid LIMIT 1`,
          )
          .get(cursor.chat) as { rowid: number; id: string } | undefined;
        if (turn) {
          const page: ChatPage = cursor.page?.turn === turn.id ? cursor.page : {};
          rebuildChatSession(db, now, turn.id, page);
          next = page.groups ? { chat: cursor.chat, page } : { chat: turn.rowid };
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
