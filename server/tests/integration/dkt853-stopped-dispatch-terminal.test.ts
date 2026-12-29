import { expect, it } from 'vitest';
import { dispatchesService } from '../../src/domain/dispatches.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { sweepOnce } from '../../src/jobs/sweeper.js';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer } from './harness.js';

it('DKT-853: only the stopped start expires when neither runner ever opens a session', async () => {
  const s = createTestServer({ dispatcher: false });
  try {
    const { db, write } = s.runtime;
    insertProject(db);
    for (const id of ['RCP-1', 'RCP-2']) {
      insertItem(db, { id });
      db.sqlite
        .prepare(
          `INSERT INTO dispatches (id,project_key,item_id,role,state,reason,requested_by,created_at,start_open)
         VALUES (?, 'RCP', ?, 'implementer', 'starting', 'Starting', 'docket', ?, 1)`,
        )
        .run('dp_' + id, id, s.clock.now().toISOString());
    }
    write.run({ actor: OWNER_ACTOR, operation: 'test.stop', args: {} }, (w) =>
      dispatchesService.ownerStop(w, 'dp_RCP-1'),
    );
    s.clock.advance(120_000);
    sweepOnce(s.runtime);
    expect(
      db.sqlite
        .prepare('SELECT item_id,state,start_open,end_outcome FROM dispatches ORDER BY item_id')
        .all(),
    ).toEqual([
      { item_id: 'RCP-1', state: 'ended', start_open: 0, end_outcome: 'interrupted' },
      { item_id: 'RCP-2', state: 'starting', start_open: 1, end_outcome: null },
    ]);
  } finally {
    await s.cleanup();
  }
});
