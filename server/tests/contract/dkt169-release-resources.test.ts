/** DKT-169: the MCP close contract reads DKT-167's exact resource observations. */
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { legacyRelease } from '../release-helpers.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';
import { packetArgs } from '../us3-helpers.js';
import { releaseGates } from '../../src/domain/release.js';
const { settleHeld } = await import(
  /* @vite-ignore */ pathToFileURL(
    join(process.cwd(), '..', 'tools', 'docket-sync', 'sources', 'resource-cleanup.mjs'),
  ).href
);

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
    it.each(['absent', 'never_created'])(
      `${legacy ? 'legacy Release' : 'epic release'} holds until host settlement by %s`,
      async (proofKind) => {
        const { epic, release, ticket, ticketRun } = await fixture(legacy);
        const db = h!.server.runtime.db.sqlite;
        db.prepare('DELETE FROM sync_sources WHERE name = ?').run('resource-cleanup');
        db.prepare('UPDATE runs SET workspace = NULL, orchestrator = NULL WHERE id = ?').run(
          ticketRun,
        );
        const at = h!.server.clock.now().toISOString();
        const identity = {
          kind: 'container' as const,
          host: 'local',
          engine: `eng_${createHash('sha256').update('engine_test').digest('hex').slice(0, 32)}`,
          container_id: 'a'.repeat(64),
          created_at: at,
        };
        db.prepare(
          `INSERT INTO resource_register
          (id, request_key, request_hash, kind, state, custody, item_id, run_id, host_id,
           identity_key, identity, receipt_boundary, lease_holder, lease_expires_at,
           hold_reason, created_at, updated_at)
          VALUES ('rrg_held', 'request_held', '', 'container', 'unknown', 'held', ?, ?, 'local',
                  ?, ?, 'before_use', ?, ?, 'Host outcome unknown', ?, ?)`,
        ).run(
          ticket,
          ticketRun,
          proofKind === 'absent' ? 'exact_identity' : null,
          proofKind === 'absent' ? JSON.stringify(identity) : null,
          ticketRun,
          at,
          at,
          at,
        );
        const item = {
          id: release,
          epic_id: legacy ? epic : null,
          type: legacy ? 'Release' : 'Epic',
        } as const;
        const gate = () => releaseGates(h!.server.runtime.db, h!.server.runtime.config, item);
        const stillHeld = () =>
          expect(
            gate()
              .find((g) => g.gate === 'resources_remaining')
              ?.items.join(' '),
          ).toContain('rrg_held');
        stillHeld();
        const proof =
          proofKind === 'absent'
            ? { result: 'absent' as const, identity }
            : { result: 'never_created' as const, ledger: 'action_not_started' as const };
        const attempt = (request_key: string, observed_at: string, candidate: typeof proof) =>
          h!.server.runtime.write.run(
            { actor: OWNER_ACTOR, operation: 'test.host-settle-rejected', args: {} },
            (w) =>
              h!.server.runtime.services.resourceRegister.settle(w, 'rrg_held', {
                request_key,
                observed_at,
                proof: candidate,
              }),
          );
        expect(() => attempt('request_other', at, proof)).toThrow(/request key/);
        stillHeld();
        // Replaying the wrong intent never turns a later held row into a receipt.
        expect(() => attempt('request_other', at, proof)).toThrow(/request key/);
        stillHeld();
        expect(() =>
          attempt('request_held', new Date(Date.parse(at) - 6 * 60_000).toISOString(), proof),
        ).toThrow(/stale/);
        stillHeld();
        expect(() =>
          attempt('request_held', at, {
            result: 'absent',
            identity: {
              ...identity,
              container_id: 'b'.repeat(64),
            },
          }),
        ).toThrow(/recorded incarnation/);
        stillHeld();
        if (proofKind === 'absent') {
          const target = {
            resource_id: 'rrg_held',
            request_key: 'request_held',
            item_id: ticket,
            run_id: ticketRun,
            ticket_state: 'done',
            kind: 'container',
            state: 'unknown',
            custody: 'held',
            host_id: 'local',
            identity,
            dispatch_id: null,
            pending_transfer_key: null,
            hold_at: at,
          };
          const hostSettle = vi.fn();
          const present = await settleHeld(
            target,
            {},
            '',
            {
              get: async () => ({ settings: { register_targets: [target] } }),
              hostList: async () => ({
                rows: [{ ...target, id: target.resource_id, updated_at: at }],
                next_cursor: null,
              }),
              hostSettle,
            },
            new AbortController().signal,
            {
              docker: async (args: string[]) =>
                args[0] === 'info' ? 'engine_test' : identity.container_id,
            },
          );
          expect(present).toMatchObject({ state: 'triage', reason: 'resource_still_present' });
          expect(hostSettle).not.toHaveBeenCalled();
          stillHeld();
        }
        const settled = h!.server.runtime.write.run(
          { actor: OWNER_ACTOR, operation: 'test.host-settle', args: {} },
          (w) =>
            h!.server.runtime.services.resourceRegister.settle(w, 'rrg_held', {
              request_key: 'request_held',
              observed_at: at,
              proof,
            }),
        ).result;
        expect(settled.state).toBe(proofKind === 'absent' ? 'released' : 'failed');
        expect(gate().some((g) => g.gate === 'resources_remaining')).toBe(false);
      },
    );
    it(`${legacy ? 'legacy Release' : 'epic release'} gates every registered kind and clears released rows`, async () => {
      const { epic, release, releaseRun, ticket, ticketRun } = await fixture(legacy);
      const db = h!.server.runtime.db.sqlite;
      db.prepare('DELETE FROM sync_sources WHERE name = ?').run('resource-cleanup');
      db.prepare('UPDATE runs SET workspace = NULL, orchestrator = NULL WHERE id = ?').run(
        ticketRun,
      );
      const kinds = ['worktree', 'worker', 'process', 'port', 'container', 'temp_dir'];
      for (const kind of kinds) {
        db.prepare(
          `INSERT INTO resource_register
          (id, request_key, request_hash, kind, state, custody, item_id, run_id, host_id,
           receipt_boundary, lease_holder, lease_expires_at, created_at, updated_at)
          VALUES (?, ?, '', ?, 'active', 'exact', ?, ?, 'local', 'after_start', ?, ?, ?, ?)`,
        ).run(
          `rrg_${kind}`,
          `request_${kind}`,
          kind,
          ticket,
          ticketRun,
          ticketRun,
          '2026-12-03T00:00:00.000Z',
          '2026-12-02T00:00:00.000Z',
          '2026-12-02T00:00:00.000Z',
        );
      }
      const item = {
        id: release,
        epic_id: legacy ? epic : null,
        type: legacy ? 'Release' : 'Epic',
      } as const;
      const blocked = releaseGates(h!.server.runtime.db, h!.server.runtime.config, item).find(
        (g) => g.gate === 'resources_remaining',
      );
      expect(blocked?.items).toHaveLength(kinds.length);
      for (const kind of kinds) expect(blocked?.items.join(' ')).toContain(`rrg_${kind}`);
      const agent = expectToolError(
        await h!.call('set_status', {
          id: release,
          status: 'done',
          run_id: releaseRun,
        }),
        'release_gates',
      );
      expect(agent.message).toContain('rrg_container');
      const packet = expectToolError(
        await h!.call(
          'submit_packet',
          packetArgs(release, {
            run_id: releaseRun,
            built_from_commit: 'abc1234',
          }),
        ),
        'release_gates',
      );
      expect(packet.message).toContain('rrg_temp_dir');
      expect(() =>
        h!.server.runtime.write.run(
          { actor: OWNER_ACTOR, operation: 'test.owner-close', args: {} },
          (w) => h!.server.runtime.services.items.setStatus(w, { id: release, status: 'done' }),
        ),
      ).toThrow(/rrg_worktree/);
      db.prepare("UPDATE resource_register SET state = 'released', released_at = ?").run(
        '2026-12-02T12:00:00.000Z',
      );
      expect(
        releaseGates(h!.server.runtime.db, h!.server.runtime.config, item).some(
          (g) => g.gate === 'resources_remaining',
        ),
      ).toBe(false);
      db.prepare(
        `INSERT INTO run_resources (id, run_id, kind, label, locator, started_at, created_at, updated_at)
        VALUES ('rsc_bound', ?, 'process', 'bound', '{}', ?, ?, ?)`,
      ).run(
        ticketRun,
        '2026-12-02T00:00:00.000Z',
        '2026-12-02T00:00:00.000Z',
        '2026-12-02T00:00:00.000Z',
      );
      expect(
        releaseGates(h!.server.runtime.db, h!.server.runtime.config, item)
          .find((g) => g.gate === 'resources_remaining')
          ?.items.join(' '),
      ).toContain('rsc_bound');
      db.prepare('UPDATE run_resources SET released_at = ? WHERE id = ?').run(
        '2026-12-02T12:00:00.000Z',
        'rsc_bound',
      );
      db.prepare(
        `INSERT INTO settings (key, value, created_at, updated_at) VALUES (?, ?, ?, ?)`,
      ).run(
        'resource_register_coverage:process:process',
        JSON.stringify({
          kind: 'process',
          source: 'process',
          complete: false,
          unmatched_count: 1,
          next_actor: 'producer',
        }),
        '2026-12-02T00:00:00.000Z',
        '2026-12-02T00:00:00.000Z',
      );
      expect(
        releaseGates(h!.server.runtime.db, h!.server.runtime.config, item).some(
          (g) => g.gate === 'resources_remaining',
        ),
      ).toBe(false);
    });
  }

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
