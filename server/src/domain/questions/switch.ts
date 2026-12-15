/**
 * Whether several questions are on for a database (DKT-654). The workflow asks
 * whether the owner holds an item with only the database at hand, so the
 * runtime binds its services here once and `holding` asks the switch through
 * them, as `delivery.ts` does. A database nobody bound (a unit test) has it off.
 * Bound by `db.orm`, which a page's statement cache (`workflowPageDb`) keeps.
 */
import type { Db } from '../../db/client.js';
import type { ServiceDeps } from '../contracts.js';

const bound = new WeakMap<object, Pick<ServiceDeps, 'services'>>();

/** The runtime's services answer for `db` from now on. */
export function bindQuestions(db: Pick<Db, 'orm'>, deps: Pick<ServiceDeps, 'services'>): void {
  bound.set(db.orm, deps);
}

/** Several questions are on for `db`. */
export function severalOn(db: Pick<Db, 'orm'>): boolean {
  const deps = bound.get(db.orm);
  return deps ? deps.services().questions.several() : false;
}
