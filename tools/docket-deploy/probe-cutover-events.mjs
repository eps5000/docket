/** Runs only on a disposable restored copy. Each synthetic event is rolled back. */
import { openDb } from '/app/server/dist/db/client.js';
import { loadConfig } from '/app/server/dist/config.js';
import { evaluate } from '/app/server/dist/domain/workflow/engine.js';
import { applyTransitions } from '/app/server/dist/domain/workflow/transitions.js';

const config = loadConfig();
const db = openDb(config.paths.db);
try {
  const rows = db.sqlite
    .prepare(
      `SELECT i.id, i.type, i.status, i.project_key, i.epic_id, i.archived_at
     FROM workflow_cutover_disagreements d JOIN items i ON i.id = d.item_id ORDER BY i.id`,
    )
    .all();
  const choose = (predicate) => rows.find(predicate);
  const cases = [
    ['archived historical ticket', choose((r) => !!r.archived_at), 'note.added'],
    [
      'active historical Done ticket',
      choose((r) => !r.archived_at && r.status === 'done' && r.type !== 'Epic'),
      'github.pr_merged',
    ],
    [
      'active Inbox ticket',
      choose((r) => !r.archived_at && r.status === 'inbox' && r.type !== 'Release'),
      'note.added',
    ],
    [
      'active Ready ticket',
      choose(
        (r) => !r.archived_at && r.status === 'ready' && r.type !== 'Epic' && r.type !== 'Release',
      ),
      'claim.granted',
    ],
    [
      'active Planning ticket',
      choose((r) => !r.archived_at && r.status === 'planning' && r.type !== 'Release'),
      'link.added',
    ],
    ['legacy Release ticket', choose((r) => r.type === 'Release'), 'note.added'],
    ['grandfathered Ready epic GF-228', choose((r) => r.id === 'GF-228'), 'item.status_changed'],
    ['grandfathered Ready epic GF-235', choose((r) => r.id === 'GF-235'), 'item.status_changed'],
  ];
  const result = [];
  for (const [category, row, eventType] of cases) {
    if (!row) throw new Error(`Missing ${category} representative`);
    db.sqlite.exec('BEGIN IMMEDIATE');
    try {
      const event = db.sqlite
        .prepare(
          `INSERT INTO events (at, actor_kind, project_key, item_id, type, summary, mutation_id)
         VALUES (?, 'agent', ?, ?, ?, 'Disposable cutover probe', ?) RETURNING seq`,
        )
        .get(
          new Date().toISOString(),
          row.project_key,
          row.id,
          eventType,
          `cutover_probe_${row.id}`,
        );
      const before = db.sqlite.prepare('SELECT status FROM items WHERE id = ?').get(row.id).status;
      const w = {
        db,
        now: new Date().toISOString(),
        actor: { kind: 'agent', client: 'probe', label: 'probe' },
        update: () => {
          throw new Error('Unexpected status write during cutover probe');
        },
        event: () => {
          throw new Error('Unexpected transition event during cutover probe');
        },
      };
      const transition = applyTransitions(w, [row.id], { event_seq: event.seq }, w.now, config);
      const after = db.sqlite.prepare('SELECT status FROM items WHERE id = ?').get(row.id).status;
      const state = evaluate(db, row.id, w.now, { config });
      result.push({
        category,
        id: row.id,
        event: eventType,
        before,
        after,
        moved: transition.moved.length,
        disagrees: state.flags.disagrees,
      });
    } finally {
      db.sqlite.exec('ROLLBACK');
    }
  }
  console.log(JSON.stringify({ captured: rows.length, probes: result }, null, 2));
} finally {
  db.sqlite.close();
}
