/** DKT-169: the MCP close contract reads DKT-167's exact resource observations. */
import { afterEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { legacyRelease } from '../release-helpers.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';
import { packetArgs } from '../us3-helpers.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function fixture(legacy: boolean) {
  h = await startHarness();
  const db = h.server.runtime.db.sqlite;
  const epic = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: 'Synthetic resource gate',
        status: 'planning',
        outcome_md: 'Release only after cleanup.',
        shared: 'none',
      }),
    ).structured.item as { id: string }
  ).id;
  const release = legacy ? legacyRelease(h.server.runtime.write, epic) : epic;
  const ticket = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Implementation',
        title: 'Synthetic finished ticket',
        status: 'planning',
        epic,
        outcome_md: 'Finish work.',
        shared: 'none',
      }),
    ).structured.item as { id: string }
  ).id;
  db.prepare("UPDATE items SET status = 'ready' WHERE id IN (?, ?)").run(epic, ticket);
  if (legacy) db.prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(release);
  const earlyReleaseRun = legacy
    ? null
    : (expectOk(await h.call('claim_lead', { id: release, agent_label: 'releaser' })).structured
        .run_id as string);
  const ticketRun = expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'worker' }))
    .structured.run_id as string;
  db.prepare("UPDATE items SET status = 'done' WHERE id = ?").run(ticket);
  const releaseRun =
    earlyReleaseRun ??
    (expectOk(await h.call('claim_lead', { id: release, agent_label: 'releaser' })).structured
      .run_id as string);
  db.prepare(
    "UPDATE runs SET state = 'finished', workspace = ?, orchestrator = ? WHERE id = ?",
  ).run(
    JSON.stringify({ path: 'C:/synthetic/tree' }),
    JSON.stringify({ dispatch_id: 'ctx_synthetic' }),
    ticketRun,
  );
  const version = (
    db.prepare('SELECT version FROM items WHERE id = ?').get(epic) as { version: number }
  ).version;
  h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test.postmortem', args: {} }, (w) =>
    h!.server.runtime.services.items.ownerPatch(w, {
      id: epic,
      expected_version: version,
      postmortem: {},
    }),
  );
  const resources = [
    {
      kind: 'worker',
      name: 'ctx_synthetic',
      state: 'present',
      next: 'verify exact custody and release',
    },
    {
      kind: 'process',
      name: 'C:/synthetic/tree',
      state: 'unknown',
      pid: 314,
      next: 'prove parentage through DKT-175; triage unknown candidates without stopping them',
    },
    {
      kind: 'worktree',
      name: 'C:/synthetic/tree',
      state: 'present',
      next: 'verify clean pushed merged state, then remove without force',
    },
    {
      kind: 'folder',
      name: 'C:/synthetic/tree/coverage',
      state: 'present',
      next: 'classify artifact contents and remove inside the configured root',
    },
  ];
  db.prepare(
    "INSERT INTO sync_sources (name, detail, created_at, updated_at) VALUES ('resource-cleanup', ?, ?, ?)",
  ).run(
    JSON.stringify({ rows: { [ticketRun]: { item_id: ticket, resources } } }),
    '2026-11-06T11:00:00.000Z',
    '2026-11-06T11:00:00.000Z',
  );
  return { epic, release, ticket, releaseRun, ticketRun };
}

describe('release resource close contract', () => {
  for (const legacy of [true, false]) {
    it(`${legacy ? 'legacy Release' : 'epic release'} refuses agent close and review with named resources`, async () => {
      const { epic, release, ticket, releaseRun, ticketRun } = await fixture(legacy);
      const close = expectToolError(
        await h!.call('set_status', {
          id: release,
          status: 'done',
          run_id: releaseRun,
        }),
        'release_gates',
      );
      expect(close.details).toMatchObject({
        epic,
        release: legacy ? release : null,
        gates: [expect.objectContaining({ gate: 'resources_remaining' })],
      });
      for (const name of [
        'worker ctx_synthetic',
        'process PID 314',
        'worktree C:/synthetic/tree',
        'folder C:/synthetic/tree/coverage',
      ]) {
        expect(close.message).toContain(`${ticket} ${ticketRun} ${name}`);
      }
      expect(close.message).toContain('prove parentage through DKT-175');
      const review = expectToolError(
        await h!.call(
          'submit_packet',
          packetArgs(release, {
            run_id: releaseRun,
            built_from_commit: 'abc1234',
          }),
        ),
        'release_gates',
      );
      expect(review.message).toContain('ticket resources remain');
    });
  }
});
