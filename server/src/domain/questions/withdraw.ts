/**
 * Withdrawing a question (DKT-665): every withdrawal goes through
 * `withdrawQuestion`, the asker's, the owner's dismissal and Docket's own when
 * the item closes or a scope question is out of date. The caller decides
 * whether it may happen (`rights.mayWithdraw`) and what the history says.
 */
import type { ServiceDeps } from '../contracts.js';
import type { ObjectRef, WriteContext } from '../write.js';
import { withdrawn } from './delivery.js';
import { end } from './discuss.js';
import * as records from './records.js';
import { several } from './rules.js';
import type { StoredQuestion } from './state.js';

export interface Withdrawal {
  /** The name for the history; `Docket` when nobody asked for it. */
  by: string;
  reason: string;
  /** The form to keep, when the withdrawal changes it. */
  form?: string | null;
  /** The one line of the event, and what its data says besides the question, `by` and `reason`. */
  summary: string;
  data?: Record<string, unknown>;
}

/**
 * Store it, end its discussion, withdraw its answer's decision and let its run go on, in one
 * event that Undo takes back whole. `deps` carries only the config: Docket's own withdrawals,
 * when an item closes, have no services to give, and the run's rule depends on the switch
 * (DKT-650).
 */
export function withdrawQuestion(
  w: WriteContext,
  deps: Pick<ServiceDeps, 'config'>,
  q: StoredQuestion,
  how: Withdrawal,
): void {
  const { by, reason, form, summary, data } = how;
  const inverse = [
    w.update('questions', q.id, {
      withdrawn_at: w.now,
      withdrawn_by: by,
      withdrawn_reason: reason,
      form,
    }),
    ...end(w, { kind: 'question', id: q.id }, { kind: 'withdrawn', reason }),
    ...withdrawn(w, q, several(deps)),
    // DKT-570: the owner's withdrawn answer takes its decision with it.
    ...records.withdrawn(w, q),
  ];
  // The event is about the run too when its data names it or the run goes on.
  const run = !!data?.run_id || inverse.some((op) => op.table === 'runs');
  const objects: ObjectRef[] = [{ kind: 'question', id: q.id }];
  if (run && q.run_id) objects.push({ kind: 'run', id: q.run_id });
  w.event({
    type: 'question.withdrawn',
    summary,
    item_id: q.item_id,
    project_key: w.require('items', q.item_id).project_key as string,
    data: { question_id: q.id, ...data, withdrawn_by: by, reason },
    objects,
    inverse,
  });
}
