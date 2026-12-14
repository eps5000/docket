import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { computeFacts, pageTicketFacts } from '../../src/domain/workflow/facts.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning,build,release' } });
});
afterEach(() => h.close());

const db = () => h.server.runtime.db.sqlite;
const now = () => h.server.runtime.clock().toISOString();
const status = (id: string) =>
  (db().prepare('SELECT status FROM items WHERE id = ?').get(id) as { status: string }).status;
const version = (id: string) =>
  (db().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }).version;

async function epicInReview() {
  const epic = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: 'Release review',
        status: 'planning',
        outcome_md: 'Ship a verified result.',
        acceptance: ['Result is verified.'],
      }),
    ).structured.item as { id: string }
  ).id;
  const prior = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Implementation',
        epic,
        title: 'Completed release work',
        outcome_md: 'Deliver prior work.',
        acceptance: ['Prior work is done.'],
        shared: 'none',
      }),
    ).structured.item as { id: string }
  ).id;
  db().prepare("UPDATE items SET status = 'done' WHERE id = ?").run(prior);
  db().prepare("UPDATE items SET status = 'review' WHERE id = ?").run(epic);
  db()
    .prepare(
      "INSERT INTO agent_checks (id, item_id, position, text, state, evidence, pass_evidence_at, added_by, created_at, updated_at) VALUES (?, ?, 0, 'Integrated journey on Dev', 'pass', 'Dev journey passed', ?, 'fixture', ?, ?)",
    )
    .run(`review-check-${epic}`, epic, now(), now(), now());
  db().prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)').run(epic);
  db()
    .prepare(
      'INSERT INTO workflow_event_summary (item_id, first_progress_at) VALUES (?, ?) ON CONFLICT(item_id) DO UPDATE SET first_progress_at = excluded.first_progress_at',
    )
    .run(epic, '2020-01-01T00:00:00.000Z');
  db()
    .prepare(
      'INSERT INTO workflow_event_summary (item_id, first_progress_at) VALUES (?, ?) ON CONFLICT(item_id) DO UPDATE SET first_progress_at = excluded.first_progress_at',
    )
    .run(prior, '2020-01-02T00:00:00.000Z');
  db()
    .prepare('UPDATE workflow_event_summary SET last_join_at = ? WHERE item_id = ?')
    .run('2020-01-01T00:00:00.000Z', prior);
  return epic;
}

async function bug(epic: string) {
  return (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Bug',
        epic,
        title: 'Agent found a release defect',
        status: 'planning',
        outcome_md: 'Fix the release defect.',
        acceptance: ['Regression test: dkt327-review-bug.test.ts'],
        shared: 'none',
      }),
    ).structured.item as { id: string }
  ).id;
}

describe('DKT-327 Review Bug build', () => {
  it('does not undo a Ready epic when tickets join or leave before Build starts', async () => {
    const epic = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'Owner-readied epic',
          status: 'planning',
          outcome_md: 'Deliver the planned work.',
          acceptance: ['The work is verified.'],
        }),
      ).structured.item as { id: string }
    ).id;
    const ticket = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Implementation',
          title: 'Later planned work',
          status: 'planning',
          outcome_md: 'Deliver the later work.',
          acceptance: ['The later work is verified.'],
          shared: 'none',
        }),
      ).structured.item as { id: string }
    ).id;
    // An owner's Ready move precedes the changed membership in this regression.
    db().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(epic);
    expectOk(await h.call('update_item', { id: ticket, expected_version: version(ticket), epic }));
    expect(status(epic)).toBe('ready');
    expectOk(
      await h.call('update_item', { id: ticket, expected_version: version(ticket), epic: null }),
    );
    expect(status(epic)).toBe('ready');
  });

  it('keeps a Planning epic in Planning when a ticket joins or leaves it', async () => {
    const epic = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'Planning epic awaiting its owner',
          status: 'planning',
          outcome_md: 'Deliver the planned work.',
          acceptance: ['The work is verified.'],
        }),
      ).structured.item as { id: string }
    ).id;
    const ticket = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Implementation',
          title: 'Existing standalone work',
          status: 'planning',
          outcome_md: 'Deliver the existing work.',
          acceptance: ['The work is verified.'],
          shared: 'none',
        }),
      ).structured.item as { id: string }
    ).id;
    expectOk(await h.call('update_item', { id: ticket, expected_version: version(ticket), epic }));
    expect(status(epic)).toBe('planning');
    expectOk(
      await h.call('update_item', { id: ticket, expected_version: version(ticket), epic: null }),
    );
    expect(status(epic)).toBe('planning');
  });

  it('lets an agent-filed Review bug reach claimable while holding epic Done', async () => {
    const epic = await epicInReview();
    const finding = await bug(epic);
    expect(db().prepare('SELECT from_review FROM items WHERE id = ?').get(finding)).toMatchObject({
      from_review: null,
    });
    expect(computeFacts(h.server.runtime.db, epic, now()).open_bugs_none).toBe(false);
    expect(evaluate(h.server.runtime.db, epic, now()).status).not.toBe('done');
    expectOk(
      await h.call('set_checks', {
        id: finding,
        checks: [{ text: 'Regression test: dkt327-review-bug.test.ts' }],
      }),
    );
    expectOk(
      await h.call('update_item', {
        id: finding,
        expected_version: version(finding),
        midflight_reason: 'planning_miss',
        midflight_note: 'Found during release review.',
      }),
    );
    expect(computeFacts(h.server.runtime.db, finding, now()).epic_build_open).toBe(true);
    expect(
      pageTicketFacts(h.server.runtime.db, [finding]).get(finding)?.facts.epic_build_open,
    ).toBe(true);
    expect(evaluate(h.server.runtime.db, finding, now()).substatus).toBe('claimable');
    expect(status(epic)).not.toBe('done');
  });

  it('does not open Review Build for a resolved or moved-out bug', async () => {
    const epic = await epicInReview();
    const finding = await bug(epic);
    db()
      .prepare(
        "INSERT INTO packets (id, item_id, round, content_hash, created_by, state, created_at, updated_at) VALUES (?, ?, 1, 'review', 'producer', 'open', ?, ?)",
      )
      .run(`pkt_${epic}`, epic, '2020-01-03T00:00:00.000Z', '2020-01-03T00:00:00.000Z');
    db()
      .prepare('UPDATE items SET from_review = ? WHERE id = ?')
      .run(JSON.stringify({ item_id: epic, round: 1, hr_item_id: 'hr_review' }), finding);
    expect(computeFacts(h.server.runtime.db, epic, now()).owner_bug_findings_open).toBe(true);
    db()
      .prepare("UPDATE items SET status = 'done', closed_at = ? WHERE id = ?")
      .run(now(), finding);
    expect(computeFacts(h.server.runtime.db, finding, now()).epic_build_open).toBe(false);
    expect(computeFacts(h.server.runtime.db, epic, now()).owner_bug_findings_open).toBe(false);
    expect(computeFacts(h.server.runtime.db, epic, now()).review_bug_closed_since_packet).toBe(
      false,
    );
    expect(
      pageTicketFacts(h.server.runtime.db, [finding]).get(finding)?.facts.epic_build_open,
    ).toBe(false);
    db().prepare("UPDATE items SET status = 'planning', epic_id = NULL WHERE id = ?").run(finding);
    expect(computeFacts(h.server.runtime.db, epic, now()).open_bugs_none).toBe(true);
  });

  it('re-runs the old epic transition when an open bug moves out', async () => {
    const epic = await epicInReview();
    const finding = await bug(epic);
    // The bug had reopened Build; a fresh packet is ready once it leaves.
    db().prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(epic);
    db()
      .prepare(
        "INSERT INTO packets (id, item_id, round, content_hash, created_by, state, created_at, updated_at) VALUES (?, ?, 1, 'review', 'producer', 'open', ?, ?)",
      )
      .run(`pkt_${epic}`, epic, now(), now());
    expect(evaluate(h.server.runtime.db, epic, now()).status).toBe('progress');
    expectOk(
      await h.call('update_item', { id: finding, expected_version: version(finding), epic: null }),
    );
    const computed = evaluate(h.server.runtime.db, epic, now(), {
      config: h.server.runtime.config,
    });
    expect(computed.status).toBe('done');
    expect(status(epic)).toBe(computed.status);
    expect(computeFacts(h.server.runtime.db, epic, now()).open_bugs_none).toBe(true);
  });
});
