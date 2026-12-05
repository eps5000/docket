import type Database from 'better-sqlite3';

/** Simulates an unapproved helper whose SQL arrives already assembled. */
export function outsideStatusUpdate(
  sqlite: Database.Database,
  statement: string,
  id: string,
): void {
  sqlite.prepare(statement).run('review', id);
}
