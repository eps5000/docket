import { afterEach, describe, expect, it } from 'vitest';
import { startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const target = 'a'.repeat(40);
const newer = 'b'.repeat(40);
const unrelated = 'c'.repeat(40);

describe('DKT-390 conditional waits', () => {
  it('reports an exact production commit or a changed running commit, and ignores an unchanged one', async () => {
    h = await startHarness();
    const runtime = h.server.runtime as typeof h.server.runtime & { appCommit: string | null };
    runtime.appCommit = target;
    const exact = await h.server.request(
      `/agent/changes/wait?until_production=${target}&timeout_s=0&format=text`,
    );
    expect(exact.status).toBe(200);
    expect(await exact.text()).toContain(`changed server_commit=${target}`);

    runtime.appCommit = unrelated;
    const waiting = await h.server.request(
      `/agent/changes/wait?until_production=${target}&since_commit=${unrelated}&timeout_s=0&format=text`,
    );
    expect(waiting.status).toBe(200);
    expect(await waiting.text()).toContain(`timeout server_commit=${unrelated}`);

    runtime.appCommit = newer;
    const bumped = await h.server.request(
      `/agent/changes/wait?until_production=${target}&since_commit=${unrelated}&timeout_s=0&format=text`,
    );
    expect(bumped.status).toBe(200);
    expect(await bumped.text()).toContain(`changed server_commit=${newer}`);
  });

  it('pins the current packet and wakes on its decision after a reconnect', async () => {
    h = await startHarness();
    const sql = h.server.runtime.db.sqlite;
    const now = new Date().toISOString();
    sql.prepare(
      "INSERT INTO packets (id, item_id, round, content_hash, created_by, state, created_at, updated_at) VALUES ('pkt_dkt390', 'RCP-14', 1, 'hash', 'test', 'open', ?, ?)",
    ).run(now, now);

    const first = await h.server.request(
      '/agent/changes/wait?until_decision=RCP-14&timeout_s=0&format=text',
    );
    expect(first.status).toBe(200);
    expect(await first.text()).toContain('timeout decision_ref=pkt_dkt390');

    sql.prepare("UPDATE packets SET state = 'decided' WHERE id = 'pkt_dkt390'").run();
    const resumed = await h.server.request(
      '/agent/changes/wait?until_decision=RCP-14&decision_ref=pkt_dkt390&timeout_s=0&format=text',
    );
    expect(resumed.status).toBe(200);
    expect(await resumed.text()).toContain('changed decision_ref=pkt_dkt390');
    const again = await h.server.request(
      '/agent/changes/wait?until_decision=RCP-14&decision_ref=pkt_dkt390&timeout_s=0&format=text',
    );
    expect(await again.text()).toContain('changed decision_ref=pkt_dkt390');
  });
});
