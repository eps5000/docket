import type Database from 'better-sqlite3';
import { withWorkflowStatusWrite } from './status-write-marker.js';

/** Test fixture setup only: seed an arbitrary historical status without a
 * domain event or version change. Production paths use applyTransitions or
 * legacyStatusWrite. */
export function fixtureStatusWrite(sqlite: Database.Database, id: string, status: string): void {
  withWorkflowStatusWrite(sqlite, () => {
    sqlite.prepare('UPDATE items SET status = ? WHERE id = ?').run(status, id);
  });
}
