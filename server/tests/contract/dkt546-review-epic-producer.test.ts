import { afterEach, beforeEach, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
const id = 'RCP-1';
const producer = 'review-producer';
const sql = () => h.server.runtime.db.sqlite;
const version = () =>
  (sql().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }).version;
const packet = () => sql().prepare('SELECT * FROM packets WHERE item_id = ?').get(id);
const claim = { id, agent_label: producer };

beforeEach(async () => {
  h = await startHarness();
  expectOk(await h.call('update_item', { id, expected_version: version(), producer }));
});
afterEach(async () => h.close());

async function review(parked: boolean) {
  if (parked) {
    const branch = 'old/review';
    const run_id = expectOk(
      await h.call('claim_lead', { ...claim, branch, workspace: { path: '/work/review', branch } }),
    ).structured.run_id;
    expectOk(
      await h.call('report_commit', { id, run_id, branch, sha: 'a'.repeat(40), pushed: true }),
    );
    expectOk(await h.call('heartbeat', { run_id, workspace: { dirty: false } }));
    expectOk(await h.call('park_run', { run_id, reason: 'Waiting for owner review' }));
    h.server.clock.advance(121 * 60_000);
  }
  const now = h.server.runtime.clock().toISOString();
  sql().prepare("UPDATE items SET status='review' WHERE id=?").run(id);
  sql()
    .prepare(
      "INSERT INTO packets (id,item_id,round,content_hash,created_by,state,created_at,updated_at) VALUES ('pkt_546',?,1,'original',?,'open',?,?)",
    )
    .run(id, producer, now, now);
  sql().prepare("DELETE FROM links WHERE to_id='RCP-16' AND type='blocks'").run();
  sql()
    .prepare("UPDATE items SET type='Bug',status='ready',from_review=? WHERE id='RCP-16'")
    .run(JSON.stringify({ item_id: id, round: 1, hr_item_id: 'hr_546' }));
}

it.each(['claim', 'takeover', 'owner handoff'])(
  'preserves the open round on %s and lets a worker claim its Bug',
  async (route) => {
    await review(route !== 'claim');
    const original = packet();
    if (route === 'owner handoff') {
      const rt = h.server.runtime;
      const { result } = rt.write.run(
        { actor: OWNER_ACTOR, operation: 'items.handoffEpic', args: {} },
        (w) => rt.services.runs.ownerHandoffEpic(w, { id, expected_version: version() }),
      );
      expect(result).toMatchObject({ status: 'review', lead: null });
      expect(packet()).toEqual(original);
    }
    expect(expectOk(await h.call('claim_lead', claim)).structured.item).toMatchObject({
      status: 'review',
    });
    expect(packet()).toEqual(original);
    expectOk(
      await h.call('claim_lead', { id: 'RCP-16', agent_label: 'bug-worker', producer }, h.b),
    );
    expect(packet()).toEqual(original);
  },
);

it('refuses a copied producer name from another connection', async () => {
  await review(false);
  expectToolError(await h.call('claim_lead', claim, h.b), 'forbidden');
});
