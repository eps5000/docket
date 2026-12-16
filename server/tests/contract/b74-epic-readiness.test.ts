/**
 * An epic starts only when its tickets are ready (owner decision 58) over real
 * MCP clients: a claim keeps the epic unstarted, `epic_not_ready` on start,
 * a verifier's readiness result under the producer run, known gaps with
 * update_item and set_status (the refusal asks the owner through the question
 * form), and what the implementer and the producer read, inside their budgets.
 */
import { GAP_APPROVE_OPTION, GAP_KEEP_OPTION } from '@docket/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { bugRegressionOf } from '../../src/domain/bug-regression.js';
import { releaseGates } from '../../src/domain/release.js';
import { computeFacts } from '../../src/domain/workflow/facts.js';
import { askForm } from '../helpers.js';
import {
  expectOk,
  expectToolError,
  startHarness,
  textOf,
  tokens,
  type ContractHarness,
} from './harness.js';
import { asRead } from '../integration/harness.js';

let h: ContractHarness;
const GAPS = ['Which retry limit to use', 'Wording of the empty state'];

const sql = () => h.server.runtime.db.sqlite;
const create = async (type: string, extra: Record<string, unknown> = {}) => {
  const out = expectOk(
    await h.call('create_item', {
      project: 'RCP',
      type,
      title: `Synthetic ${type.toLowerCase()}`,
      status: 'planning',
      ...extra,
    }),
  ).structured;
  return (out.item as { id: string }).id;
};
const version = (id: string) =>
  (sql().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }).version;
const owner = <T>(fn: Parameters<ContractHarness['server']['runtime']['write']['run']>[1]) =>
  h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, fn) as T;

beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

describe('known gaps over MCP (decision 58)', () => {
  it('asks about known gaps despite another agent having an unread answer', async () => {
    const id = await create('Task');
    expectOk(await h.call('declare_shared_changes', { id, none: true }));
    expectOk(
      await h.call('update_item', {
        id,
        expected_version: version(id),
        known_gaps: [{ gap: GAPS[0]! }],
      }),
    );
    const earlier = String(
      expectOk(await h.call('ask_owner', { id, ...askForm('Which layout?') }, h.b)).structured
        .question_id,
    );
    owner((w) =>
      h.server.runtime.services.messages.answer(
        w,
        asRead(w.db.sqlite, {
          id,
          question_id: earlier,
          text: 'Compact layout.',
        }),
      ),
    );
    const refusal = expectToolError(
      await h.call('set_status', { id, status: 'ready' }),
      'forbidden',
    );
    expect(refusal.message).toContain('Docket asked the owner');
    const questions = sql()
      .prepare(
        'SELECT id, answered_at, read_by_agent_at FROM questions WHERE item_id = ? ORDER BY created_at, id',
      )
      .all(id) as { id: string; answered_at: string | null; read_by_agent_at: string | null }[];
    expect(questions).toHaveLength(2);
    expect(questions[0]).toMatchObject({ id: earlier, read_by_agent_at: null });
    expect(questions[1]).toMatchObject({ answered_at: null });
  });

  it('does not ask again after this caller receives No until it reads that answer', async () => {
    const id = await create('Task');
    expectOk(await h.call('declare_shared_changes', { id, none: true }));
    expectOk(
      await h.call('update_item', {
        id,
        expected_version: version(id),
        known_gaps: [{ gap: GAPS[0]! }],
      }),
    );
    expectToolError(await h.call('set_status', { id, status: 'ready' }), 'forbidden');
    const question = sql()
      .prepare('SELECT id FROM questions WHERE item_id = ? AND answered_at IS NULL')
      .get(id) as { id: string };
    owner((w) =>
      h.server.runtime.services.messages.answer(
        w,
        asRead(w.db.sqlite, {
          id,
          question_id: question.id,
          option: GAP_KEEP_OPTION,
        }),
      ),
    );
    const retry = expectToolError(await h.call('set_status', { id, status: 'ready' }), 'forbidden');
    expect(retry.message).toContain('Read the');
    expect(retry.message).toContain('get_item first');
    expect(
      (
        sql().prepare('SELECT count(*) AS n FROM questions WHERE item_id = ?').get(id) as {
          n: number;
        }
      ).n,
    ).toBe(1);
  });

  it('appends two known gaps in one update_item call', async () => {
    const id = await create('Bug');
    const run_id = expectOk(await h.call('claim_lead', { id, agent_label: 'bug-fixer' })).structured
      .run_id as string;
    sql().prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(id);
    const appended = [
      { gap: 'First late risk', reason: 'Review found it', settlement_plan: 'Resolve before Done' },
      {
        gap: 'no automated test: timeout unavailable; process fix: capture timeout fixture',
        reason: 'Audit found an untested path',
        settlement_plan: 'Capture a timeout fixture before Done',
      },
    ];

    const invalid = expectToolError(
      await h.call('update_item', {
        id,
        expected_version: version(id),
        known_gaps: [appended[0], { gap: appended[1]!.gap, reason: appended[1]!.reason }],
        run_id,
      }),
      'validation',
    );
    expect(invalid.message).toContain(
      'Appended known gap 2 needs a nonblank reason and settlement_plan',
    );
    expect(sql().prepare('SELECT known_gaps FROM items WHERE id = ?').get(id)).toMatchObject({
      known_gaps: null,
    });

    expectOk(
      await h.call('update_item', {
        id,
        expected_version: version(id),
        known_gaps: appended,
        run_id,
      }),
    );
    const item = expectOk(await h.call('get_item', { id, fields: ['known_gaps'] })).structured
      .item as { known_gaps: { gaps: Record<string, unknown>[]; open: number; approved: unknown } };
    expect(item.known_gaps.open).toBe(2);
    expect(item.known_gaps.approved).toBeNull();
    expect(bugRegressionOf(h.server.runtime.db, id).ready).toBe(false);
    for (const [index, gap] of item.known_gaps.gaps.entries()) {
      expect(gap).toMatchObject({ ...appended[index], settled: null, approved: null });
      expect(gap.added_by).toContain('bug-fixer');
    }
  });

  it('preserves an approved existing gap when appending two more', async () => {
    const id = await create('Bug');
    const original = { gap: 'Original risk' };
    expectOk(
      await h.call('update_item', { id, expected_version: version(id), known_gaps: [original] }),
    );
    const approved = { decision_id: 'dec_original', at: '2026-12-09T00:00:00.000Z' };
    sql()
      .prepare('UPDATE items SET known_gaps = ? WHERE id = ?')
      .run(JSON.stringify({ gaps: [{ ...original, settled: null }], approved }), id);
    const run_id = expectOk(await h.call('claim_lead', { id, agent_label: 'bug-fixer' })).structured
      .run_id as string;
    sql().prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(id);
    const appended = [
      { gap: 'Second risk', reason: 'Found later', settlement_plan: 'Resolve before Done' },
      { gap: 'Third risk', reason: 'Found later', settlement_plan: 'Resolve before Done' },
    ];

    expectOk(
      await h.call('update_item', {
        id,
        expected_version: version(id),
        known_gaps: [original, ...appended],
        run_id,
      }),
    );
    const gaps = (
      expectOk(await h.call('get_item', { id, fields: ['known_gaps'] })).structured.item as {
        known_gaps: {
          approved: unknown;
          gaps: { gap: string; approved: { decision_id: string } | null }[];
        };
      }
    ).known_gaps;
    expect(gaps.approved).toBeNull();
    expect(gaps.gaps.map((gap) => gap.gap)).toEqual([original.gap, ...appended.map((g) => g.gap)]);
    expect(gaps.gaps[0]?.approved?.decision_id).toBe(approved.decision_id);
    expect(gaps.gaps.slice(1).map((gap) => gap.approved)).toEqual([null, null]);
  });

  it('appends a review-found gap to an in-progress Bug and records the append in activity', async () => {
    const id = await create('Bug');
    const original = {
      gap: 'no automated test: original path cannot be replayed; process fix: capture the fixture',
    };
    expectOk(
      await h.call('update_item', { id, expected_version: version(id), known_gaps: [original] }),
    );
    const approved = { decision_id: 'dec_original', at: '2026-12-09T00:00:00.000Z' };
    sql()
      .prepare('UPDATE items SET known_gaps = ? WHERE id = ?')
      .run(JSON.stringify({ gaps: [{ ...original, settled: null }], approved }), id);
    const run_id = expectOk(await h.call('claim_lead', { id, agent_label: 'bug-fixer' })).structured
      .run_id as string;
    sql().prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(id);
    const appended = {
      gap: 'no automated test: timeout path is unproven; process fix: add timeout coverage',
      reason: 'Review found an untested timeout path',
      settlement_plan: 'Add a focused timeout test before closeout',
    };

    expectOk(
      await h.call('update_item', {
        id,
        expected_version: version(id),
        known_gaps: [original, appended],
        run_id,
      }),
    );
    const item = expectOk(await h.call('get_item', { id, fields: ['known_gaps'] })).structured
      .item as {
      known_gaps: {
        open: number;
        approved: { decision_id: string } | null;
        gaps: {
          gap: string;
          reason?: string;
          settlement_plan?: string;
          approved?: { decision_id: string } | null;
        }[];
      };
    };
    expect(item.known_gaps.open).toBe(2);
    expect(item.known_gaps.approved).toBeNull();
    expect(item.known_gaps.gaps[0]?.approved?.decision_id).toBe(approved.decision_id);
    expect(item.known_gaps.gaps[1]).toMatchObject({ ...appended, approved: null });
    expect(bugRegressionOf(h.server.runtime.db, id).done).toBe(true);
    const event = sql()
      .prepare(
        "SELECT actor_kind, at, data FROM events WHERE item_id = ? AND type = 'item.updated' ORDER BY seq DESC LIMIT 1",
      )
      .get(id) as { actor_kind: string; at: string; data: string };
    expect(event.actor_kind).toBe('agent');
    expect(event.at).toBeTruthy();
    expect(JSON.parse(event.data).changed.known_gaps.new).toHaveLength(2);

    expectToolError(
      await h.call('update_item', {
        id,
        expected_version: version(id),
        known_gaps: [appended, original],
        run_id,
      }),
      'validation',
    );
    expectToolError(
      await h.call('update_item', {
        id,
        expected_version: version(id),
        known_gaps: [appended],
        run_id,
      }),
      'validation',
    );
    expectToolError(
      await h.call('update_item', {
        id,
        expected_version: version(id),
        known_gaps: [{ ...original, gap: 'rewritten' }, appended],
        run_id,
      }),
      'validation',
    );
    expectToolError(
      await h.call('update_item', {
        id,
        expected_version: version(id),
        known_gaps: [original, { ...appended, reason: 'rewritten reason' }],
        run_id,
      }),
      'validation',
    );
    expectToolError(
      await h.call('update_item', {
        id,
        expected_version: version(id),
        known_gaps: [
          original,
          appended,
          {
            gap: 'Unauthorized third gap',
            reason: 'No bound run',
            settlement_plan: 'Claim the lead',
          },
        ],
      }),
      'forbidden',
    );

    const epic = await create('Epic');
    sql().prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)').run(epic);
    sql().prepare("UPDATE runs SET state = 'finished' WHERE id = ?").run(run_id);
    sql().prepare("UPDATE items SET status = 'done' WHERE id = ?").run(epic);
    sql().prepare("UPDATE items SET epic_id = ?, status = 'done' WHERE id = ?").run(epic, id);
    const epicItem = { id: epic, epic_id: null, type: 'Epic' } as const;
    expect(
      releaseGates(h.server.runtime.db, h.server.runtime.config, epicItem).some(
        (g) => g.gate === 'unsettled' && g.items.includes(id),
      ),
    ).toBe(true);
    expect(
      computeFacts(h.server.runtime.db, epic, new Date().toISOString(), {
        config: h.server.runtime.config,
      }).terminal_cleanup_pending,
    ).toBe(true);

    expectOk(
      await h.call('update_item', {
        id,
        expected_version: version(id),
        known_gaps: [
          { ...original, settled: 'Original exception resolved' },
          { ...appended, settled: 'Timeout test added' },
        ],
      }),
    );
    expect(bugRegressionOf(h.server.runtime.db, id).done).toBe(false);
    expect(
      releaseGates(h.server.runtime.db, h.server.runtime.config, epicItem).some(
        (g) => g.gate === 'unsettled',
      ),
    ).toBe(false);
    expect(
      computeFacts(h.server.runtime.db, epic, new Date().toISOString(), {
        config: h.server.runtime.config,
      }).terminal_cleanup_pending,
    ).toBe(false);
  });

  it('lets a child run append a gap during Review and requires a reason and plan', async () => {
    const id = await create('Bug');
    const lead = expectOk(await h.call('claim_lead', { id, agent_label: 'lead' })).structured
      .run_id as string;
    sql().prepare("UPDATE items SET status = 'review' WHERE id = ?").run(id);
    const child = expectOk(
      await h.call('start_run', { id, parent_run_id: lead, agent_label: 'review-worker' }, h.b),
    ).structured.run_id as string;
    expectToolError(
      await h.call(
        'update_item',
        {
          id,
          expected_version: version(id),
          known_gaps: [{ gap: 'Review risk', reason: 'Late finding' }],
          run_id: child,
        },
        h.b,
      ),
      'validation',
    );
    expectOk(
      await h.call(
        'update_item',
        {
          id,
          expected_version: version(id),
          known_gaps: [
            { gap: 'Review risk', reason: 'Late finding', settlement_plan: 'Resolve before Done' },
          ],
          run_id: child,
        },
        h.b,
      ),
    );
    expect(
      (
        expectOk(await h.call('get_item', { id, fields: ['known_gaps'] })).structured.item as {
          known_gaps: { gaps: { added_by: string }[] };
        }
      ).known_gaps.gaps[0]?.added_by,
    ).toContain('review-worker');

    sql().prepare("UPDATE runs SET state = 'finished' WHERE id = ?").run(child);
    expectToolError(
      await h.call(
        'update_item',
        {
          id,
          expected_version: version(id),
          known_gaps: [
            { gap: 'Review risk' },
            { gap: 'Ended child gap', reason: 'Child ended', settlement_plan: 'Reclaim' },
          ],
          run_id: child,
        },
        h.b,
      ),
      'conflict',
    );
  });

  it('refuses an append by a child whose parent lead lease has expired', async () => {
    const id = await create('Bug');
    const lead = expectOk(await h.call('claim_lead', { id, agent_label: 'lead' })).structured
      .run_id as string;
    sql().prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(id);
    const child = expectOk(
      await h.call('start_run', { id, parent_run_id: lead, agent_label: 'child' }, h.b),
    ).structured.run_id as string;
    sql()
      .prepare("UPDATE runs SET lease_expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?")
      .run(lead);
    expectToolError(
      await h.call(
        'update_item',
        {
          id,
          expected_version: version(id),
          known_gaps: [{ gap: 'Late risk', reason: 'Lead expired', settlement_plan: 'Reclaim' }],
          run_id: child,
        },
        h.b,
      ),
      'conflict',
    );
    expectToolError(
      await h.call('update_item', {
        id,
        expected_version: version(id),
        known_gaps: [{ gap: 'Lead risk', reason: 'Lead expired', settlement_plan: 'Reclaim' }],
        run_id: lead,
      }),
      'conflict',
    );
  });

  it('set_status ready with open gaps asks the owner once; approval moves it; the implementer reads them', async () => {
    const id = await create('Task');
    expectOk(await h.call('declare_shared_changes', { id, none: true }));
    expectOk(
      await h.call('update_item', {
        id,
        expected_version: version(id),
        known_gaps: GAPS.map((gap) => ({ gap })),
      }),
    );
    const err = expectToolError(await h.call('set_status', { id, status: 'ready' }), 'forbidden');
    expect(err.message).toContain(`Approve moving ${id} to Ready with these gaps?`);
    const item = textOf(await h.call('get_item', { id }));
    expect(item).toContain(`question: `);
    expect(item).toContain(`Approve moving ${id} to Ready with these gaps?`);
    expect(item).toContain('known gaps (2 open · not approved)');

    const q = sql()
      .prepare(
        'SELECT id, run_id, asking_session_id FROM questions WHERE item_id = ? AND answered_at IS NULL',
      )
      .get(id) as { id: string; run_id: string | null; asking_session_id: string | null };
    expect(q.run_id).toBeNull();
    expect(q.asking_session_id).toBe(expectOk(await h.call('whoami')).structured.session_id);
    owner((w) =>
      h.server.runtime.services.messages.answer(
        w,
        asRead(w.db.sqlite, {
          id,
          question_id: q.id,
          option: GAP_APPROVE_OPTION,
        }),
      ),
    );
    const status = sql().prepare('SELECT status FROM items WHERE id = ?').get(id) as {
      status: string;
    };
    expect(status.status).toBe('ready');

    const otherRead = expectOk(await h.call('get_item', { id }, h.b)).structured.item as {
      open_question: { answer: string | null };
    };
    expect(otherRead.open_question.answer).toBeNull();
    const askerRead = expectOk(await h.call('get_item', { id })).structured.item as {
      open_question: { answer: string | null };
    };
    expect(askerRead.open_question.answer).toContain('Approve with these gaps');

    expectOk(await h.call('claim_lead', { id, agent_label: 'worker' }));
    const context = textOf(await h.call('get_context', { id, budget: 'small' }));
    expect(context).toContain('known gaps to shape (2 open · approved by the owner dec_');
    expect(tokens(context)).toBeLessThanOrEqual(1_000);
  });
});
