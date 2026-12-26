import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as database from '../../src/db/client.js';
import { migrateBefore } from '../migration-baseline.js';
import { tempDir } from '../helpers.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import { reconcileWorkflowBatch } from '../../src/jobs/workflow-reconcile.js';
import { startupHousekeeping } from '../../src/jobs/startup.js';
import { computeFacts } from '../../src/domain/workflow/facts.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { acceptedFailedReleaseCheckIds } from '../../src/domain/release.js';
import type { ReviewResponse } from '@docket/shared';

const env = { DOCKET_ENGINE_WRITES: 'release', DOCKET_PROTECTED_MODE: 'on' };
let tmp: ReturnType<typeof tempDir>;
let h: ContractHarness;
beforeEach(async () => {
  tmp = tempDir('dkt805-');
  h = await startHarness({ env, dataDir: join(tmp.dir, 'data') });
});
afterEach(async () => {
  await h.close();
  tmp.cleanup();
});

const sql = () => h.server.runtime.db.sqlite;
const status = (id: string) =>
  (sql().prepare('SELECT status FROM items WHERE id = ?').get(id) as { status: string }).status;
const state = (id: string) =>
  evaluate(h.server.runtime.db, id, h.server.runtime.clock().toISOString(), {
    config: h.server.runtime.config,
  });

function consentPending(epic: string) {
  const { db, clock, config } = h.server.runtime;
  return computeFacts(db, epic, clock().toISOString(), { config }).legacy_consent_pending;
}

async function ownerApi() {
  const unlock = await h.server.app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  const cookie = `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`;
  return async (path: string, body?: unknown, method = 'POST') => {
    const response = await h.server.app.request(`${ORIGIN}${path}`, {
      method,
      headers: {
        cookie,
        'x-docket-csrf': cookies.docket_csrf!.value,
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
}

async function releaseFixture() {
  const epic = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: 'Reviewed release with measured failures',
        status: 'planning',
        outcome_md: 'Close after explicit owner acceptance of named failed checks.',
        acceptance: ['The release record stays truthful.'],
      }),
    ).structured.item as { id: string }
  ).id;
  const ticket = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Implementation',
        title: 'Completed release build',
        epic,
        status: 'planning',
        outcome_md: 'Complete the release build.',
        acceptance: ['The build is complete.'],
        shared: 'none',
      }),
    ).structured.item as { id: string }
  ).id;
  const runId = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }))
    .structured.run_id as string;
  sql().prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)').run(epic);
  sql().prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(epic);
  sql().prepare("UPDATE items SET status = 'done' WHERE id = ?").run(ticket);
  const reviews = expectOk(
    await h.call('declare_human_review', {
      id: epic,
      items: ['Accept the measured release gaps', 'Accept the release journey'],
      run_id: runId,
    }),
  ).structured.human_review as { id: string }[];
  const checks = expectOk(
    await h.call('set_checks', {
      id: epic,
      run_id: runId,
      checks: [
        {
          text: 'Event loop pauses under 250 ms',
          state: 'fail',
          evidence: 'Measured peak 0.79 s; 25 answers over 250 ms (DKT-635).',
          after_review: true,
        },
        {
          text: 'Warm first text under 10 s',
          state: 'fail',
          evidence: 'Measured 26.9 and 25.1 s (DKT-645).',
          after_review: true,
        },
        {
          text: 'Review environment journey',
          state: 'pass',
          evidence: 'Observed on docket-dev after Build.',
        },
      ],
    }),
  ).structured.checks as { id: string }[];
  return { epic, runId, reviews, checks };
}

async function acceptPacket(
  epic: string,
  runId: string,
  reviews: { id: string }[],
  gaps: string[],
  proposals: { check_id: string; gap_index: number }[] = [],
) {
  const packet = expectOk(
    await h.call('submit_packet', {
      id: epic,
      run_id: runId,
      estimate: '5 min',
      built_from_commit: 'a'.repeat(40),
      how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
      checked: [],
      gaps,
      failed_check_proposals: proposals,
    }),
  ).structured;
  const owner = await ownerApi();
  const accepted = await owner(`/api/review/${epic}/decisions`, {
    round: 1,
    verdicts: reviews.map((review) => ({ hr_item_id: review.id, kind: 'approve' })),
  });
  expect(accepted.status).toBe(200);
  return { packet, owner };
}

type OwnerApi = Awaited<ReturnType<typeof ownerApi>>;
type Waiver = NonNullable<ReviewResponse['packet']['failed_check_waivers']>;
async function readWaivers(owner: OwnerApi, epic: string): Promise<Waiver> {
  const read = await owner(`/api/review/${epic}`, undefined, 'GET');
  expect(read.status).toBe(200);
  return (read.body.packet as { failed_check_waivers: Waiver }).failed_check_waivers;
}
const postWaiver = (owner: OwnerApi, epic: string, body: unknown) =>
  owner(`/api/review/${epic}/failed-check-waivers`, body);

async function acceptedLegacyPacket(
  epic: string,
  runId: string,
  reviews: { id: string }[],
  checks: { id: string }[],
) {
  const result = await acceptPacket(epic, runId, reviews, [
    `Short pauses reached 0.79 s. Follow-up: DKT-635. (Failed check ${checks[0]!.id})`,
    `First words took 26.9 s. Follow-up: DKT-645. (Failed check ${checks[1]!.id})`,
  ]);
  // The old packet format had no typed proposals. Keep its decided packet and
  // owner decisions intact while exercising the migration boundary.
  sql()
    .prepare(
      "UPDATE events SET data = json_remove(data, '$.failed_check_proposals') WHERE type = 'packet.submitted' AND json_extract(data, '$.packet_id') = ?",
    )
    .run(result.packet.packet_id);
  return result;
}

async function openLegacyPacket(epic: string, runId: string, checks: { id: string }[]) {
  const packet = expectOk(
    await h.call('submit_packet', {
      id: epic,
      run_id: runId,
      estimate: '5 min',
      built_from_commit: 'a'.repeat(40),
      how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
      checked: [],
      gaps: [
        `Short pauses reached 0.79 s. (Failed check ${checks[0]!.id})`,
        `First words took 26.9 s. (Failed check ${checks[1]!.id})`,
      ],
      failed_check_proposals: [],
    }),
  ).structured;
  sql()
    .prepare(
      "UPDATE events SET data = json_remove(data, '$.failed_check_proposals') WHERE type = 'packet.submitted' AND json_extract(data, '$.packet_id') = ?",
    )
    .run(packet.packet_id);
  return { packet, owner: await ownerApi() };
}

describe('DKT-805 decided legacy packet addendum', () => {
  it('rejects combined review and legacy consent before recording any ordinary review decision', async () => {
    const { epic, runId, reviews, checks } = await releaseFixture();
    const { packet, owner } = await openLegacyPacket(epic, runId, checks);
    const waiver = await readWaivers(owner, epic);
    const combined = await owner(`/api/review/${epic}/decisions-with-failed-checks`, {
      round: 1,
      verdicts: reviews.map((review) => ({ hr_item_id: review.id, kind: 'approve' })),
      accepted_failed_check_ids: checks.slice(0, 2).map((check) => check.id),
      waiver_token: waiver.token,
      expected_waiver_decision_version: waiver.decision_version,
    });
    expect(combined.status).toBe(409);
    expect(
      sql()
        .prepare('SELECT count(*) AS n FROM review_decisions WHERE packet_id = ?')
        .get(packet.packet_id),
    ).toEqual({ n: 0 });
    expect(sql().prepare('SELECT state FROM packets WHERE id = ?').get(packet.packet_id)).toEqual({
      state: 'open',
    });
  });

  it('offers legacy candidates only after a separate ordinary, undoable review decision', async () => {
    const { epic, runId, reviews, checks } = await releaseFixture();
    const { packet, owner } = await openLegacyPacket(epic, runId, checks);
    expect((await readWaivers(owner, epic)).checks).toEqual([]);
    expect(consentPending(epic)).toBe(false);
    expect(state(epic).substatus).toBe('owner_review');
    const ordinary = await owner(`/api/review/${epic}/decisions`, {
      round: 1,
      verdicts: reviews.map((review) => ({ hr_item_id: review.id, kind: 'approve' })),
    });
    expect(ordinary.status).toBe(200);
    expect(sql().prepare('SELECT state FROM packets WHERE id = ?').get(packet.packet_id)).toEqual({
      state: 'decided',
    });
    expect((await readWaivers(owner, epic)).checks.map((check) => check.source)).toEqual([
      'legacy_candidate',
      'legacy_candidate',
    ]);
    const undone = await owner(`/api/mutations/${String(ordinary.body.mutation_id)}/undo`, {});
    expect(undone.status).toBe(200);
    expect(sql().prepare('SELECT state FROM packets WHERE id = ?').get(packet.packet_id)).toEqual({
      state: 'open',
    });
    expect((await readWaivers(owner, epic)).checks).toEqual([]);
    expect(consentPending(epic)).toBe(false);
    expect(state(epic).substatus).toBe('owner_review');
  });

  it.each(['startup', 'upgrade'])(
    'DKT-824 keeps DKT-307 in Review on %s and restart',
    async (mode) => {
      const waiverSchema = () =>
        sql()
          .prepare("SELECT sql FROM sqlite_master WHERE name = 'packet_check_waivers'")
          .pluck()
          .get();
      if (mode === 'upgrade') {
        // Seed on the actual pre-addendum schema. Both subsequent cold opens
        // use createRuntime's unmodified migrator on this populated database.
        await h.close();
        const baseline = vi
          .spyOn(database, 'migrateDb')
          .mockImplementationOnce((db) =>
            migrateBefore(db, tmp.dir, '0096_dkt805_legacy_packet_addendum'),
          );
        try {
          h = await startHarness({ env, dataDir: join(tmp.dir, 'legacy') });
        } finally {
          baseline.mockRestore();
        }
        expect(database.migrationStatus(h.server.runtime.db).current).toBe(false);
        expect(waiverSchema()).not.toContain('owner_addendum');
      }
      const dataDir = h.server.dataDir;
      const { epic, runId, reviews, checks } = await releaseFixture();
      const { packet, owner } = await acceptedLegacyPacket(epic, runId, reviews, checks);
      // The fixture uses grandfathering to bypass planning. Production reconciliation
      // must actually visit the restored v28 epic, not skip a protected row.
      sql().prepare('DELETE FROM workflow_grandfathered WHERE epic_id = ?').run(epic);
      sql().prepare("UPDATE items SET status = 'review', version = 28 WHERE id = ?").run(epic);
      const snapshot = () => ({
        packet: sql().prepare('SELECT * FROM packets WHERE id = ?').get(packet.packet_id),
        decisions: sql()
          .prepare('SELECT * FROM review_decisions WHERE packet_id = ? ORDER BY id')
          .all(packet.packet_id),
        failures: sql()
          .prepare(
            "SELECT * FROM agent_checks WHERE item_id = ? AND after_review = 1 AND state = 'fail' ORDER BY id",
          )
          .all(epic),
      });
      const before = snapshot();
      expect(before.packet).toMatchObject({ state: 'decided' });
      expect(before.decisions.map((d) => (d as { kind: string }).kind)).toEqual([
        'approve',
        'approve',
      ]);
      expect(before.failures).toHaveLength(2);
      const waiver = await readWaivers(owner, epic);
      expect(waiver.checks.map((c) => c.consent)).toEqual(['pending', 'pending']);

      for (let pass = 0; pass < 2; pass++) {
        await h.close();
        h = await startHarness({ env, dataDir, seed: false });
        expect(database.migrationStatus(h.server.runtime.db).current).toBe(true);
        expect(waiverSchema()).toContain('owner_addendum');
        await startupHousekeeping(h.server.runtime);
        const batch = reconcileWorkflowBatch(h.server.runtime, {
          after: '',
          limit: 25,
          reason: 'startup',
        });
        expect(batch.after).toBe(epic);
        expect(batch.moved).toEqual([]);
        expect(consentPending(epic)).toBe(true);
        expect(status(epic)).toBe('review');
        expect(state(epic)).toMatchObject({
          status: 'review',
          substatus: 'owner_review',
          next_owner: 'owner',
        });
        expect(snapshot()).toEqual(before);
        expect(await readWaivers(await ownerApi(), epic)).toEqual(waiver);
        expect([...acceptedFailedReleaseCheckIds(h.server.runtime.db, epic)]).toEqual([]);
      }
    },
  );

  it.each(['nonlegacy', 'todo', 'unapproved'] as const)(
    'releases Review to ordinary checks for %s work',
    async (kind) => {
      const { epic, runId, reviews, checks } = await releaseFixture();
      if (kind === 'nonlegacy') {
        await acceptPacket(
          epic,
          runId,
          reviews,
          checks.slice(0, 2).map((c) => 'Measured failure. (Failed check ' + c.id + ')'),
        );
      } else {
        const { packet } = await acceptedLegacyPacket(epic, runId, reviews, checks);
        if (kind === 'todo')
          sql()
            .prepare(
              "UPDATE agent_checks SET state = 'todo' WHERE item_id = ? AND after_review = 1",
            )
            .run(epic);
        else
          sql()
            .prepare('DELETE FROM review_decisions WHERE packet_id = ? AND hr_item_id = ?')
            .run(packet.packet_id, reviews[0]!.id);
      }
      sql().prepare('DELETE FROM workflow_grandfathered WHERE epic_id = ?').run(epic);
      sql().prepare("UPDATE items SET status = 'review' WHERE id = ?").run(epic);
      expect(consentPending(epic)).toBe(false);
      expect(state(epic).substatus).toBe('release_checks');
      expect(
        reconcileWorkflowBatch(h.server.runtime, { after: '', limit: 25, reason: 'startup' }).moved,
      ).toEqual([{ id: epic, from: 'review', to: 'progress' }]);
    },
  );

  it('shows the two exact failed checks but gives no waiver from gaps or review approvals', async () => {
    const { epic, runId, reviews, checks } = await releaseFixture();
    const { packet, owner } = await acceptedLegacyPacket(epic, runId, reviews, checks);
    expect(status(epic)).not.toBe('done');
    expect(state(epic).substatus).toBe('owner_review');
    expect([...acceptedFailedReleaseCheckIds(h.server.runtime.db, epic)]).toEqual([]);
    expect(
      sql().prepare('SELECT state, evidence FROM agent_checks WHERE id = ?').get(checks[0]!.id),
    ).toMatchObject({ state: 'fail', evidence: expect.stringContaining('0.79 s') });
    expect(
      sql().prepare('SELECT state, evidence FROM agent_checks WHERE id = ?').get(checks[1]!.id),
    ).toMatchObject({ state: 'fail', evidence: expect.stringContaining('26.9') });
    expect(
      sql()
        .prepare('SELECT count(*) AS n FROM review_decisions WHERE packet_id = ?')
        .get(packet.packet_id),
    ).toEqual({ n: 2 });
    const waiver = await readWaivers(owner, epic);
    expect(waiver.checks.map((check) => [check.check_id, check.consent])).toEqual([
      [checks[0]!.id, 'pending'],
      [checks[1]!.id, 'pending'],
    ]);
    expect(waiver.checks[0]!.fail_evidence).toContain('0.79 s');
    expect(waiver.checks[1]!.gap_text).toContain('DKT-645');
  });

  it('closes only after a separate owner confirmation and preserves the decided record', async () => {
    const { epic, runId, reviews, checks } = await releaseFixture();
    const { packet, owner } = await acceptedLegacyPacket(epic, runId, reviews, checks);
    const original = {
      packet: sql()
        .prepare('SELECT content_hash, gaps, state FROM packets WHERE id = ?')
        .get(packet.packet_id),
      checks: checks
        .slice(0, 2)
        .map((c) =>
          sql()
            .prepare('SELECT state, evidence, text, version FROM agent_checks WHERE id = ?')
            .get(c.id),
        ),
      decisions: sql()
        .prepare(
          'SELECT hr_item_id, kind FROM review_decisions WHERE packet_id = ? ORDER BY hr_item_id',
        )
        .all(packet.packet_id),
    };
    const waiver = await readWaivers(owner, epic);
    expect(waiver.checks.map((c) => c.source)).toEqual(['legacy_candidate', 'legacy_candidate']);
    const body = {
      packet_id: packet.packet_id,
      token: waiver.token,
      expected_decision_version: waiver.decision_version,
      check_ids: checks.slice(0, 2).map((c) => c.id),
      decision: 'confirm',
    };
    expect((await postWaiver(owner, epic, body)).status).toBe(200);
    expect((await postWaiver(owner, epic, body)).status).toBe(409);
    expect(status(epic)).toBe('done');
    expect(consentPending(epic)).toBe(false);
    expect([...acceptedFailedReleaseCheckIds(h.server.runtime.db, epic)]).toEqual(body.check_ids);
    expect(
      sql()
        .prepare('SELECT content_hash, gaps, state FROM packets WHERE id = ?')
        .get(packet.packet_id),
    ).toEqual(original.packet);
    expect(
      checks
        .slice(0, 2)
        .map((c) =>
          sql()
            .prepare('SELECT state, evidence, text, version FROM agent_checks WHERE id = ?')
            .get(c.id),
        ),
    ).toEqual(original.checks);
    expect(
      sql()
        .prepare(
          'SELECT hr_item_id, kind FROM review_decisions WHERE packet_id = ? ORDER BY hr_item_id',
        )
        .all(packet.packet_id),
    ).toEqual(original.decisions);
    expect(
      sql()
        .prepare(
          'SELECT DISTINCT source, packet_content_hash FROM packet_check_waivers WHERE packet_id = ?',
        )
        .all(packet.packet_id),
    ).toEqual([
      {
        source: 'owner_addendum',
        packet_content_hash: (original.packet as { content_hash: string }).content_hash,
      },
    ]);
    expect(
      sql()
        .prepare(
          "SELECT actor_kind FROM events WHERE item_id = ? AND type = 'review.failed_check_waiver_decided'",
        )
        .get(epic),
    ).toEqual({ actor_kind: 'owner' });
  });

  it('decline, withdrawal and a later confirmation each require a fresh owner action', async () => {
    const { epic, runId, reviews, checks } = await releaseFixture();
    const { packet, owner } = await acceptedLegacyPacket(epic, runId, reviews, checks);
    const first = await readWaivers(owner, epic);
    const base = {
      packet_id: packet.packet_id,
      token: first.token,
      expected_decision_version: 0,
      check_ids: [checks[0]!.id],
    };
    expect((await postWaiver(owner, epic, { ...base, decision: 'decline' })).status).toBe(200);
    expect((await postWaiver(owner, epic, { ...base, decision: 'confirm' })).status).toBe(409);
    expect([...acceptedFailedReleaseCheckIds(h.server.runtime.db, epic)]).toEqual([]);
    expect(
      (
        await postWaiver(owner, epic, {
          ...base,
          expected_decision_version: 1,
          decision: 'confirm',
        })
      ).status,
    ).toBe(200);
    expect([...acceptedFailedReleaseCheckIds(h.server.runtime.db, epic)]).toEqual([checks[0]!.id]);
    expect(
      (
        await postWaiver(owner, epic, {
          ...base,
          expected_decision_version: 2,
          decision: 'withdraw',
        })
      ).status,
    ).toBe(200);
    expect([...acceptedFailedReleaseCheckIds(h.server.runtime.db, epic)]).toEqual([]);
    expect(status(epic)).not.toBe('done');
  });

  it('rejects changed evidence, stale token and agent bearer before recording an addendum', async () => {
    const { epic, runId, reviews, checks } = await releaseFixture();
    const { packet, owner } = await acceptedLegacyPacket(epic, runId, reviews, checks);
    const waiver = await readWaivers(owner, epic);
    const body = {
      packet_id: packet.packet_id,
      token: waiver.token,
      expected_decision_version: 0,
      check_ids: [checks[0]!.id],
      decision: 'confirm',
    };
    const bearer = await h.server.app.request(`${ORIGIN}/api/review/${epic}/failed-check-waivers`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        authorization: `Bearer ${h.server.runtime.secrets.agentToken()}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    expect(bearer.status).toBe(401);
    sql()
      .prepare('UPDATE agent_checks SET evidence = ? WHERE id = ?')
      .run('Re-measured 1.2 s.', checks[0]!.id);
    expect((await postWaiver(owner, epic, body)).status).toBe(409);
    expect(
      sql()
        .prepare('SELECT count(*) AS n FROM packet_check_waivers WHERE packet_id = ?')
        .get(packet.packet_id),
    ).toEqual({ n: 0 });
    expect(status(epic)).not.toBe('done');
  });

  it('does not turn a future packet without proposals into a legacy addendum', async () => {
    const { epic, runId, reviews, checks } = await releaseFixture();
    const { packet, owner } = await acceptPacket(epic, runId, reviews, [
      `Pause missed. (Failed check ${checks[0]!.id})`,
      `First text missed. (Failed check ${checks[1]!.id})`,
    ]);
    expect((await readWaivers(owner, epic)).checks).toEqual([]);
    expect(consentPending(epic)).toBe(false);
    expect(state(epic).substatus).toBe('release_checks');
    expect(
      (
        await postWaiver(owner, epic, {
          packet_id: packet.packet_id,
          token: 'invented',
          expected_decision_version: 0,
          check_ids: [checks[0]!.id],
          decision: 'confirm',
        })
      ).status,
    ).toBe(409);
  });

  it.each(['gap', 'newer packet', 'later Build commit'] as const)(
    'rejects a %s after the owner displayed the legacy snapshot',
    async (change) => {
      const { epic, runId, reviews, checks } = await releaseFixture();
      const { packet, owner } = await acceptedLegacyPacket(epic, runId, reviews, checks);
      const waiver = await readWaivers(owner, epic);
      const body = {
        packet_id: packet.packet_id,
        token: waiver.token,
        expected_decision_version: 0,
        check_ids: [checks[0]!.id],
        decision: 'confirm',
      };
      if (change === 'gap')
        sql()
          .prepare('UPDATE packets SET gaps = ? WHERE id = ?')
          .run(
            JSON.stringify([
              `Changed measurement. (Failed check ${checks[0]!.id})`,
              `First words took 26.9 s. (Failed check ${checks[1]!.id})`,
            ]),
            packet.packet_id,
          );
      else if (change === 'newer packet')
        sql()
          .prepare(
            `INSERT INTO packets (id, item_id, round, content_hash, created_by, state, created_at, updated_at)
          SELECT 'pkt_newer', item_id, round + 1, content_hash, created_by, 'decided', created_at, updated_at
          FROM packets WHERE id = ?`,
          )
          .run(packet.packet_id);
      else
        sql()
          .prepare(
            `INSERT INTO commits (id, item_id, sha, reported_by, reported_at, created_at, updated_at)
          VALUES ('cmt_later', ?, ?, 'agent', '9999-01-01T00:00:00.000Z', '9999-01-01T00:00:00.000Z', '9999-01-01T00:00:00.000Z')`,
          )
          .run(epic, 'b'.repeat(40));
      expect((await postWaiver(owner, epic, body)).status).toBe(409);
      if (change !== 'gap') expect(consentPending(epic)).toBe(false);
      expect(
        sql()
          .prepare('SELECT count(*) AS n FROM packet_check_waivers WHERE packet_id = ?')
          .get(packet.packet_id),
      ).toEqual({ n: 0 });
      expect([...acceptedFailedReleaseCheckIds(h.server.runtime.db, epic)]).toEqual([]);
    },
  );
});
