/** Settle unanswered owner questions when their item closes, including legacy rows. */
import type { WriteContext } from './write.js';

interface OpenClosedQuestion {
  id: string;
  item_id: string;
  project_key: string;
  status: string;
}

export function withdrawClosedQuestions(w: WriteContext, itemId?: string): string[] {
  const rows = w.db.sqlite
    .prepare(
      `SELECT q.id, q.item_id, i.project_key, i.status
       FROM questions q INDEXED BY questions_one_open
       JOIN items i ON i.id = q.item_id
       WHERE q.answered_at IS NULL AND q.withdrawn_at IS NULL
         AND i.status IN ('done', 'canceled')
         ${itemId ? 'AND q.item_id = ?' : ''}
       ORDER BY q.item_id, q.id LIMIT 100`,
    )
    .all(...(itemId ? [itemId] : [])) as OpenClosedQuestion[];
  for (const row of rows) {
    const reason = `${row.item_id} is ${row.status}; no owner answer is needed.`;
    const inverse = w.update('questions', row.id, {
      withdrawn_at: w.now,
      withdrawn_by: 'Docket',
      withdrawn_reason: reason,
    });
    w.event({
      type: 'question.withdrawn',
      summary: `Docket withdrew a question on ${row.item_id}: ${reason}`,
      item_id: row.item_id,
      project_key: row.project_key,
      data: { question_id: row.id, withdrawn_by: 'Docket', reason },
      objects: [{ kind: 'question', id: row.id }],
      inverse: [inverse],
    });
  }
  return rows.map((row) => row.id);
}
