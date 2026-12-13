import type { ItemDetailResponse } from '@docket/shared';
import type { Db } from '../db/client.js';

/** The same newest non-withdrawn answer as latest_question_status, even after agent delivery. */
export function latestAnswer(
  db: Db,
  epicId: string,
): NonNullable<ItemDetailResponse['latest_answer']> | undefined {
  const row = db.sqlite
    .prepare(
      `SELECT q.id, q.text, q.answer
       FROM questions q JOIN items i ON i.id = q.item_id
       WHERE q.item_id = ? AND i.type = 'Epic'
         AND q.answered_at IS NOT NULL AND q.withdrawn_at IS NULL
       ORDER BY q.answered_at DESC, q.id DESC LIMIT 1`,
    )
    .get(epicId) as { id: string; text: string; answer: string } | undefined;
  return row ? { question_id: row.id, question: row.text, answer: row.answer } : undefined;
}
