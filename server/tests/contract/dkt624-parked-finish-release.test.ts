import { afterEach, describe, expect, it } from 'vitest';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
afterEach(async () => {
  await h?.close();
});

describe.each(['epic left Build', 'legacy cross-epic link'])('DKT-624: %s', (condition) => {
  it.each(['finish_run', 'release_lead'])(
    'allows %s but refuses work and new starts',
    async (action) => {
      h = await startHarness();
      async function create(type: string, epic?: string) {
        const result = expectOk(
          await h.call('create_item', {
            project: 'RCP',
            type,
            title: 'DKT-624 ' + type,
            status: 'planning',
            epic,
          }),
        );
        return (result.structured.item as { id: string }).id;
      }
      const epic = await create('Epic');
      const other = await create('Epic');
      const id = await create('Task', epic);
      const to = await create('Task', epic);
      expectOk(await h.call('link_items', { from: id, to, type: 'blocks' }));
      const sql = h.server.runtime.db.sqlite;
      sql.prepare("UPDATE items SET status = 'ready' WHERE id IN (?, ?, ?)").run(epic, id, to);
      expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }));
      const claim = { id, agent_label: 'implementer' };
      const run_id = expectOk(await h.call('claim_lead', claim)).structured.run_id as string;
      expectOk(await h.call('park_run', { run_id, reason: 'Waiting on review' }));
      const legacy = condition === 'legacy cross-epic link';
      if (legacy) sql.prepare('UPDATE items SET epic_id = ? WHERE id = ?').run(other, to);
      else sql.prepare("UPDATE items SET status = 'planning' WHERE id = ?").run(epic);
      const code = legacy ? 'validation' : 'epic_not_ready';
      const work = expectToolError(
        await h.call('add_note', { id, run_id, text: 'Continuing work' }),
        code,
      );
      if (legacy) expect(work.message).toContain('cross-epic ticket dependency');
      expectToolError(
        await h.call('start_run', { id, parent_run_id: run_id, agent_label: 'verifier' }, h.b),
        code,
      );
      expect(sql.prepare('SELECT state FROM runs WHERE id = ?').get(run_id)).toEqual({
        state: 'parked',
      });
      const exit = { outcome: 'complete' };
      if (action === 'finish_run')
        expectOk(await h.call(action, { run_id, result: 'finished', summary: 'Complete', exit }));
      else expectOk(await h.call(action, { id, run_id, reason: 'Handing back', exit }));
      expect(expectOk(await h.call('get_item', { id })).structured.item).toMatchObject({
        lead: null,
      });
      const refused = expectToolError(await h.call('claim_lead', claim), code);
      if (legacy) expect(refused.message).toContain('cross-epic ticket dependency');
    },
  );
});
