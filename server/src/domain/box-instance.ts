/**
 * DKT-789: whose box row it is. A dispatch's box is this Docket instance's when it has no box name
 * yet (the claim names and reserves it in one write, so no Docket made a box for it), or when its
 * name is the one this instance gives that dispatch (DKT-750). Another instance's name, such as
 * production's rows that a restage restored into docket-dev, and a name from before instances,
 * hold no slot, cost, left-behind line or Problem here; nothing here changes them.
 */
import { dispatchOfBox } from '@docket/shared';
import type Database from 'better-sqlite3';

export function ownBox(boxName: string | null, dispatchId: string, instance: string): boolean {
  return boxName === null || dispatchOfBox(boxName, instance) === dispatchId;
}

/** The SQL form of ownBox, for the box reads: `docket_own_box(d.box_name, d.id)`. */
export const OWN_BOX_FUNCTION = 'docket_own_box';

/**
 * Registers ownBox on a connection, with the instance read once at startup. A connection opened
 * without one (a backup or a tool that runs no box read) says so if a box read ever runs on it,
 * rather than counting any box as its own.
 */
export function bindBoxInstance(sqlite: Database.Database, instance: string | undefined): void {
  sqlite.function(
    OWN_BOX_FUNCTION,
    { deterministic: true },
    (boxName: unknown, dispatchId: unknown) => {
      if (instance === undefined)
        throw new Error(
          'This database connection was opened without its Docket instance (DKT-789), so it cannot tell whose boxes are its own',
        );
      return ownBox(boxName as string | null, String(dispatchId), instance) ? 1 : 0;
    },
  );
}
