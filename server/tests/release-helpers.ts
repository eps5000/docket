/**
 * DKT-151: epics no longer get a Release ticket and new ones are refused, but
 * epics released through one keep working. Tests of that legacy path insert
 * the Release the way decision 67 generated it.
 */
import { RELEASE_ACCEPT_TEXT, type Status } from '@docket/shared';
import { allocateItemId, newId } from '../src/domain/ids.js';
import { DOCKET_ACTOR } from '../src/domain/release-migration.js';
import type { WritePath } from '../src/domain/write.js';

/** Insert a generated legacy Release in `epic`, as Docket; returns its ID. */
export function legacyRelease(
  write: WritePath,
  epic: string,
  opts: { status?: Status; accept?: boolean; title?: string } = {},
): string {
  return write.run(
    { actor: DOCKET_ACTOR, operation: 'release_migration', args: {}, idempotencyKey: null },
    (w) => {
      const e = w.require('items', epic) as unknown as {
        project_key: string;
        title: string;
        priority: number;
      };
      const id = allocateItemId(w.db.sqlite, e.project_key);
      const status = opts.status ?? 'inbox';
      w.insert('items', {
        id,
        project_key: e.project_key,
        type: 'Release',
        title: opts.title ?? `Release ${e.title}`,
        description_md: `The closing ticket of ${epic}.`,
        outcome_md: '',
        status,
        priority: e.priority,
        epic_id: epic,
        imported: false,
        type_info: JSON.stringify({ generated: true }),
      });
      w.event({
        type: 'item.created',
        summary: `Docket created ${id} Release ${e.title}, the Release of epic ${epic}`,
        item_id: id,
        project_key: e.project_key,
        data: { status, release_of: epic, labels_created: [] },
        objects: [{ kind: 'item', id: epic }],
      });
      // The accept item decision 69 used to add, before DKT-146.
      if (opts.accept) {
        w.insert('hr_items', {
          id: newId('hr', Date.parse(w.now)),
          item_id: id,
          text: RELEASE_ACCEPT_TEXT,
          state: 'declared',
          position: 1,
          added_by: 'Docket',
          kind: 'release_accept',
        });
      }
      return id;
    },
  ).result;
}
