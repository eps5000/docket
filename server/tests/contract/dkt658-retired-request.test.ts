/**
 * DKT-658 (FR-030): a request whose subject changed is retired, never answered
 * without effect. Over real MCP clients and the owner's routes: when the known
 * gaps of an open request change, or a document in an open planning approval
 * gets a new version, Docket withdraws the request with what changed, and the
 * run that leads the asking item is told once, in the `warnings` line of a
 * mutating call (DKT-608's notice path). An answer to the retired request is
 * refused with what changed on every save route, and nothing is stored. It
 * works with several questions off and on. All content is synthetic.
 */
import { GAP_APPROVE_OPTION } from '@docket/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { computeFacts } from '../../src/domain/workflow/facts.js';
import { askForm } from '../helpers.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

const GAPS = ['Which retry limit to use', 'Wording of the empty state'];
const NEW_GAP = 'Where the export button goes';

let h: ContractHarness;
afterEach(() => h.close());

const sql = () => h.server.runtime.db.sqlite;
const version = (id: string) =>
  (sql().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }).version;
const question = (id: string) =>
  sql()
    .prepare(
      `SELECT id, revision, answered_at, withdrawn_at, withdrawn_by, withdrawn_reason
       FROM questions WHERE id = ?`,
    )
    .get(id) as {
    id: string;
    revision: number;
    answered_at: string | null;
    withdrawn_at: string | null;
    withdrawn_by: string | null;
    withdrawn_reason: string | null;
  };
const decisionsOn = (kind: string, id: string) =>
  (
    sql()
      .prepare('SELECT count(*) AS n FROM decision_records WHERE scope_kind = ? AND scope_id = ?')
      .get(kind, id) as { n: number }
  ).n;
const status = (id: string) =>
  (sql().prepare('SELECT status FROM items WHERE id = ?').get(id) as { status: string }).status;

/** The notices about retired requests that one mutating reply carries. */
const retiredNotices = (structured: Record<string, unknown>) =>
  ((structured.warnings ?? []) as string[]).filter((w) => w.startsWith('Docket withdrew'));

async function post(path: string, body: unknown) {
  const response = await h.server.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return {
    status: response.status,
    body: (await response.json()) as { error?: { code: string; message: string } },
  };
}

/** A Planning ticket whose lead asked to move it to Ready with two open gaps. */
async function gapsRequest() {
  const id = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Task',
        title: 'Synthetic export task',
        status: 'planning',
      }),
    ).structured.item as { id: string }
  ).id;
  expectOk(await h.call('declare_shared_changes', { id, none: true }));
  const run_id = expectOk(await h.call('claim_lead', { id, agent_label: 'planner' })).structured
    .run_id as string;
  expectOk(
    await h.call('update_item', {
      id,
      run_id,
      expected_version: version(id),
      known_gaps: GAPS.map((gap) => ({ gap })),
    }),
  );
  expectToolError(await h.call('set_status', { id, run_id, status: 'ready' }), 'forbidden');
  const { id: q } = sql()
    .prepare('SELECT id FROM questions WHERE item_id = ? AND withdrawn_at IS NULL')
    .get(id) as { id: string };
  return { id, run_id, q };
}

const changeGaps = (id: string, run_id: string, gaps: { gap: string; settled?: string }[]) =>
  h.call('update_item', { id, run_id, expected_version: version(id), known_gaps: gaps });

const planningOptions = (yes: string) => [
  {
    label: yes,
    description: 'Confirm this planning record.',
    consequences: 'Planning can continue.',
    recommended: true,
  },
  {
    label: 'Request changes',
    description: 'Send the planner back.',
    consequences: 'Planning stays open.',
  },
];

async function askPlanning(id: string, run_id: string, form: Record<string, unknown>, yes: string) {
  return expectOk(
    await h.call('ask_owner', {
      id,
      run_id,
      reach: 'epic',
      question: 'Do you approve this planning record?',
      context: 'The planner has prepared the next planning record.',
      why_it_matters: 'The work must follow your chosen outcome and approved plan.',
      options: planningOptions(yes),
      recommendation_reason: 'The record follows the questions you already answered.',
      gap: {
        kind: 'non_action',
        category: 'work_scope',
        choice: 'Approve the planning record.',
        boundary: 'Only the owner decides.',
      },
      form,
    }),
  ).structured.question_id as string;
}

/** An epic in Planning whose lead asks the owner to approve its spec, plan and prototype. */
async function planningRequest() {
  const id = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: 'Synthetic planning approval',
        status: 'planning',
        outcome_md: 'Ship the approved outcome.',
        acceptance: ['The plan is approved.'],
      }),
    ).structured.item as { id: string }
  ).id;
  const run_id = expectOk(await h.call('claim_lead', { id, agent_label: 'planner' })).structured
    .run_id as string;
  const outcomes = await askPlanning(
    id,
    run_id,
    { kind: 'confirm_outcomes', outcomes: 'Ship the board.' },
    'Confirm outcomes',
  );
  expect(
    (
      await post(`/api/items/${id}/answer`, {
        question_id: outcomes,
        option: 'Confirm outcomes',
        // The page names the version it read (DKT-656).
        expected_version: question(outcomes).revision,
      })
    ).status,
  ).toBe(200);
  expectOk(await h.call('get_item', { id, run_id }));
  const documents: { name: string; document_version_id: string }[] = [];
  for (const name of ['spec.md', 'plan.md', 'prototype.html']) {
    const put = expectOk(
      await h.call('put_document', {
        item_id: id,
        name,
        kind: 'planning',
        content_text: `# ${name}\nOriginal line`,
        run_id,
      }),
    );
    documents.push({ name, document_version_id: put.structured.document_version_id as string });
  }
  const q = await askPlanning(
    id,
    run_id,
    { kind: 'approve_planning_set', documents },
    'Approve planning set',
  );
  return { id, run_id, q };
}

const putPlanning = (id: string, run_id: string, name: string, text: string) =>
  h.call('put_document', { item_id: id, name, kind: 'planning', content_text: text, run_id });

for (const several of [false, true]) {
  describe(`several questions ${several ? 'on' : 'off'}`, () => {
    const start = async () => {
      h = await startHarness({ env: { DOCKET_SEVERAL_QUESTIONS: several ? 'on' : 'off' } });
    };

    describe('known gaps change (acceptance 1)', () => {
      it('retires the open request with what changed and tells its lead once', async () => {
        await start();
        const { id, run_id, q } = await gapsRequest();
        const changed = expectOk(
          await changeGaps(id, run_id, [{ gap: GAPS[0]! }, { gap: NEW_GAP }]),
        );
        const row = question(q);
        expect(row.withdrawn_at).not.toBeNull();
        expect(row.withdrawn_by).toBe('Docket');
        expect(row.withdrawn_reason).toContain('known gaps');
        expect(row.withdrawn_reason).toContain(NEW_GAP);
        expect(row.withdrawn_reason).toContain('ask again');
        // The lead changed the gaps itself, so it is told in that same reply, once.
        const [notice, ...more] = retiredNotices(changed.structured);
        expect(more).toEqual([]);
        expect(notice).toContain(`Approve moving ${id} to Ready with these gaps?`);
        expect(notice).toContain('known gaps changed');
        expect(notice).toContain('set_status ready');
        expect(changed.text).toContain(`! ${notice}`);
        const again = expectOk(await h.call('heartbeat', { run_id }));
        expect(retiredNotices(again.structured)).toEqual([]);
        // The event says who and why; the item is still in Planning, nothing approved.
        const event = sql()
          .prepare(
            "SELECT summary, data FROM events WHERE type = 'question.withdrawn' AND item_id = ?",
          )
          .get(id) as { summary: string; data: string };
        expect(event.summary).toContain('Docket');
        expect(JSON.parse(event.data)).toMatchObject({ question_id: q, withdrawn_by: 'Docket' });
        expect(status(id)).toBe('planning');
        // Asking again asks about the gaps as they are now.
        expectToolError(await h.call('set_status', { id, run_id, status: 'ready' }), 'forbidden');
        const fresh = sql()
          .prepare('SELECT form FROM questions WHERE item_id = ? AND withdrawn_at IS NULL')
          .get(id) as { form: string };
        expect(JSON.parse(fresh.form).ready_with_gaps).toEqual({ gaps: [GAPS[0], NEW_GAP] });
      });

      it('retires it when a gap is settled, so fewer are open than were asked', async () => {
        await start();
        const { id, run_id, q } = await gapsRequest();
        expectOk(
          await changeGaps(id, run_id, [
            { gap: GAPS[0]!, settled: 'Three retries.' },
            { gap: GAPS[1]! },
          ]),
        );
        expect(question(q).withdrawn_by).toBe('Docket');
        expect(question(q).withdrawn_reason).toContain(GAPS[1]);
      });

      it('leaves it open when the gaps the owner was asked about are unchanged', async () => {
        await start();
        const { id, run_id, q } = await gapsRequest();
        // The same list again: nothing the owner was asked about changed.
        expectOk(
          await changeGaps(
            id,
            run_id,
            GAPS.map((gap) => ({ gap })),
          ),
        );
        expect(question(q).withdrawn_at).toBeNull();
      });
    });

    describe('a planning document gets a new version (acceptance 2)', () => {
      it('retires the open approval with what changed and tells its lead once', async () => {
        await start();
        const { id, run_id, q } = await planningRequest();
        const put = expectOk(await putPlanning(id, run_id, 'spec.md', '# spec.md\nChanged line'));
        const row = question(q);
        expect(row.withdrawn_by).toBe('Docket');
        expect(row.withdrawn_reason).toContain('spec.md');
        expect(row.withdrawn_reason).toContain('ask again');
        const [notice, ...more] = retiredNotices(put.structured);
        expect(more).toEqual([]);
        expect(notice).toContain(id);
        expect(notice).toContain('spec.md');
        expect(retiredNotices(expectOk(await h.call('heartbeat', { run_id })).structured)).toEqual(
          [],
        );
        // The owner isn't left waiting on a request that is gone: the planner asks again.
        const facts = computeFacts(h.server.runtime.db, id, h.server.runtime.clock().toISOString());
        expect(facts.planning_set_submitted).toBe(false);
        expect(facts.planning_set_approved).toBe(false);
      });

      it('retires it when a prototype is added to the set', async () => {
        await start();
        const { id, run_id, q } = await planningRequest();
        expectOk(await putPlanning(id, run_id, 'prototype-2.html', '<p>Second screen</p>'));
        expect(question(q).withdrawn_reason).toContain('prototype-2.html');
      });

      it('leaves it open when a document outside the set changes', async () => {
        await start();
        const { id, run_id, q } = await planningRequest();
        expectOk(await putPlanning(id, run_id, 'workplan.md', '# Workplan\nOne line'));
        expect(question(q).withdrawn_at).toBeNull();
      });

      it('leaves an outcomes request open: DKT-648 decides what a changed outcome does', async () => {
        await start();
        const id = (
          expectOk(
            await h.call('create_item', {
              project: 'RCP',
              type: 'Epic',
              title: 'Synthetic outcomes',
              status: 'planning',
              outcome_md: 'Ship the approved outcome.',
              acceptance: ['The outcomes are confirmed.'],
            }),
          ).structured.item as { id: string }
        ).id;
        const run_id = expectOk(await h.call('claim_lead', { id, agent_label: 'planner' }))
          .structured.run_id as string;
        expectOk(await putPlanning(id, run_id, 'spec.md', '# spec.md\nFirst line'));
        const q = await askPlanning(
          id,
          run_id,
          { kind: 'confirm_outcomes', outcomes: 'Ship the board.' },
          'Confirm outcomes',
        );
        expectOk(await putPlanning(id, run_id, 'spec.md', '# spec.md\nSecond line'));
        expect(question(q).withdrawn_at).toBeNull();
      });
    });

    it('the window reads a retired request as withdrawn by Docket, with why', async () => {
      await start();
      const { id, run_id, q } = await gapsRequest();
      expectOk(await changeGaps(id, run_id, [{ gap: NEW_GAP }]));
      const response = await h.server.request(`/api/items/${id}/questions?open=${q}`);
      expect(response.status).toBe(200);
      const { set } = (await response.json()) as {
        set: {
          questions: {
            id: string;
            closed: { by: string; reason: string } | null;
            can: { answer: boolean; answer_refusal: string | null };
          }[];
        };
      };
      const shown = set.questions.find((entry) => entry.id === q)!;
      expect(shown.closed).toMatchObject({ by: 'Docket' });
      expect(shown.closed!.reason).toContain(NEW_GAP);
      expect(shown.can.answer).toBe(false);
      expect(shown.can.answer_refusal).toContain('Docket withdrew this request');
      // Nothing else of the window lists it as open.
      const open = (await (await h.server.request(`/api/items/${id}/questions`)).json()) as {
        set: { questions: { id: string }[] };
      };
      expect(open.set.questions.map((entry) => entry.id)).not.toContain(q);
    });

    describe('an answer to a retired request is refused on every save route (acceptance 3)', () => {
      const refusedWithWhatChanged = (reply: Awaited<ReturnType<typeof post>>, changed: string) => {
        expect(reply.status, JSON.stringify(reply.body)).toBe(409);
        expect(reply.body.error?.code).toBe('conflict');
        expect(reply.body.error?.message).toContain('Docket withdrew this request');
        expect(reply.body.error?.message).toContain(changed);
        expect(reply.body.error?.message).toContain('Nothing was saved');
      };

      it('the window’s versioned route', async () => {
        await start();
        const { id, run_id, q } = await gapsRequest();
        const { revision } = question(q);
        expectOk(await changeGaps(id, run_id, [{ gap: NEW_GAP }]));
        refusedWithWhatChanged(
          await post(`/api/questions/${q}/answer`, {
            option: GAP_APPROVE_OPTION,
            expected_version: revision,
          }),
          NEW_GAP,
        );
        expect(question(q).answered_at).toBeNull();
        expect(decisionsOn('item', id)).toBe(0);
        expect(status(id)).toBe('planning');
      });

      it('the single answer dialog (items.answer), with the version it read or none', async () => {
        await start();
        const { id, run_id, q } = await gapsRequest();
        const { revision } = question(q);
        expectOk(await changeGaps(id, run_id, [{ gap: NEW_GAP }]));
        // DKT-656's dialog names the version it read; an older page names none. Both say what changed.
        for (const version of [{ expected_version: revision }, {}])
          refusedWithWhatChanged(
            await post(`/api/items/${id}/answer`, {
              question_id: q,
              option: GAP_APPROVE_OPTION,
              ...version,
            }),
            NEW_GAP,
          );
        expect(question(q).answered_at).toBeNull();
        expect(decisionsOn('item', id)).toBe(0);
      });

      it('the chat card (items.answer with its planning choice)', async () => {
        await start();
        const { id, run_id, q } = await planningRequest();
        const { revision } = question(q);
        expectOk(await putPlanning(id, run_id, 'plan.md', '# plan.md\nChanged line'));
        for (const version of [{ expected_version: revision }, {}])
          refusedWithWhatChanged(
            await post(`/api/items/${id}/answer`, {
              question_id: q,
              option: 'Approve planning set',
              ...version,
            }),
            'plan.md',
          );
        expect(question(q).answered_at).toBeNull();
        const approvals = sql()
          .prepare(
            'SELECT count(*) AS n FROM planning_approvals WHERE epic_id = ? AND approved_at IS NOT NULL AND kind = ?',
          )
          .get(id, 'set') as { n: number };
        expect(approvals.n).toBe(0);
      });

      it('Take the recommendation', async () => {
        await start();
        const { id, run_id, q } = await gapsRequest();
        const { revision } = question(q);
        // The page names every question it takes; the route needs two at least.
        const other = several
          ? String(
              expectOk(
                await h.call('ask_owner', {
                  id,
                  run_id,
                  reach: 'ticket',
                  ...askForm('How is nutrition shown?'),
                }),
              ).structured.question_id,
            )
          : // The route is refused before it reads the questions it names.
            'q_not_read_while_off';
        expectOk(await changeGaps(id, run_id, [{ gap: NEW_GAP }]));
        const reply = await post(`/api/items/${id}/questions/recommend`, {
          questions: [
            { id: q, expected_version: revision },
            { id: other, expected_version: several ? question(other).revision : 1 },
          ],
        });
        // With several questions off the route isn't available; nothing is saved either way.
        if (!several) expect(reply.status).toBe(503);
        else refusedWithWhatChanged(reply, NEW_GAP);
        expect(question(q).answered_at).toBeNull();
        if (several) expect(question(other).answered_at).toBeNull();
        expect(decisionsOn('item', id)).toBe(0);
      });
    });
  });
}
