/**
 * An epic starts only when its tickets are ready (owner decision 58) over real
 * MCP clients: a claim keeps the epic unstarted, `epic_not_ready` on start,
 * a verifier's readiness result under the producer run, known gaps with
 * update_item and set_status (the refusal asks the owner through the question
 * form), and what the implementer and the producer read, inside their budgets.
 */
import { DIGEST_MAX_CHARS, GAP_APPROVE_OPTION } from '@docket/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { saveWorkflowEdit } from '../../src/domain/agent-files.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import {
  expectOk,
  expectToolError,
  startHarness,
  textOf,
  tokens,
  type ContractHarness,
} from './harness.js';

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

describe('the epic start check over MCP (decision 58)', () => {
  it('claim_lead holds a Ready epic while starting it is refused with the unshaped tickets', async () => {
    const epic = await create('Epic');
    const ticket = await create('Task', { epic, status: 'inbox' });
    // DKT-151: no Release with the epic; a second unshaped ticket keeps it unstarted.
    const other = await create('Task', { epic, status: 'inbox' });
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(epic);
    const claim = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }));
    expect((claim.structured.item as { status: string }).status).toBe('ready');
    const detail = expectOk(await h.call('get_item', { id: epic })).structured.item as {
      status: string;
      lead: { label: string };
    };
    expect(detail.status).toBe('ready');
    expect(detail.lead.label).toBe('producer');
    const err = expectToolError(
      await h.call('set_status', { id: epic, status: 'progress', run_id: claim.structured.run_id }),
      'epic_not_ready',
    );
    expect(err.message).toContain(`${ticket} (Inbox)`);
    expect(err.details).toMatchObject({
      epic,
      unshaped: [
        { id: ticket, status: 'inbox' },
        { id: other, status: 'inbox' },
      ],
      ways_forward: ['shape', 'known_gaps', 'move', 'remove'],
    });
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(ticket);
    const firstTicket = expectOk(
      await h.call('claim_lead', { id: ticket, agent_label: 'implementer' }, h.b),
    );
    expect((firstTicket.structured.item as { status: string }).status).toBe('progress');
    expect(
      (expectOk(await h.call('get_item', { id: epic })).structured.item as { status: string })
        .status,
    ).toBe('ready');
    const stillHeld = expectToolError(
      await h.call('set_status', { id: epic, status: 'progress', run_id: claim.structured.run_id }),
      'epic_not_ready',
    );
    expect(stillHeld.details).toMatchObject({
      epic,
      unshaped: [{ id: other, status: 'inbox' }],
    });
  });

  it('a Planning epic hosts a verifier result, then the producer readies its ticket', async () => {
    owner((w) =>
      saveWorkflowEdit(w, {
        project: 'RCP',
        content_md:
          '# Workflow\n\n## Switches\n- Ready authority: producer\n- Solo mode: off\n- Epic run cap: 4\n',
        note: null,
        author: 'owner',
        how: 'You saved',
      }),
    );
    const epic = await create('Epic');
    const ticket = await create('Task', { epic });
    expectOk(await h.call('declare_shared_changes', { id: ticket, none: true }));
    const producer = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }))
      .structured.run_id as string;
    expect(
      (expectOk(await h.call('get_item', { id: epic })).structured.item as { status: string })
        .status,
    ).toBe('planning');
    const selfRun = expectOk(
      await h.call('start_run', {
        id: epic,
        parent_run_id: producer,
        agent_label: 'verifier',
      }),
    ).structured.run_id as string;
    expectToolError(
      await h.call('add_note', {
        id: epic,
        run_id: selfRun,
        text: 'Forged verifier pass.',
        readiness: 'pass',
        tickets: [ticket],
      }),
      'validation',
    );
    expectOk(
      await h.call('add_note', {
        id: ticket,
        run_id: selfRun,
        text: 'Another forged verifier pass.',
        readiness: 'pass',
      }),
    );
    expectToolError(
      await h.call('set_status', { id: ticket, status: 'ready', run_id: producer }),
      'readiness_unchecked',
    );
    expectToolError(
      await h.call('set_status', { id: ticket, status: 'ready' }, h.b),
      'readiness_unchecked',
    );
    const verifier = expectOk(
      await h.call(
        'start_run',
        { id: epic, parent_run_id: producer, agent_label: 'verifier' },
        h.b,
      ),
    ).structured.run_id as string;
    expectToolError(
      await h.call('add_note', {
        id: epic,
        run_id: verifier,
        text: 'Borrowed verifier run.',
        readiness: 'pass',
        tickets: [ticket],
      }),
      'validation',
    );
    expectOk(
      await h.call(
        'add_note',
        {
          id: epic,
          run_id: verifier,
          text: 'The ticket is shaped and its evidence is finishable here.',
          readiness: 'pass',
          tickets: [ticket],
        },
        h.b,
      ),
    );
    const ready = expectOk(
      await h.call('set_status', { id: ticket, status: 'ready', run_id: producer }),
    ).structured.item as { status: string };
    expect(ready.status).toBe('ready');
    expect(
      (expectOk(await h.call('get_item', { id: epic })).structured.item as { status: string })
        .status,
    ).toBe('planning');
  });

  it('resuming the seeded In progress epic works although it has unshaped tickets', async () => {
    expectOk(await h.call('claim_lead', { id: 'RCP-1', agent_label: 'producer' }));
  });

  it('get_digest flags the started epic for the producer, inside the digest cap', async () => {
    const text = textOf(await h.call('get_digest', { project: 'RCP' }));
    expect(text).toMatch(
      /started unshaped 1:\n- RCP-1 started with 4 unshaped: RCP-23, RCP-24, RCP-27 \+1 more/,
    );
    expect(text.length).toBeLessThanOrEqual(DIGEST_MAX_CHARS);
  });
});

describe('known gaps over MCP (decision 58)', () => {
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
      h.server.runtime.services.messages.answer(w, {
        id,
        question_id: q.id,
        option: GAP_APPROVE_OPTION,
      }),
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
