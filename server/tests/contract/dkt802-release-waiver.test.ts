import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectOk, startHarness, type ContractHarness } from './harness.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { acceptedFailedReleaseCheckIds } from '../../src/domain/release.js';
import { API_ROUTES, type ReviewResponse } from '@docket/shared';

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

describe('DKT-802 owner-accepted failed release checks', () => {
  it.each([
    {
      name: 'unapproved second failure despite another approved gap',
      second: 'Warm first text under 10 s is still an unapproved failed check.',
    },
    {
      name: 'incidental ID in a negative gap',
      second: 'The first-text failure ID remains unresolved and is not accepted by this packet.',
    },
  ])('blocks $name', async ({ second }) => {
    const { epic, runId, reviews, checks } = await releaseFixture();
    const { packet, owner } = await acceptPacket(
      epic,
      runId,
      reviews,
      [
        `Short pauses measured 0.79 s; follow-up DKT-635. (Failed check ${checks[0]!.id})`,
        second.replace('ID', checks[1]!.id),
        'Unrelated packet gap: composer spacing needs later work.',
      ],
      [{ check_id: checks[0]!.id, gap_index: 0 }],
    );
    await confirmChecks(epic, packet.packet_id as string, owner, [checks[0]!.id]);
    expect(status(epic)).not.toBe('done');
    expect(state(epic).substatus).toBe('release_checks');
    expect(state(epic).next_action).toContain('Warm first text under 10 s');
    const refused = await h.call('set_status', { id: epic, status: 'done', run_id: runId });
    expect(refused.structuredContent).toMatchObject({ code: 'release_gates' });
    expect(
      sql().prepare('SELECT state, evidence FROM agent_checks WHERE id = ?').get(checks[1]!.id),
    ).toMatchObject({ state: 'fail', evidence: expect.stringContaining('26.9') });
  });

  it('does not infer consent from a packet gap with negative prose and no proposal', async () => {
    const { epic, runId, reviews, checks } = await releaseFixture();
    const { owner } = await acceptPacket(epic, runId, reviews, [
      `Short pauses (target missed): longest 0.79 s and 0.97 s. Follow-up: DKT-635. (Failed check ${checks[0]!.id})`,
      `The first-text failure remains unresolved and is not accepted by this packet. (Failed check ${checks[1]!.id})`,
    ]);
    expect((await readWaivers(owner, epic)).checks).toEqual([]);
    expect(status(epic)).not.toBe('done');
    expect(state(epic).substatus).toBe('release_checks');
    expect(
      sql().prepare('SELECT state, evidence FROM agent_checks WHERE id = ?').get(checks[0]!.id),
    ).toMatchObject({ state: 'fail', evidence: expect.stringContaining('0.79 s') });
  });

  it('stores new packet proposals in the hash and accepts only explicit unchecked owner selections', async () => {
    const { epic, runId, reviews, checks } = await releaseFixture();
    const submitted = expectOk(
      await h.call('submit_packet', {
        id: epic,
        run_id: runId,
        estimate: '5 min',
        built_from_commit: 'a'.repeat(40),
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
        checked: [],
        gaps: [
          `Measured pause above target. (Failed check ${checks[0]!.id})`,
          `Measured first text above target. (Failed check ${checks[1]!.id})`,
        ],
        failed_check_proposals: checks
          .slice(0, 2)
          .map((c, gap_index) => ({ check_id: c.id, gap_index })),
      }),
    ).structured;
    const packetId = submitted.packet_id as string;
    const rows = sql()
      .prepare(
        'SELECT check_id, check_text, check_version, fail_evidence, gap_text, proposal_hash FROM packet_check_waivers WHERE packet_id = ? ORDER BY check_id',
      )
      .all(packetId) as {
      check_id: string;
      check_version: number;
      fail_evidence: string;
      gap_text: string;
      proposal_hash: string;
    }[];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.fail_evidence).toContain('0.79 s');
    expect(rows[1]!.gap_text).toContain(checks[1]!.id);
    expect(rows[0]!.proposal_hash).toBe(rows[1]!.proposal_hash);
    const owner = await ownerApi();
    const waiver = await readWaivers(owner, epic);
    expect(waiver.checks.map((c) => c.consent)).toEqual(['pending', 'pending']);
    const consent = {
      round: 1,
      verdicts: reviews.map((review) => ({ hr_item_id: review.id, kind: 'approve' })),
      accepted_failed_check_ids: checks.slice(0, 2).map((c) => c.id),
      waiver_token: waiver.token,
      expected_waiver_decision_version: waiver.decision_version,
    };
    expect((await owner(`/api/review/${epic}/decisions`, consent)).status).toBe(400);
    expect(status(epic)).not.toBe('done');
    expect(API_ROUTES['review.decide'].undoable).toBe(true);
    expect(API_ROUTES['review.decideWithFailedChecks'].undoable).toBe(false);
    const bearer = await h.server.app.request(
      `${ORIGIN}/api/review/${epic}/decisions-with-failed-checks`,
      {
        method: 'POST',
        headers: {
          origin: ORIGIN,
          authorization: `Bearer ${h.server.runtime.secrets.agentToken()}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(consent),
      },
    );
    expect(bearer.status).toBe(403);
    expect(status(epic)).not.toBe('done');
    expect((await owner(`/api/review/${epic}/decisions-with-failed-checks`, consent)).status).toBe(
      200,
    );
    expect((await owner(`/api/review/${epic}/decisions-with-failed-checks`, consent)).status).toBe(
      409,
    );
    expect(status(epic)).toBe('done');
    expect(
      sql()
        .prepare(
          "SELECT actor_kind FROM events WHERE item_id = ? AND type = 'review.failed_check_waiver_decided'",
        )
        .get(epic),
    ).toEqual({ actor_kind: 'owner' });
    expect(
      sql().prepare('SELECT state, evidence FROM agent_checks WHERE id = ?').get(checks[0]!.id),
    ).toMatchObject({ state: 'fail', evidence: expect.stringContaining('0.79 s') });
  });

  it('rejects bearer-only addenda, duplicate IDs and replay; decline and withdrawal revoke consent', async () => {
    const { epic, runId, reviews, checks } = await releaseFixture();
    const { packet, owner } = await acceptPacket(
      epic,
      runId,
      reviews,
      [`Measured pause. (Failed check ${checks[0]!.id})`, `First text failed ${checks[1]!.id}.`],
      [{ check_id: checks[0]!.id, gap_index: 0 }],
    );
    const waiver = await readWaivers(owner, epic);
    const body = {
      packet_id: packet.packet_id,
      token: waiver.token,
      expected_decision_version: waiver.decision_version,
      check_ids: [checks[0]!.id],
      decision: 'decline',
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
    expect(bearer.status).toBe(403);
    expect(await bearer.json()).toMatchObject({ error: { code: 'forbidden' } });
    expect(
      (
        await postWaiver(owner, epic, {
          ...body,
          check_ids: [checks[0]!.id, checks[0]!.id],
        })
      ).status,
    ).toBe(400);
    expect((await postWaiver(owner, epic, body)).status).toBe(200);
    expect((await postWaiver(owner, epic, body)).status).toBe(409);
    expect([...acceptedFailedReleaseCheckIds(h.server.runtime.db, epic)]).toEqual([]);
    const confirm = { ...body, expected_decision_version: 1, decision: 'confirm' };
    expect((await postWaiver(owner, epic, confirm)).status).toBe(200);
    expect([...acceptedFailedReleaseCheckIds(h.server.runtime.db, epic)]).toEqual([checks[0]!.id]);
    expect(
      (
        await postWaiver(owner, epic, {
          ...confirm,
          expected_decision_version: 2,
          decision: 'withdraw',
        })
      ).status,
    ).toBe(200);
    expect([...acceptedFailedReleaseCheckIds(h.server.runtime.db, epic)]).toEqual([]);
    expect(status(epic)).not.toBe('done');
  });

  it('invalidates consent when failed evidence changes', async () => {
    const { epic, runId, reviews, checks } = await releaseFixture();
    const { packet, owner } = await acceptPacket(
      epic,
      runId,
      reviews,
      [`Measured pause. (Failed check ${checks[0]!.id})`, `First text failed ${checks[1]!.id}.`],
      [{ check_id: checks[0]!.id, gap_index: 0 }],
    );
    await confirmChecks(epic, packet.packet_id as string, owner, [checks[0]!.id]);
    expectOk(
      await h.call('update_check', {
        id: epic,
        check_id: checks[0]!.id,
        state: 'fail',
        evidence: 'New measured peak 0.97 s.',
        run_id: runId,
      }),
    );
    expect([...acceptedFailedReleaseCheckIds(h.server.runtime.db, epic)]).toEqual([]);
    const waiver = await readWaivers(owner, epic);
    expect(waiver.checks[0]!.valid).toBe(false);
    expect(
      (
        await postWaiver(owner, epic, {
          packet_id: packet.packet_id,
          token: waiver.token,
          expected_decision_version: waiver.decision_version,
          check_ids: [checks[0]!.id],
          decision: 'confirm',
        })
      ).status,
    ).toBe(409);
  });

  it('rejects a stale packet and a newer round without reusing old owner consent', async () => {
    const { epic, runId, reviews, checks } = await releaseFixture();
    const { packet, owner } = await acceptPacket(
      epic,
      runId,
      reviews,
      [`Measured pause. (Failed check ${checks[0]!.id})`, `First text failed ${checks[1]!.id}.`],
      [{ check_id: checks[0]!.id, gap_index: 0 }],
    );
    await confirmChecks(epic, packet.packet_id as string, owner, [checks[0]!.id]);
    expect([...acceptedFailedReleaseCheckIds(h.server.runtime.db, epic)]).toEqual([checks[0]!.id]);
    h.server.clock.advance(1000);
    expectOk(await h.call('report_commit', { id: epic, sha: 'b'.repeat(40), run_id: runId }));
    expect([...acceptedFailedReleaseCheckIds(h.server.runtime.db, epic)]).toEqual([]);
    const waiver = await readWaivers(owner, epic);
    expect(
      (
        await postWaiver(owner, epic, {
          packet_id: packet.packet_id,
          token: waiver.token,
          expected_decision_version: waiver.decision_version,
          check_ids: [checks[0]!.id],
          decision: 'confirm',
        })
      ).status,
    ).toBe(409);
    sql()
      .prepare(
        "INSERT INTO packets (id, item_id, round, content_hash, created_by, state, version, created_at, updated_at) VALUES (?, ?, 2, 'new-round', 'producer', 'decided', 1, ?, ?)",
      )
      .run(
        'pkt_newer_round',
        epic,
        h.server.clock.now().toISOString(),
        h.server.clock.now().toISOString(),
      );
    expect([...acceptedFailedReleaseCheckIds(h.server.runtime.db, epic)]).toEqual([]);
  });

  it('keeps after-review and unrelated release gates closed instead of minting consent', async () => {
    const { epic, runId, reviews, checks } = await releaseFixture();
    const { packet, owner } = await acceptPacket(
      epic,
      runId,
      reviews,
      [`Measured pause. (Failed check ${checks[0]!.id})`, `First text failed ${checks[1]!.id}.`],
      [{ check_id: checks[0]!.id, gap_index: 0 }],
    );
    const waiver = await readWaivers(owner, epic);
    const body = {
      packet_id: packet.packet_id,
      token: waiver.token,
      expected_decision_version: waiver.decision_version,
      check_ids: [checks[0]!.id],
      decision: 'confirm',
    };
    sql()
      .prepare("UPDATE agent_checks SET state = 'todo', after_review = 1 WHERE id = ?")
      .run(checks[2]!.id);
    expect((await postWaiver(owner, epic, body)).status).toBe(409);
    expect([...acceptedFailedReleaseCheckIds(h.server.runtime.db, epic)]).toEqual([]);
    sql().prepare("UPDATE agent_checks SET state = 'pass' WHERE id = ?").run(checks[2]!.id);
    sql()
      .prepare('UPDATE items SET known_gaps = ? WHERE id = ?')
      .run(JSON.stringify({ gaps: [{ text: 'Unresolved release issue', settled: null }] }), epic);
    expect((await postWaiver(owner, epic, body)).status).toBe(409);
    expect([...acceptedFailedReleaseCheckIds(h.server.runtime.db, epic)]).toEqual([]);
  });

  it('does not hide an unrelated TODO check with the same text as a measured FAIL check', async () => {
    const { epic, runId, reviews, checks } = await releaseFixture();
    const { packet, owner } = await acceptPacket(
      epic,
      runId,
      reviews,
      [
        `Measured pause. (Failed check ${checks[0]!.id})`,
        `First text remains a separate failed check ${checks[1]!.id}.`,
      ],
      [{ check_id: checks[0]!.id, gap_index: 0 }],
    );
    const waiver = await readWaivers(owner, epic);
    const body = {
      packet_id: packet.packet_id,
      token: waiver.token,
      expected_decision_version: waiver.decision_version,
      check_ids: [checks[0]!.id],
      decision: 'confirm',
    };
    sql()
      .prepare("UPDATE agent_checks SET text = ?, state = 'todo', after_review = 1 WHERE id = ?")
      .run('Event loop pauses under 250 ms', checks[2]!.id);
    expect((await postWaiver(owner, epic, body)).status).toBe(409);
    expect([...acceptedFailedReleaseCheckIds(h.server.runtime.db, epic)]).toEqual([]);
    sql().prepare("UPDATE agent_checks SET state = 'pass' WHERE id = ?").run(checks[2]!.id);
    expect((await postWaiver(owner, epic, body)).status).toBe(200);
  });

  it('does not treat an unrelated approved packet gap as approval for a later failure', async () => {
    const { epic, runId, reviews, checks } = await releaseFixture();
    expectOk(
      await h.call('update_check', {
        id: epic,
        check_id: checks[1]!.id,
        state: 'pass',
        evidence: 'This check passed before the packet was sent.',
        run_id: runId,
      }),
    );
    const submitted = expectOk(
      await h.call('submit_packet', {
        id: epic,
        run_id: runId,
        estimate: '5 min',
        built_from_commit: 'a'.repeat(40),
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
        checked: [],
        gaps: [
          `Accepted measured failure. (Failed check ${checks[0]!.id})`,
          'Composer spacing is unrelated to the first-text check.',
        ],
        failed_check_proposals: [{ check_id: checks[0]!.id, gap_index: 0 }],
      }),
    );
    expectOk(
      await h.call('update_check', {
        id: epic,
        check_id: checks[1]!.id,
        state: 'fail',
        evidence: 'New measurement: first text 26.9 s.',
        run_id: runId,
      }),
    );
    const owner = await ownerApi();
    const accepted = await owner(`/api/review/${epic}/decisions`, {
      round: 1,
      verdicts: reviews.map((review) => ({ hr_item_id: review.id, kind: 'approve' })),
    });
    expect(accepted.status).toBe(200);
    await confirmChecks(epic, submitted.structured.packet_id as string, owner, [checks[0]!.id]);
    expect(status(epic)).not.toBe('done');
    expect(state(epic).next_action).toContain('Warm first text under 10 s');
  });

  it('keeps the owner Done override owner-only while retaining the failed check and review record', async () => {
    const { epic, runId, reviews, checks } = await releaseFixture();
    const { packet, owner } = await acceptPacket(epic, runId, reviews, [
      `Accepted measured failure. (Failed check ${checks[0]!.id})`,
      'Warm first text under 10 s remains unresolved.',
    ]);
    expect(status(epic)).not.toBe('done');
    const agent = await h.call('set_status', {
      id: epic,
      status: 'done',
      override_reason: 'Agent bypass',
      run_id: runId,
    });
    expect(agent.structuredContent).toMatchObject({ code: 'forbidden' });
    const closed = await owner(
      `/api/items/${epic}`,
      {
        status: 'done',
        expected_version: (
          sql().prepare('SELECT version FROM items WHERE id = ?').get(epic) as { version: number }
        ).version,
        override_reason: 'Owner accepts the remaining measured release limit.',
      },
      'PATCH',
    );
    if (closed.status !== 200) throw new Error(JSON.stringify(closed.body));
    expect(closed).toMatchObject({ status: 200 });
    expect(status(epic)).toBe('done');
    expect(
      sql().prepare('SELECT state, evidence FROM agent_checks WHERE id = ?').get(checks[1]!.id),
    ).toMatchObject({ state: 'fail', evidence: expect.stringContaining('26.9') });
    expect(
      sql()
        .prepare('SELECT count(*) AS n FROM review_decisions WHERE packet_id = ? AND kind = ?')
        .get(packet.packet_id, 'approve'),
    ).toEqual({ n: 2 });
    const event = sql()
      .prepare(
        "SELECT data FROM events WHERE item_id = ? AND type = 'item.status_changed' ORDER BY seq DESC LIMIT 1",
      )
      .get(epic) as { data: string };
    expect(JSON.parse(event.data)).toMatchObject({
      override_reason: 'Owner accepts the remaining measured release limit.',
    });
  });
});
