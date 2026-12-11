import { afterEach, describe, expect, it } from 'vitest';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const ok = (result: Awaited<ReturnType<ContractHarness['call']>>) =>
  expectOk(result).structured as Record<string, unknown>;

describe('DKT-408 child run lifecycle', () => {
  it('ending a parent ends its parked child', async () => {
    h = await startHarness();
    ok(await h.call('claim_lead', { id: 'RCP-1', agent_label: 'epic-lead' }));
    const parent = ok(await h.call('claim_lead', { id: 'RCP-17' })).run_id as string;
    const child = ok(
      await h.call('start_run', {
        id: 'RCP-17',
        parent_run_id: parent,
        agent_label: 'read-only-verifier',
      }),
    ).run_id as string;
    ok(await h.call('park_run', { run_id: child, reason: 'Waiting for review', waiting_on: {} }));

    ok(await h.call('finish_run', { run_id: parent, result: 'finished', summary: 'Done.' }));

    const childRow = h.server.runtime.db.sqlite
      .prepare('SELECT state, end_reason FROM runs WHERE id = ?')
      .get(child) as { state: string; end_reason: string | null };
    expect(childRow).toEqual({ state: 'interrupted', end_reason: 'released' });
    const event = h.server.runtime.db.sqlite
      .prepare(
        "SELECT data FROM events WHERE type = 'run.ended' AND json_extract(data, '$.run_id') = ?",
      )
      .get(child) as { data: string } | undefined;
    expect(JSON.parse(event?.data ?? '{}')).toMatchObject({
      run_id: child,
      parent_run_id: parent,
      parent_end_reason: 'finished',
      end_reason: 'released',
    });
  });
});
