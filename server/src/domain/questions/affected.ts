/**
 * What a rule affects (DKT-653, FR-003): Docket works it out, the agent never
 * says it. A rule for a project reaches that project's open epics, a rule for
 * every project those of every project. Open is Planning, Ready, In progress or
 * Review; archived epics are left out. The owner's window lists them all, also
 * epics of a project the owner isn't looking at now.
 */
import { isRuleReach, type QuestionEntryItem, type QuestionReach } from '@docket/shared';
import type { ReadContext } from '../contracts.js';

type Rule = NonNullable<QuestionEntryItem['rule']>;

/** The statuses of an epic that is being planned or built. */
export const OPEN_EPIC_STATUSES = ['planning', 'ready', 'progress', 'review'] as const;

/**
 * The open epics a rule with `reach` from `project` affects: that project's
 * first, then the others by project, each in the order they were made. Empty
 * for a reach that sets no rule.
 */
export function affectedEpics(
  r: ReadContext,
  reach: QuestionReach | null,
  project: string,
): Rule['affected'] {
  if (!isRuleReach(reach)) return [];
  const statuses = OPEN_EPIC_STATUSES.map((s) => `'${s}'`).join(', ');
  return r.db.sqlite
    .prepare(
      `SELECT id AS item_id, title, project_key AS project, status FROM items
       WHERE type = 'Epic' AND archived_at IS NULL AND status IN (${statuses})
         AND (@all OR project_key = @project)
       ORDER BY project_key <> @project, project_key, created_at, id`,
    )
    .all({ all: reach === 'all' ? 1 : 0, project }) as Rule['affected'];
}

/**
 * What the rule replaces, as the owner reads it: the decision's title, or the
 * rule of the question still being asked. Null when it replaces nothing, or
 * when what it named is gone (the agent was told at the time it asked).
 */
export function replacedBy(r: ReadContext, id: string | null): Rule['replaces'] {
  if (id === null) return null;
  const sql = r.db.sqlite;
  const decision = sql.prepare('SELECT title FROM decision_records WHERE id = ?').get(id) as
    { title: string } | undefined;
  if (decision) return { kind: 'decision', id, text: decision.title };
  const question = sql.prepare('SELECT rule, text FROM questions WHERE id = ?').get(id) as
    { rule: string | null; text: string } | undefined;
  return question ? { kind: 'question', id, text: question.rule ?? question.text } : null;
}
