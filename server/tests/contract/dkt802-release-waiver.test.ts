import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectOk, startHarness, type ContractHarness } from './harness.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import { evaluate } from '../../src/domain/workflow/engine.js';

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
  return async (path: string, body: unknown) => {
    const response = await h.server.app.request(`${ORIGIN}${path}`, {
      method: 'POST',
      headers: {
        cookie,
        'x-docket-csrf': cookies.docket_csrf!.value,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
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

describe('DKT-802 owner-accepted failed release checks', () => {
  it('lets the producer/engine close after the owner accepts the packet naming both failed check IDs', async () => {
    const { epic, runId, reviews, checks } = await releaseFixture();
    const packet = expectOk(
      await h.call('submit_packet', {
        id: epic,
        run_id: runId,
        estimate: '5 min',
        built_from_commit: 'a'.repeat(40),
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
        checked: [],
        gaps: [
          `Accepted DKT-635 release limit: failed check ${checks[0]!.id}.`,
          `Accepted DKT-645 release limit: failed check ${checks[1]!.id}.`,
        ],
      }),
    ).structured;
    expect(packet.packet_id).toEqual(expect.any(String));
    const owner = await ownerApi();
    const accepted = await owner(`/api/review/${epic}/decisions`, {
      round: 1,
      verdicts: reviews.map((review) => ({ hr_item_id: review.id, kind: 'approve' })),
    });
    expect(accepted.status).toBe(200);
    expect(status(epic)).toBe('done');
    expect(state(epic).substatus).toBe('released');
    expect(
      sql().prepare('SELECT state, evidence FROM agent_checks WHERE id = ?').get(checks[0]!.id),
    ).toMatchObject({ state: 'fail', evidence: expect.stringContaining('0.79 s') });
    expect(
      sql().prepare('SELECT state, evidence FROM agent_checks WHERE id = ?').get(checks[1]!.id),
    ).toMatchObject({ state: 'fail', evidence: expect.stringContaining('26.9') });
    expect(
      sql()
        .prepare('SELECT count(*) AS n FROM review_decisions WHERE packet_id = ? AND kind = ?')
        .get(packet.packet_id, 'approve'),
    ).toEqual({ n: 2 });
  });
});
