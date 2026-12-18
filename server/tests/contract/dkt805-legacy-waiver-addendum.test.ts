import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectOk, startHarness, type ContractHarness } from './harness.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { acceptedFailedReleaseCheckIds } from '../../src/domain/release.js';
import type { ReviewResponse } from '@docket/shared';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'release' } });
});
afterEach(async () => {
  await h.close();
});

const sql = () => h.server.runtime.db.sqlite;
const status = (id: string) =>
  (sql().prepare('SELECT status FROM items WHERE id = ?').get(id) as { status: string }).status;
const state = (id: string) =>
  evaluate(h.server.runtime.db, id, h.server.runtime.clock().toISOString(), {
    config: h.server.runtime.config,
  });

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

async function confirmChecks(
  epic: string,
  packetId: string,
  owner: Awaited<ReturnType<typeof ownerApi>>,
  checkIds: string[],
) {
  const waiver = await readWaivers(owner, epic);
  expect(waiver.checks.filter((c) => checkIds.includes(c.check_id))).toHaveLength(checkIds.length);
  expect(waiver.checks.every((c) => c.consent === 'pending')).toBe(true);
  const decided = await postWaiver(owner, epic, {
    packet_id: packetId,
    token: waiver.token,
    expected_decision_version: waiver.decision_version,
    check_ids: checkIds,
    decision: 'confirm',
  });
  expect(decided.status).toBe(200);
  return waiver;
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

describe('DKT-805 decided legacy packet addendum', () => {
  it('shows the two exact failed checks but gives no waiver from gaps or review approvals', async () => {
    const { epic, runId, reviews, checks } = await releaseFixture();
    const { packet, owner } = await acceptedLegacyPacket(epic, runId, reviews, checks);
    expect(status(epic)).not.toBe('done');
    expect(state(epic).substatus).toBe('release_checks');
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
});
