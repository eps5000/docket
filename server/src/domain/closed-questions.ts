/** Settle unanswered owner questions when their item closes, including legacy rows. */
import type { StoredQuestion } from './questions/state.js';
import { withdrawQuestion } from './questions/withdraw.js';
import type { WriteContext } from './write.js';

export function withdrawClosedQuestions(w: WriteContext, itemId?: string): string[] {
  const rows = w.db.sqlite
    .prepare(
      `SELECT q.*, i.status
       FROM questions q INDEXED BY questions_one_open
       JOIN items i ON i.id = q.item_id
       WHERE q.answered_at IS NULL AND q.withdrawn_at IS NULL
         AND i.status IN ('done', 'canceled')
         ${itemId ? 'AND q.item_id = ?' : ''}
       ORDER BY q.item_id, q.id LIMIT 100`,
    )
    .all(...(itemId ? [itemId] : [])) as (StoredQuestion & { status: string })[];
  for (const row of rows) {
    const reason = `${row.item_id} is ${row.status}; no owner answer is needed.`;
    withdrawQuestion(w, row, {
      by: 'Docket',
      reason,
      automatic: true,
      summary: `Docket withdrew a question on ${row.item_id}: ${reason}`,
    });
  }
  return rows.map((row) => row.id);
}
