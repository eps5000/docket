/**
 * DKT-153 (DKT-151 T1; FR-002 to FR-007, SC-002 planning half; BUILD_SPEC
 * §5.52), over real MCP clients with synthetic data:
 *
 * - the owner's planning request shows in `get_digest` (`planning_requested`,
 *   structured and text), in `get_context` on the epic and in the change feed
 *   as `epic.planning_requested`; Docket starts no run for it;
 * - a producer's `claim_lead` on the epic picks it up, and every read says by whom;
 * - the planning walk on the epic: the producer claims the requested epic, a
 *   planner child run puts spec.md and plan.md on the epic and creates its
 *   tickets, a verifier child run (another session) records readiness on the
 *   epic, the producer readies the tickets, and no planning ticket exists;
 *   the epic page's `epic_planning` shows the documents, the result and n of N.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { saveWorkflowEdit } from '../../src/domain/agent-files.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import { expectOk, startHarness, textOf, type ContractHarness } from './harness.js';

type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: '' } });
});
afterEach(() => h.close());

const sql = () => h.server.runtime.db.sqlite;
const version = (id: string) =>
  (sql().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }).version;

async function ownerCall(method: 'POST' | 'DELETE', id: string, note?: string): Promise<J> {
  const boot = await h.server.request('/api/bootstrap');
  const csrf = parseSetCookies(boot).docket_csrf!.value;
  const res = await h.server.request(`/api/items/${id}/planning-request`, {
    method,
    headers: {
      'content-type': 'application/json',
      origin: ORIGIN,
      'sec-fetch-site': 'same-origin',
      cookie: `docket_csrf=${csrf}`,
      'x-docket-csrf': csrf,
    },
    body: JSON.stringify({ expected_version: version(id), ...(note ? { note } : {}) }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as J;
}
const ownerRequest = (id: string, note?: string) => ownerCall('POST', id, note);
const ownerWithdraw = (id: string) => ownerCall('DELETE', id);

async function newEpic(): Promise<string> {
  const out = expectOk(
    await h.call('create_item', {
      project: 'RCP',
      type: 'Epic',
      title: 'Synthetic planning epic',
      status: 'inbox',
    }),
  ).structured;
  return (out.item as { id: string }).id;
}

const digest = async () => expectOk(await h.call('get_digest', { project: 'RCP' })).structured as J;
const context = async (id: string) =>
  (expectOk(await h.call('get_context', { id, budget: 'small' })).structured as J).context as J;

describe('the planning request for coordinators (FR-002 to FR-004)', () => {
  it('shows in get_digest, get_context and the change feed, starts no run, and is picked up on claim', async () => {
    const epic = await newEpic();
    const cursor = (await digest()).cursor as string;
    const runsBefore = (sql().prepare('SELECT count(*) AS n FROM runs').get() as { n: number }).n;
    await ownerRequest(epic, 'Plan the import flow first.');

    // Docket starts, schedules or messages no agent: no run exists for the request.
    expect((sql().prepare('SELECT count(*) AS n FROM runs').get() as { n: number }).n).toBe(
      runsBefore,
    );

    const d = await digest();
    expect(d.planning_requested).toMatchObject({
      total: 1,
      rows: [{ id: epic, note: 'Plan the import flow first.' }],
    });
    expect(d.planning_requested.rows[0].picked_up_by).toBeUndefined();
    // A digest since the cursor lists it too: the request touched the epic.
    const since = expectOk(await h.call('get_digest', { project: 'RCP', cursor })).structured as J;
    expect(since.planning_requested.rows.map((r: J) => r.id)).toEqual([epic]);

    const text = textOf(await h.call('get_digest', { project: 'RCP' }, h.b));
    expect(text).toContain('planning requested 1:');
    expect(text).toContain(`${epic} waits for a producer since`);
    expect(text).toContain(`claim_lead ${epic}`);
    expect(text).toContain('note: Plan the import flow first.');

    const changes = expectOk(
      await h.call('get_changes', { project: 'RCP', cursor, types: ['epic.planning_requested'] }),
    ).structured as J;
    expect(changes.events).toHaveLength(1);
    expect(changes.events[0]).toMatchObject({
      item_id: epic,
      type: 'epic.planning_requested',
      actor: 'owner',
    });

    expect((await context(epic)).planning_request).toMatchObject({
      by: 'owner',
      note: 'Plan the import flow first.',
      picked_up_by: null,
    });
    const ctxText = textOf(await h.call('get_context', { id: epic, budget: 'small' }, h.b));
    expect(ctxText).toMatch(
      new RegExp(
        `planning request: the owner asked .*; waiting for a producer to claim_lead ${epic}`,
      ),
    );

    // A producer's claim picks it up.
    const claim = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'rcp-producer' }));
    expect(claim.structured.run_id).toMatch(/^run_/);
    const picked = (await context(epic)).planning_request as J;
    expect(picked).toMatchObject({ picked_up_by: 'rcp-producer' });
    expect(picked.picked_up_at).toEqual(expect.any(String));
    expect((await digest()).planning_requested.rows[0]).toMatchObject({
      id: epic,
      picked_up_by: 'rcp-producer',
    });
    expect(textOf(await h.call('get_digest', { project: 'RCP' }, h.b))).toContain(
      `${epic} picked up by rcp-producer`,
    );
    expect(textOf(await h.call('get_context', { id: epic, budget: 'small' }, h.b))).toContain(
      'planning request: picked up by rcp-producer',
    );
    const granted = sql()
      .prepare("SELECT summary, data FROM events WHERE type = 'claim.granted' AND item_id = ?")
      .get(epic) as { summary: string; data: string };
    expect(granted.summary).toContain('picking up your planning request');
    expect(JSON.parse(granted.data)).toMatchObject({ planning_request_picked_up: true });
  });

  it('lists nothing once the request is withdrawn or the epic is Ready', async () => {
    const withdrawn = await newEpic();
    await ownerRequest(withdrawn);
    expect((await digest()).planning_requested.rows.map((r: J) => r.id)).toEqual([withdrawn]);
    await ownerWithdraw(withdrawn);
    expect((await digest()).planning_requested).toBeUndefined();
    expect((await context(withdrawn)).planning_request).toBeUndefined();

    const epic = await newEpic();
    await ownerRequest(epic);
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(epic);
    expect((await digest()).planning_requested).toBeUndefined();
    expect((await context(epic)).planning_request).toBeUndefined();
  });
});

describe('planning on the epic with child runs, no planning ticket (FR-007, SC-002)', () => {
  it('walks an unplanned epic from the request to Ready tickets', async () => {
    h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
      saveWorkflowEdit(w, {
        project: 'RCP',
        content_md:
          '# Workflow\n\n## Switches\n- Ready authority: producer\n- Solo mode: off\n- Epic run cap: 4\n',
        note: null,
        author: 'owner',
        how: 'You saved',
      }),
    );
    const epic = await newEpic();
    const before = (
      sql().prepare('SELECT id FROM items WHERE epic_id = ?').all(epic) as { id: string }[]
    ).map((r) => r.id);
    await ownerRequest(epic);

    // The producer claims the requested epic.
    const producer = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'rcp-producer' }))
      .structured.run_id as string;

    // A planner child run of the producer's epic run writes the plan and the tickets on the epic.
    const planner = expectOk(
      await h.call('start_run', { id: epic, parent_run_id: producer, agent_label: 'rcp-planner' }),
    ).structured.run_id as string;
    for (const name of ['spec.md', 'plan.md']) {
      expectOk(
        await h.call('put_document', {
          item_id: epic,
          name,
          kind: 'planning',
          content_text: `# ${name}\n\nSynthetic planning text.`,
          run_id: planner,
        }),
      );
    }
    const tickets: string[] = [];
    for (const title of ['Synthetic slice one', 'Synthetic slice two']) {
      const out = expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Implementation',
          title,
          epic,
          status: 'planning',
          outcome_md: 'A synthetic outcome.',
          acceptance: ['A synthetic criterion holds.'],
          shared: 'none',
          run_id: planner,
        }),
      ).structured;
      const item = out.item as { id: string; status: string };
      expect(item.status).toBe('planning');
      tickets.push(item.id);
    }
    expectOk(
      await h.call('finish_run', { run_id: planner, result: 'finished', summary: 'Planned.' }),
    );

    // A verifier child run in another session records readiness on the epic.
    const verifier = expectOk(
      await h.call(
        'start_run',
        { id: epic, parent_run_id: producer, agent_label: 'rcp-verifier' },
        h.b,
      ),
    ).structured.run_id as string;
    expectOk(
      await h.call(
        'add_note',
        {
          id: epic,
          run_id: verifier,
          text: 'Both slices are shaped and finishable.',
          readiness: 'pass',
          tickets,
        },
        h.b,
      ),
    );

    // The producer readies the tickets; the epic stays in Planning for the owner.
    for (const id of tickets) {
      const ready = expectOk(await h.call('set_status', { id, status: 'ready', run_id: producer }))
        .structured.item as { status: string };
      expect(ready.status).toBe('ready');
    }
    // DKT-188: certify the final Ready ticket versions on the epic.
    expectOk(
      await h.call(
        'add_note',
        {
          id: epic,
          run_id: verifier,
          text: 'Final Ready versions checked.',
          readiness: 'pass',
          tickets,
        },
        h.b,
      ),
    );
    expect(
      (sql().prepare('SELECT status FROM items WHERE id = ?').get(epic) as { status: string })
        .status,
    ).toBe('planning');

    // No planning ticket: the epic holds only what it had at creation and the planner's tickets.
    const children = (
      sql().prepare('SELECT id, type FROM items WHERE epic_id = ? ORDER BY id').all(epic) as {
        id: string;
        type: string;
      }[]
    ).map((r) => r.id);
    expect(children.sort()).toEqual([...before, ...tickets].sort());
    expect(
      (
        sql()
          .prepare(
            "SELECT count(*) AS n FROM items WHERE epic_id = ? AND type IN ('Design', 'Exploration')",
          )
          .get(epic) as { n: number }
      ).n,
    ).toBe(0);

    // The epic page follows it all.
    const page = (await (await h.server.request(`/api/items/${epic}`)).json()) as J;
    expect(page.epic_planning).toMatchObject({
      state: 'planning',
      can_request: false,
      request: { picked_up_by: 'rcp-producer' },
      readiness: {
        result: 'pass',
        label: 'rcp-verifier',
        tickets: tickets.map((id) => ({ id, current: true })),
      },
      tickets: { ready: 2, total: before.length + 2 },
    });
    expect(
      (page.item.documents as J[])
        .filter((d) => d.kind === 'planning')
        .map((d) => d.name)
        .sort(),
    ).toEqual(['plan.md', 'spec.md']);
  });
});
