/** Run only inside the disposable restored container. No database writes. */
import { createHash } from 'node:crypto';
import { openDb } from '/app/server/dist/db/client.js';
import { loadConfig } from '/app/server/dist/config.js';
import { evaluate } from '/app/server/dist/domain/workflow/engine.js';

const config = loadConfig();
const db = openDb(config.paths.db);
try {
  const rows = db.sqlite
    .prepare(
      'SELECT id, type, status, project_key, epic_id, status_pin, archived_at FROM items ORDER BY id',
    )
    .all();
  const now = new Date().toISOString();
  const failed = [];
  const diff = [];
  const readyEpics = [];
  const agreeingPins = [];
  for (const row of rows) {
    try {
      const state = evaluate(db, row.id, now, { config });
      if (row.status_pin && state.status === row.status) agreeingPins.push(row.id);
      if (state.status !== row.status)
        diff.push({
          id: row.id,
          type: row.type,
          stored: row.status,
          evaluated: state.status,
          step: state.substatus,
          project: row.project_key,
          epic_id: row.epic_id,
          pinned: !!row.status_pin,
          archived: !!row.archived_at,
          grandfathered: state.flags.grandfathered,
        });
      if (row.type === 'Epic' && ['ready', 'progress', 'review', 'done'].includes(row.status))
        readyEpics.push({
          id: row.id,
          stored: row.status,
          evaluated: state.status,
          grandfathered: state.flags.grandfathered,
        });
    } catch (error) {
      failed.push({ id: row.id, error: String(error).slice(0, 160) });
    }
  }
  console.log(
    JSON.stringify(
      {
        groups: config.engineWrites,
        items: rows.length,
        failed,
        diff,
        agreeing_pins: { count: agreeingPins.length, item_ids: agreeingPins },
        ready_epics: readyEpics.length,
        grandfathered: readyEpics.filter((row) => row.grandfathered).length,
        ready_changes: readyEpics.filter((row) => row.stored !== row.evaluated),
        status_hash: createHash('sha256')
          .update(JSON.stringify(rows.map((row) => [row.id, row.status])))
          .digest('hex'),
      },
      null,
      2,
    ),
  );
} finally {
  db.sqlite.close();
}
