import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { saveWorkflowEdit } from '../../src/domain/agent-files.js';
import { reviewEnvFor, computeFacts } from '../../src/domain/workflow/facts.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { readContext } from '../../src/domain/contracts.js';
import { commitPlan } from '../../src/import/jira/commit.js';
import { mapSnapshot } from '../../src/import/jira/mapper.js';
import { buildReport } from '../../src/import/jira/report.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';

const CAPABILITY = 'fake-host-capability-32-characters-only';
let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({
    env: { DOCKET_ENGINE_WRITES: 'release', DOCKET_HOST_RECEIPT_KEY: CAPABILITY },
  });
  const now = h.server.clock.now().toISOString();
  h.server.runtime.db.sqlite
    .prepare(
      "INSERT INTO project_workflows (id,project_key,version_no,content_md,author,created_at,updated_at) VALUES ('wf_promote_agents','RCP',1,?,'owner',?,?)",
    )
    .run('# Workflow\n\n## Switches\n- Production updates: agents\n', now, now);
});
afterEach(() => h.close());
const sql = () => h.server.runtime.db.sqlite;
const fact = (epic: string) =>
  computeFacts(h.server.runtime.db, epic, h.server.runtime.clock().toISOString(), {
    config: h.server.runtime.config,
  });
const state = (epic: string) =>
  evaluate(h.server.runtime.db, epic, h.server.runtime.clock().toISOString(), {
    config: h.server.runtime.config,
  });

async function ownerRequest(path: string, body: unknown, method = 'POST') {
  const unlock = await h.server.app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  return h.server.app.request(`${ORIGIN}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`,
      'x-docket-csrf': cookies.docket_csrf!.value,
    },
    body: JSON.stringify(body),
  });
}
const ownerPost = (path: string, body: unknown) => ownerRequest(path, body);

async function fixture(skipPacket = false) {
  const epic = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: 'Promote fixture epic',
        status: 'planning',
        outcome_md: 'Release a completed build.',
        acceptance: ['Owner reviews the build.'],
      }),
    ).structured.item as { id: string }
  ).id;
  const ticket = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Implementation',
        title: 'Promote fixture ticket',
        epic,
        status: 'planning',
        outcome_md: 'Complete the build.',
        acceptance: ['Build is complete.'],
        shared: 'none',
      }),
    ).structured.item as { id: string }
  ).id;
  const runId = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }))
    .structured.run_id as string;
  sql().prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)').run(epic);
  sql().prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(epic);
  sql().prepare("UPDATE items SET status = 'done' WHERE id = ?").run(ticket);
  const review = expectOk(
    await h.call('declare_human_review', { id: epic, items: ['Walk the release'], run_id: runId }),
  ).structured.human_review as { id: string }[];
  if (!skipPacket)
    expectOk(
      await h.call('submit_packet', {
        id: epic,
        run_id: runId,
        estimate: '5 min',
        built_from_commit: 'a'.repeat(40),
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
        checked: [],
      }),
    );
  return { epic, ticket, reviewId: review[0]!.id, runId };
}

const acceptedEvent = (epic: string) =>
  sql()
    .prepare(
      "SELECT seq, data, actor_kind FROM events WHERE item_id = ? AND type = 'epic.release_accepted'",
    )
    .all(epic) as { seq: number; data: string; actor_kind: string }[];
const result = (body: unknown, headers: Record<string, string> = {}) =>
  h.server.app.request(`${ORIGIN}/agent/promote-result`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

describe('DKT-262 promotion', () => {
  it.each(['owner', 'agents'] as const)(
    'DKT-549 mixed approval and move accepts once in %s mode',
    async (mode) => {
      if (mode === 'owner')
        sql()
          .prepare('UPDATE project_workflows SET content_md = ? WHERE id = ?')
          .run('## Switches\n- Production updates: owner\n', 'wf_promote_agents');
      const { epic, reviewId, runId } = await fixture(true);
      const rows = expectOk(
        await h.call('declare_human_review', {
          id: epic,
          run_id: runId,
          items: ['Try keyboard navigation'],
        }),
      ).structured.human_review as { id: string }[];
      const movedId = rows.find((row) => row.id !== reviewId)!.id;
      expectOk(
        await h.call('submit_packet', {
          id: epic,
          run_id: runId,
          estimate: '5 min',
          built_from_commit: 'a'.repeat(40),
          how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
          checked: [],
        }),
      );
      const body = {
        round: 1,
        verdicts: [
          { hr_item_id: reviewId, kind: 'approve' },
          {
            hr_item_id: movedId,
            kind: 'defer',
            move: { reason: 'Separate keyboard work', destination: { create_ticket: true } },
          },
        ],
      };
      expect((await ownerPost(`/api/review/${epic}/decisions`, body)).status).toBe(200);
      expect(state(epic).status).toBe('done');
      expect(acceptedEvent(epic)).toHaveLength(1);
      expect(JSON.parse(acceptedEvent(epic)[0]!.data)).toMatchObject({
        moved: [{ hr_item_id: movedId }],
      });
      expect(
        sql().prepare('SELECT count(*) AS n FROM release_promotions WHERE epic_id = ?').get(epic),
      ).toEqual({ n: mode === 'agents' ? 1 : 0 });
      expect((await ownerPost(`/api/review/${epic}/decisions`, body)).status).not.toBe(200);
      expect(acceptedEvent(epic)).toHaveLength(1);
    },
  );

  it.each(['owner', 'agents'] as const)(
    'DKT-549 all moved closes with no acceptance or promotion in %s mode',
    async (mode) => {
      if (mode === 'owner')
        sql()
          .prepare('UPDATE project_workflows SET content_md = ? WHERE id = ?')
          .run('## Switches\n- Production updates: owner\n', 'wf_promote_agents');
      const { epic, reviewId } = await fixture();
      expect(
        (
          await ownerPost(`/api/review/${epic}/decisions`, {
            round: 1,
            verdicts: [
              {
                hr_item_id: reviewId,
                kind: 'defer',
                move: { reason: 'Later scope', destination: { create_ticket: true } },
              },
            ],
          })
        ).status,
      ).toBe(200);
      expect(state(epic).status).toBe('done');
      expect(acceptedEvent(epic)).toHaveLength(0);
      const recorded = sql()
        .prepare(
          "SELECT summary, data FROM events WHERE item_id = ? AND type = 'review.decided' ORDER BY seq DESC LIMIT 1",
        )
        .get(epic) as { summary: string; data: string };
      expect(JSON.parse(recorded.data)).toMatchObject({ moved: [{ hr_item_id: reviewId }] });
      if (mode === 'agents')
        expect(recorded.summary).toContain(
          'nothing was put into production because nothing was verified here',
        );
      expect(
        sql().prepare('SELECT count(*) AS n FROM release_promotions WHERE epic_id = ?').get(epic),
      ).toEqual({ n: 0 });
    },
  );
  it.each(['owner', 'agents'] as const)(
    'DKT-549 approvals across two rounds accept only when the moved item resolves in %s mode',
    async (mode) => {
      if (mode === 'owner')
        sql()
          .prepare('UPDATE project_workflows SET content_md = ? WHERE id = ?')
          .run('## Switches\n- Production updates: owner\n', 'wf_promote_agents');
      const { epic, reviewId, runId } = await fixture();
      const later = expectOk(
        await h.call('declare_human_review', {
          id: epic,
          run_id: runId,
          items: ['Try the later path'],
        }),
      ).structured.human_review as { id: string }[];
      const laterId = later.find((row) => row.id !== reviewId)!.id;
      expect(
        (
          await ownerPost(`/api/review/${epic}/decisions`, {
            round: 1,
            verdicts: [{ hr_item_id: reviewId, kind: 'approve' }],
          })
        ).status,
      ).toBe(200);
      expect(acceptedEvent(epic)).toHaveLength(0);
      expectOk(
        await h.call('submit_packet', {
          id: epic,
          run_id: runId,
          hr_item_ids: [laterId],
          estimate: '5 min',
          built_from_commit: 'a'.repeat(40),
          how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
          checked: [],
        }),
      );
      expect(
        (
          await ownerPost(`/api/review/${epic}/decisions`, {
            round: 2,
            verdicts: [
              {
                hr_item_id: laterId,
                kind: 'defer',
                move: { reason: 'Later scope', destination: { create_ticket: true } },
              },
            ],
          })
        ).status,
      ).toBe(200);
      expect(state(epic).status).toBe('done');
      expect(acceptedEvent(epic)).toHaveLength(1);
      expect(
        sql().prepare('SELECT count(*) AS n FROM release_promotions WHERE epic_id = ?').get(epic),
      ).toEqual({ n: mode === 'agents' ? 1 : 0 });
    },
  );

  it.each(['owner', 'agents'] as const)(
    'DKT-549 placement of an earlier bare deferral is the final acceptance act in %s mode',
    async (mode) => {
      if (mode === 'owner')
        sql()
          .prepare('UPDATE project_workflows SET content_md = ? WHERE id = ?')
          .run('## Switches\n- Production updates: owner\n', 'wf_promote_agents');
      const { epic, reviewId } = await fixture();
      const at = h.server.clock.now().toISOString();
      sql()
        .prepare(
          `INSERT INTO hr_items (id,item_id,text,state,position,added_by,created_at,updated_at)
        VALUES ('hr_old_bare',?,'Try later path','deferred',2,'owner',?,?)`,
        )
        .run(epic, at, at);
      expect(
        (
          await ownerPost(`/api/review/${epic}/decisions`, {
            round: 1,
            verdicts: [{ hr_item_id: reviewId, kind: 'approve' }],
          })
        ).status,
      ).toBe(200);
      expect(acceptedEvent(epic)).toHaveLength(0);
      expect(
        (
          await ownerPost('/api/deferred/hr_old_bare/follow-up', {
            move: { reason: 'Separate review', destination: { create_ticket: true } },
          })
        ).status,
      ).toBe(200);
      expect(acceptedEvent(epic)).toHaveLength(1);
      expect(state(epic).status).toBe('done');
      expect(
        sql().prepare('SELECT count(*) AS n FROM release_promotions WHERE epic_id = ?').get(epic),
      ).toEqual({ n: mode === 'agents' ? 1 : 0 });
    },
  );
  it.each(['owner', 'agents'] as const)(
    'DKT-549 Undo and reapproval replaces the undone acceptance in %s mode',
    async (mode) => {
      if (mode === 'owner')
        sql()
          .prepare('UPDATE project_workflows SET content_md = ? WHERE id = ?')
          .run('## Switches\n- Production updates: owner\n', 'wf_promote_agents');
      const { epic, reviewId } = await fixture();
      const first = await ownerPost(`/api/review/${epic}/decisions`, {
        round: 1,
        verdicts: [{ hr_item_id: reviewId, kind: 'approve' }],
      });
      expect(first.status).toBe(200);
      const mutation = ((await first.json()) as { mutation_id: string }).mutation_id;
      expect((await ownerPost(`/api/mutations/${mutation}/undo`, {})).status).toBe(200);
      expect(
        (
          await ownerPost(`/api/review/${epic}/decisions`, {
            round: 1,
            verdicts: [{ hr_item_id: reviewId, kind: 'approve' }],
          })
        ).status,
      ).toBe(200);
      expect(
        sql()
          .prepare(
            `SELECT count(*) AS n FROM events e WHERE e.item_id = ?
        AND e.type = 'epic.release_accepted' AND json_extract(e.data, '$.undo_of') IS NULL
        AND NOT EXISTS (SELECT 1 FROM events u WHERE json_extract(u.data, '$.undo_of') = e.mutation_id)`,
          )
          .get(epic),
      ).toEqual({ n: 1 });
      expect(
        sql().prepare('SELECT count(*) AS n FROM release_promotions WHERE epic_id = ?').get(epic),
      ).toEqual({ n: mode === 'agents' ? 1 : 0 });
    },
  );
  it('accepts a later reviewed Build decision after an earlier promotion failed', async () => {
    const { epic, ticket, reviewId, runId } = await fixture(true);
    const check = (
      expectOk(
        await h.call('set_checks', {
          id: epic,
          run_id: runId,
          checks: [{ text: 'Check the shared Dev result after acceptance', after_review: true }],
        }),
      ).structured.checks as { id: string }[]
    )[0]!;
    expectOk(
      await h.call('submit_packet', {
        id: epic,
        run_id: runId,
        estimate: '5 min',
        built_from_commit: 'a'.repeat(40),
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
        checked: [],
      }),
    );
    expect(
      (
        await ownerPost(`/api/review/${epic}/decisions`, {
          round: 1,
          verdicts: [{ hr_item_id: reviewId, kind: 'approve' }],
        })
      ).status,
    ).toBe(200);
    const first = JSON.parse(acceptedEvent(epic)[0]!.data).accept_decision_id as string;
    expect(
      (
        await result(
          {
            epic,
            accept_decision_id: first,
            ok: false,
            step: 'promote',
            log_tail: 'fixture failure',
          },
          { 'x-docket-host-capability': CAPABILITY },
        )
      ).status,
    ).toBe(200);
    sql().prepare("UPDATE items SET status='progress', closed_at=NULL WHERE id=?").run(ticket);
    h.server.clock.advance(1_000);
    sql()
      .prepare("UPDATE items SET status='done', closed_at=? WHERE id=?")
      .run(h.server.clock.now().toISOString(), ticket);
    expectOk(
      await h.call('update_check', {
        id: epic,
        run_id: runId,
        check_id: check.id,
        state: 'pass',
        evidence: 'Shared Dev result checked after the newer Build.',
      }),
    );
    expectOk(
      await h.call('submit_packet', {
        id: epic,
        run_id: runId,
        estimate: '5 min',
        built_from_commit: 'b'.repeat(40),
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
        checked: [],
      }),
    );
    expect(
      (
        await ownerPost(`/api/review/${epic}/decisions`, {
          round: 2,
          verdicts: [{ hr_item_id: reviewId, kind: 'approve' }],
        })
      ).status,
    ).toBe(200);
    expect(acceptedEvent(epic)).toHaveLength(2);
    expect(
      sql().prepare('SELECT count(*) AS n FROM release_promotions WHERE epic_id=?').get(epic),
    ).toEqual({ n: 2 });
  });
  it.each([
    ['owner', '# Workflow\n\n## Switches\n- Production updates: owner\n'],
    ['missing line', '# Workflow\n\n## Switches\n- Ready authority: producer\n'],
  ])('%s mode accepts and closes without starting a promotion', async (_mode, notes) => {
    sql()
      .prepare('UPDATE project_workflows SET content_md = ? WHERE id = ?')
      .run(notes, 'wf_promote_agents');
    const { epic, reviewId } = await fixture();
    const response = await ownerPost(`/api/review/${epic}/decisions`, {
      round: 1,
      verdicts: [{ hr_item_id: reviewId, kind: 'approve' }],
    });
    expect(response.status).toBe(200);
    expect(state(epic)).toMatchObject({ status: 'done', substatus: 'released' });
    expect(acceptedEvent(epic)).toHaveLength(1);
    expect(
      sql().prepare('SELECT count(*) AS n FROM release_promotions WHERE epic_id = ?').get(epic),
    ).toEqual({ n: 0 });
    const config = await h.server.app.request(
      `${ORIGIN}/agent/promote-config?epic=${epic}&event_cursor=${acceptedEvent(epic)[0]!.seq}`,
      { headers: { 'x-docket-host-capability': CAPABILITY } },
    );
    expect(config.status).toBe(404);
  });

  it('owner mode can undo acceptance without a promotion row', async () => {
    sql()
      .prepare('UPDATE project_workflows SET content_md = ? WHERE id = ?')
      .run('## Switches\n- Production updates: owner\n', 'wf_promote_agents');
    const { epic, reviewId } = await fixture();
    const accepted = await ownerPost(`/api/review/${epic}/decisions`, {
      round: 1,
      verdicts: [{ hr_item_id: reviewId, kind: 'approve' }],
    });
    expect(accepted.status).toBe(200);
    const mutation = ((await accepted.json()) as { mutation_id: string }).mutation_id;
    expect((await ownerPost(`/api/mutations/${mutation}/undo`, {})).status).toBe(200);
    expect(sql().prepare('SELECT state FROM hr_items WHERE id = ?').get(reviewId)).toEqual({
      state: 'ready',
    });
  });

  it('can deploy after accepted review while an after-review check remains', async () => {
    const { epic, reviewId, runId } = await fixture(true);
    expectOk(
      await h.call('set_checks', {
        id: epic,
        run_id: runId,
        checks: [{ text: 'Post-acceptance check on shared Dev', after_review: true }],
      }),
    );
    expectOk(
      await h.call('submit_packet', {
        id: epic,
        run_id: runId,
        estimate: '5 min',
        built_from_commit: 'a'.repeat(40),
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
        checked: [],
      }),
    );
    expect(
      (
        await ownerPost(`/api/review/${epic}/decisions`, {
          round: 1,
          verdicts: [{ hr_item_id: reviewId, kind: 'approve' }],
        })
      ).status,
    ).toBe(200);
    expect(state(epic).status).not.toBe('done');
    const event = acceptedEvent(epic)[0]!;
    const config = await h.server.app.request(
      `${ORIGIN}/agent/promote-config?epic=${epic}&event_cursor=${event.seq}`,
      { headers: { 'x-docket-host-capability': CAPABILITY } },
    );
    expect(config.status).toBe(200);
    expect(await config.json()).toMatchObject({
      state: 'running',
      accepted_commit: 'a'.repeat(40),
    });
  });

  it('accepts a running deploy failure receipt after the owner changes the switch', async () => {
    const { epic, reviewId } = await fixture();
    expect(
      (
        await ownerPost(`/api/review/${epic}/decisions`, {
          round: 1,
          verdicts: [{ hr_item_id: reviewId, kind: 'approve' }],
        })
      ).status,
    ).toBe(200);
    const decision = JSON.parse(acceptedEvent(epic)[0]!.data).accept_decision_id as string;
    sql()
      .prepare('UPDATE project_workflows SET content_md = ? WHERE id = ?')
      .run('## Switches\n- Production updates: owner\n', 'wf_promote_agents');
    expect(
      (
        await result(
          { epic, accept_decision_id: decision, ok: false, step: 'promote', log_tail: 'exit_1' },
          { 'x-docket-host-capability': CAPABILITY },
        )
      ).status,
    ).toBe(200);
    expect(
      sql().prepare('SELECT state FROM release_promotions WHERE epic_id = ?').get(epic),
    ).toEqual({ state: 'failed' });
  });

  it('serves a legacy runner a nonempty compatibility marker without asking it for smoke evidence', async () => {
    const { epic, reviewId } = await fixture();
    expect(
      (
        await ownerPost(`/api/review/${epic}/decisions`, {
          round: 1,
          verdicts: [{ hr_item_id: reviewId, kind: 'approve' }],
        })
      ).status,
    ).toBe(200);
    const event = acceptedEvent(epic)[0]!;
    const config = await h.server.app.request(
      `${ORIGIN}/agent/promote-config?epic=${epic}&event_cursor=${event.seq}`,
      { headers: { 'x-docket-host-capability': CAPABILITY } },
    );
    expect(config.status).toBe(200);
    expect(await config.json()).toMatchObject({
      state: 'running',
      smoke_command: expect.any(String),
    });
    expect(
      (
        await result(
          {
            epic,
            accept_decision_id: JSON.parse(event.data).accept_decision_id,
            ok: true,
            step: 'promote',
            log_tail: 'exit_0',
          },
          { 'x-docket-host-capability': CAPABILITY },
        )
      ).status,
    ).toBe(200);
    const after = await h.server.app.request(
      `${ORIGIN}/agent/promote-config?epic=${epic}&event_cursor=${event.seq}`,
      { headers: { 'x-docket-host-capability': CAPABILITY } },
    );
    expect(await after.json()).toMatchObject({ state: 'passed', smoke_command: null });
  });

  it('preserves owner approval of a document-only built-in Epic release', async () => {
    const { epic, reviewId, runId } = await fixture(true);
    const at = h.server.clock.now().toISOString();
    const docId = `doc_${epic}_plan`;
    sql()
      .prepare(
        "INSERT INTO documents (id,project_key,item_id,name,kind,created_at,updated_at) VALUES (?,'RCP',?,'plan.md','planning',?,?)",
      )
      .run(docId, epic, at, at);
    sql()
      .prepare(
        "INSERT INTO document_versions (id,document_id,version_no,mime,size,sha256,path,created_by,created_at,updated_at) VALUES (?,?,1,'text/markdown',10,'abc',?,'test',?,?)",
      )
      .run(`dv_${docId}`, docId, `RCP/${docId}/v1/plan.md`, at, at);
    expectOk(
      await h.call('submit_packet', {
        id: epic,
        run_id: runId,
        estimate: '5 min',
        built_from_documents: [{ name: 'plan.md', version: 1 }],
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.', 'Read plan.md.'],
        checked: [],
      }),
    );
    const response = await ownerPost(`/api/review/${epic}/decisions`, {
      round: 1,
      verdicts: [{ hr_item_id: reviewId, kind: 'approve' }],
    });
    expect(response.status).toBe(200);
    expect(acceptedEvent(epic)).toHaveLength(1);
    expect(JSON.parse(acceptedEvent(epic)[0]!.data)).not.toHaveProperty('accepted_commit');
    expect(JSON.parse(acceptedEvent(epic)[0]!.data)).toHaveProperty('code_release', false);
    const config = await h.server.app.request(
      `${ORIGIN}/agent/promote-config?epic=${epic}&event_cursor=${acceptedEvent(epic)[0]!.seq}`,
      { headers: { 'x-docket-host-capability': CAPABILITY } },
    );
    expect(config.status).toBe(200);
    expect(await config.json()).toMatchObject({ code_release: false, accepted_commit: null });
  });
  it('refuses ambiguous legacy short-SHA approval without an acceptance event or promotion', async () => {
    const { epic, reviewId } = await fixture();
    sql().prepare("UPDATE packets SET built_from_commit = 'aaaaaaa' WHERE item_id = ?").run(epic);
    sql()
      .prepare(
        "INSERT INTO commits (id,item_id,sha,reported_by,reported_at,created_at,updated_at) VALUES ('c_ambiguous_before', ?, ?, 'test', '2026-12-10', '2026-12-10', '2026-12-10')",
      )
      .run(epic, 'aaaaaaa' + 'b'.repeat(33));
    const response = await ownerPost(`/api/review/${epic}/decisions`, {
      round: 1,
      verdicts: [{ hr_item_id: reviewId, kind: 'approve' }],
    });
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toMatch(/full|ambiguous/i);
    expect(acceptedEvent(epic)).toHaveLength(0);
    expect(
      sql().prepare('SELECT count(*) AS n FROM release_promotions WHERE epic_id = ?').get(epic),
    ).toEqual({ n: 0 });
    expect(
      sql()
        .prepare(
          'SELECT count(*) AS n FROM review_decisions d JOIN packets p ON p.id = d.packet_id WHERE p.item_id = ?',
        )
        .get(epic),
    ).toEqual({ n: 0 });
  });
  it('requires a full SHA before a code-release epic packet can reach owner acceptance', async () => {
    const { epic, runId } = await fixture(true);
    const short = await h.call('submit_packet', {
      id: epic,
      run_id: runId,
      estimate: '5 min',
      built_from_commit: 'aaaaaaa',
      how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
      checked: [],
    });
    expect(short.isError).toBe(true);
    expect((short.structuredContent as { code: string }).code).toBe('validation');
  });

  it('resolves a legacy short accepted packet only from one recorded full commit', async () => {
    const { epic, reviewId } = await fixture();
    sql().prepare("UPDATE packets SET built_from_commit = 'aaaaaaa' WHERE item_id = ?").run(epic);
    expect(
      (
        await ownerPost(`/api/review/${epic}/decisions`, {
          round: 1,
          verdicts: [{ hr_item_id: reviewId, kind: 'approve' }],
        })
      ).status,
    ).toBe(200);
    const url = `${ORIGIN}/agent/promote-config?epic=${encodeURIComponent(epic)}&event_cursor=${acceptedEvent(epic)[0]!.seq}`;
    const read = async () =>
      (
        await h.server.app.request(url, { headers: { 'x-docket-host-capability': CAPABILITY } })
      ).json() as Promise<{ accepted_commit: string | null; code_release: boolean }>;
    expect((await read()).accepted_commit).toBe('a'.repeat(40));
    expect((await read()).code_release).toBe(true);
    sql()
      .prepare(
        "INSERT INTO commits (id,item_id,sha,reported_by,reported_at,created_at,updated_at) VALUES ('c_ambiguous', ?, ?, 'test', '2026-12-10', '2026-12-10', '2026-12-10')",
      )
      .run(epic, 'aaaaaaa' + 'b'.repeat(33));
    expect((await read()).accepted_commit).toBe('a'.repeat(40));
  });
  it('refuses approval of a commitless code-release packet before promotion', async () => {
    const { epic, reviewId } = await fixture();
    sql().prepare('UPDATE packets SET built_from_commit = NULL WHERE item_id = ?').run(epic);
    const response = await ownerPost(`/api/review/${epic}/decisions`, {
      round: 1,
      verdicts: [{ hr_item_id: reviewId, kind: 'approve' }],
    });
    expect(response.status).toBe(400);
    expect(acceptedEvent(epic)).toHaveLength(0);
    expect(
      sql().prepare('SELECT count(*) AS n FROM release_promotions WHERE epic_id = ?').get(epic),
    ).toEqual({ n: 0 });
  });
  it('lets the epic producer write the pending postmortem, then locks released agent edits', async () => {
    const { epic, ticket, reviewId, runId } = await fixture();
    sql().prepare('DELETE FROM workflow_grandfathered WHERE epic_id = ?').run(epic);
    expect(
      (
        await ownerPost(`/api/review/${epic}/decisions`, {
          round: 1,
          verdicts: [{ hr_item_id: reviewId, kind: 'approve' }],
        })
      ).status,
    ).toBe(200);
    const decision = JSON.parse(acceptedEvent(epic)[0]!.data).accept_decision_id as string;
    expect(
      (
        await result(
          { epic, accept_decision_id: decision, ok: true, step: 'promote', log_tail: 'fake pass' },
          { 'x-docket-host-capability': CAPABILITY },
        )
      ).status,
    ).toBe(200);
    expect(state(epic)).toMatchObject({ status: 'done', substatus: 'postmortem_pending' });
    const at = h.server.clock.now().toISOString();
    sql()
      .prepare(
        "INSERT INTO runs (id, item_id, client, is_lead, state, last_signal_at, last_signal_kind, created_at, updated_at) VALUES ('run_postmortem_resource', ?, 'test', 1, 'finished', ?, 'report', ?, ?)",
      )
      .run(ticket, at, at, at);
    sql()
      .prepare(
        "INSERT INTO run_resources (id, run_id, kind, label, locator, started_at, created_at, updated_at) VALUES ('rsc_postmortem', 'run_postmortem_resource', 'temp_dir', 'fixture', '{}', ?, ?, ?)",
      )
      .run(at, at, at);
    const version = () =>
      (sql().prepare('SELECT version FROM items WHERE id = ?').get(epic) as { version: number })
        .version;
    expectOk(
      await h.call('update_item', {
        id: epic,
        expected_version: version(),
        postmortem: {},
        run_id: runId,
      }),
    );
    expect(state(epic)).toMatchObject({ status: 'done', substatus: 'postmortem_pending' });
    expectOk(
      await h.call('update_item', {
        id: epic,
        expected_version: version(),
        postmortem: {},
        run_id: runId,
      }),
    );
    expect(state(epic)).toMatchObject({ status: 'done', substatus: 'postmortem_pending' });
    sql().prepare("UPDATE run_resources SET released_at = ? WHERE id = 'rsc_postmortem'").run(at);
    expect(state(epic)).toMatchObject({ status: 'done', substatus: 'released' });
    const rejected = await h.call('update_item', {
      id: epic,
      expected_version: version(),
      postmortem: {},
      run_id: runId,
    });
    expect(rejected.structuredContent).toMatchObject({ code: 'forbidden' });
    expect(
      (
        await ownerRequest(
          `/api/items/${epic}`,
          { expected_version: version(), postmortem: {} },
          'PATCH',
        )
      ).status,
    ).toBe(200);
  });
  it('serves no new command but accepts a started deploy failure after the owner cancels an epic', async () => {
    h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test-notes', args: {} }, (w) =>
      saveWorkflowEdit(w, {
        project: 'RCP',
        content_md:
          '## Switches\n- Production updates: agents\n- Promote command: fake-promote\n- Smoke command: fake-smoke',
        note: null,
        author: 'owner',
        how: 'You saved',
      }),
    );
    const { epic, reviewId } = await fixture();
    expect(
      (
        await ownerPost(`/api/review/${epic}/decisions`, {
          round: 1,
          verdicts: [{ hr_item_id: reviewId, kind: 'approve' }],
        })
      ).status,
    ).toBe(200);
    const event = acceptedEvent(epic)[0]!;
    const decision = JSON.parse(event.data).accept_decision_id as string;
    sql().prepare("UPDATE items SET status = 'canceled' WHERE id = ?").run(epic);
    const config = await h.server.app.request(
      `${ORIGIN}/agent/promote-config?epic=${epic}&event_cursor=${event.seq}`,
      { headers: { 'x-docket-host-capability': CAPABILITY } },
    );
    expect(config.status).toBe(200);
    expect(await config.json()).toMatchObject({
      state: 'stale',
      accepted_commit: null,
      promote_command: null,
      smoke_command: null,
    });
    expect(
      (
        await result(
          { epic, accept_decision_id: decision, ok: false, step: 'promote', log_tail: 'exit_1' },
          { 'x-docket-host-capability': CAPABILITY },
        )
      ).status,
    ).toBe(200);
    expect(
      sql()
        .prepare(
          "SELECT count(*) AS n FROM items WHERE type = 'Bug' AND title LIKE 'Investigate failed update%'",
        )
        .get(),
    ).toEqual({ n: 1 });
  });

  it('serves no new command but accepts a started deploy receipt after a newer packet', async () => {
    const { epic, reviewId } = await fixture();
    expect(
      (
        await ownerPost(`/api/review/${epic}/decisions`, {
          round: 1,
          verdicts: [{ hr_item_id: reviewId, kind: 'approve' }],
        })
      ).status,
    ).toBe(200);
    const event = acceptedEvent(epic)[0]!;
    const decision = JSON.parse(event.data).accept_decision_id as string;
    const when = '2026-11-06T12:00:00.000Z';
    sql()
      .prepare(
        "INSERT INTO packets (id,item_id,round,content_hash,created_by,state,version,created_at,updated_at) VALUES (?,?,2,?,'producer','open',1,?,?)",
      )
      .run('pkt_01M935STALEPACKET0000000', epic, 'c'.repeat(64), when, when);
    const config = await h.server.app.request(
      `${ORIGIN}/agent/promote-config?epic=${epic}&event_cursor=${event.seq}`,
      { headers: { 'x-docket-host-capability': CAPABILITY } },
    );
    expect(config.status).toBe(200);
    expect(await config.json()).toMatchObject({
      state: 'stale',
      promote_command: null,
      smoke_command: null,
    });
    expect(
      (
        await result(
          { epic, accept_decision_id: decision, ok: true, step: 'promote', log_tail: 'exit_0' },
          { 'x-docket-host-capability': CAPABILITY },
        )
      ).status,
    ).toBe(200);
  });

  it('does not serve commands while pinned, but accepts a started deploy receipt', async () => {
    h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test-notes', args: {} }, (w) =>
      saveWorkflowEdit(w, {
        project: 'RCP',
        content_md:
          '## Switches\n- Production updates: agents\n- Promote command: fake-promote\n- Smoke command: fake-smoke',
        note: null,
        author: 'owner',
        how: 'You saved',
      }),
    );
    const { epic, reviewId } = await fixture();
    expect(
      (
        await ownerPost(`/api/review/${epic}/decisions`, {
          round: 1,
          verdicts: [{ hr_item_id: reviewId, kind: 'approve' }],
        })
      ).status,
    ).toBe(200);
    const event = acceptedEvent(epic)[0]!;
    const decision = JSON.parse(event.data).accept_decision_id as string;
    sql()
      .prepare(
        "UPDATE items SET status_pin = 'review', status_pin_at = ?, status_pin_by = 'owner' WHERE id = ?",
      )
      .run('2026-11-06T11:00:01.000Z', epic);
    const config = await h.server.app.request(
      `${ORIGIN}/agent/promote-config?epic=${epic}&event_cursor=${event.seq}`,
      { headers: { 'x-docket-host-capability': CAPABILITY } },
    );
    expect(config.status).toBe(200);
    expect(await config.json()).toMatchObject({
      state: 'stale',
      promote_command: null,
      smoke_command: null,
    });
    expect(
      (
        await result(
          { epic, accept_decision_id: decision, ok: true, step: 'promote', log_tail: 'exit_0' },
          { 'x-docket-host-capability': CAPABILITY },
        )
      ).status,
    ).toBe(200);
  });
  it('uses the saved review-environment switch and keeps a missing switch on merge', () => {
    expect(reviewEnvFor(h.server.runtime.db, 'RCP')).toBe('merge');
    h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test-notes', args: {} }, (w) =>
      saveWorkflowEdit(w, {
        project: 'RCP',
        content_md:
          '## Switches\n- Review environment: shared Dev\n- Promote command: fake-promote\n- Smoke command: fake-smoke',
        note: null,
        author: 'owner',
        how: 'You saved',
      }),
    );
    expect(reviewEnvFor(h.server.runtime.db, 'RCP')).toBe('shared Dev');
  });

  it('emits one owner accept event with its decision id, never for findings or replay', async () => {
    const { epic, reviewId } = await fixture();
    const body = { round: 1, verdicts: [{ hr_item_id: reviewId, kind: 'approve' }] };
    expect(acceptedEvent(epic)).toHaveLength(0);
    expect((await ownerPost(`/api/review/${epic}/decisions`, body)).status).toBe(200);
    const events = acceptedEvent(epic);
    expect(events).toHaveLength(1);
    expect(events[0]!.actor_kind).toBe('owner');
    expect(JSON.parse(events[0]!.data)).toMatchObject({
      epic,
      accept_decision_id: expect.stringMatching(/^rd_/),
    });
    expect((await ownerPost(`/api/review/${epic}/decisions`, body)).status).not.toBe(200);
    expect(acceptedEvent(epic)).toHaveLength(1);
  });

  it.each([
    [{ kind: 'changes', into: 'bug', note: 'Fix the release defect' }],
    [
      {
        kind: 'defer',
        move: { reason: 'Later release check', destination: { create_ticket: true } },
      },
    ],
  ])('does not emit acceptance for a finding or defer', async (verdict) => {
    const { epic, reviewId } = await fixture();
    expect(
      (
        await ownerPost(`/api/review/${epic}/decisions`, {
          round: 1,
          verdicts: [{ hr_item_id: reviewId, ...verdict }],
        })
      ).status,
    ).toBe(200);
    expect(acceptedEvent(epic)).toHaveLength(0);
    expect(
      sql().prepare('SELECT count(*) AS n FROM release_promotions WHERE epic_id = ?').get(epic),
    ).toEqual({ n: 0 });
  });

  it('reaches Done after accepted promotion while postmortem and resource cleanup remain open', async () => {
    const { epic, ticket, reviewId } = await fixture();
    expect(
      (
        await ownerPost(`/api/review/${epic}/decisions`, {
          round: 1,
          verdicts: [{ hr_item_id: reviewId, kind: 'approve' }],
        })
      ).status,
    ).toBe(200);
    sql().prepare('DELETE FROM workflow_grandfathered WHERE epic_id = ?').run(epic);
    const at = h.server.clock.now().toISOString();
    sql()
      .prepare(
        "INSERT INTO runs (id, item_id, client, is_lead, state, last_signal_at, last_signal_kind, created_at, updated_at) VALUES ('run_pending_cleanup', ?, 'test', 1, 'finished', ?, 'report', ?, ?)",
      )
      .run(ticket, at, at, at);
    sql()
      .prepare(
        `INSERT INTO resource_register
          (id, request_key, request_hash, kind, state, custody, item_id, run_id, host_id,
           identity_key, identity, receipt_boundary, lease_holder, lease_expires_at,
           hold_reason, created_at, updated_at)
         VALUES ('rrg_pending_cleanup', 'request_pending_cleanup', '', 'container', 'unknown',
                 'held', ?, 'run_pending_cleanup', 'local', NULL, NULL, 'before_use',
                 'run_pending_cleanup', ?, 'Host outcome unknown', ?, ?)`,
      )
      .run(ticket, at, at, at);
    const decision_id = JSON.parse(acceptedEvent(epic)[0]!.data).accept_decision_id as string;
    const args = {
      epic,
      accept_decision_id: decision_id,
      ok: true,
      step: 'promote',
      log_tail: 'fake command passed',
    };
    const configUrl = `${ORIGIN}/agent/promote-config?epic=${encodeURIComponent(epic)}&event_cursor=${acceptedEvent(epic)[0]!.seq}`;
    expect((await h.server.app.request(configUrl)).status).toBe(403);
    const config = await h.server.app.request(configUrl, {
      headers: { 'x-docket-host-capability': CAPABILITY },
    });
    expect(config.status).toBe(200);
    expect(await config.json()).toMatchObject({
      accept_decision_id: decision_id,
      state: 'running',
      accepted_commit: 'a'.repeat(40),
      review_env: 'merge',
      promote_command: null,
      smoke_command: 'DKT637_NO_PRODUCTION_CHECK_UPGRADE_HOST_RUNNER',
    });
    expect(
      (await result(args, { authorization: `Bearer ${h.server.runtime.secrets.agentToken()}` }))
        .status,
    ).toBe(403);
    expect((await result(args)).status).toBe(403);
    expect(fact(epic).promote_running).toBe(true);
    expect((await result(args, { 'x-docket-host-capability': CAPABILITY })).status).toBe(200);
    expect(
      (await result({ ...args, step: 'smoke' }, { 'x-docket-host-capability': CAPABILITY })).status,
    ).toBe(400);
    expect(fact(epic).smoke_passed).toBe(false);
    expect(fact(epic).postmortem_recorded).toBe(false);
    expect(fact(epic).resources_cleared).toBe(false);
    expect(state(epic)).toMatchObject({ status: 'done', substatus: 'postmortem_pending' });
    expect(
      (sql().prepare('SELECT status FROM items WHERE id = ?').get(epic) as { status: string })
        .status,
    ).toBe('done');
    expect(
      (await result({ ...args, step: 'promote' }, { 'x-docket-host-capability': CAPABILITY }))
        .status,
    ).toBe(200);
    expect(
      sql()
        .prepare(
          "SELECT count(*) AS n FROM events WHERE item_id = ? AND type = 'item.updated' AND json_extract(data, '$.promotion.step') IS NOT NULL",
        )
        .get(epic),
    ).toEqual({ n: 1 });
  });

  it('fails once at promote and refuses a later automatic success', async () => {
    const { epic, reviewId } = await fixture();
    expect(
      (
        await ownerPost(`/api/review/${epic}/decisions`, {
          round: 1,
          verdicts: [{ hr_item_id: reviewId, kind: 'approve' }],
        })
      ).status,
    ).toBe(200);
    const decision_id = JSON.parse(acceptedEvent(epic)[0]!.data).accept_decision_id as string;
    const headers = { 'x-docket-host-capability': CAPABILITY };
    expect(
      (
        await result(
          {
            epic,
            accept_decision_id: decision_id,
            ok: false,
            step: 'promote',
            log_tail: 'fake command failed',
          },
          headers,
        )
      ).status,
    ).toBe(200);
    expect(fact(epic).promote_failed).toBe(true);
    expect(state(epic)).toMatchObject({ status: 'done', substatus: 'released' });
    expect(
      sql()
        .prepare(
          "SELECT count(*) AS n FROM items WHERE project_key = 'RCP' AND type = 'Bug' AND title = ?",
        )
        .get(`Investigate failed update for ${epic}`),
    ).toEqual({ n: 1 });
    const needs = h.server.runtime.services.views.needsYou(
      readContext(h.server.runtime.db, OWNER_ACTOR, h.server.runtime.clock()),
      { scope: 'RCP' },
    );
    expect(
      (needs.handled_by_others ?? []).filter((problem) => problem.kind === 'promote_failed'),
    ).toEqual([]);
    const bug = sql()
      .prepare("SELECT id FROM items WHERE project_key = 'RCP' AND type = 'Bug' AND title = ?")
      .get(`Investigate failed update for ${epic}`) as { id: string };
    sql().prepare("UPDATE items SET status = 'done' WHERE id = ?").run(bug.id);
    const settled = h.server.runtime.services.views.needsYou(
      readContext(h.server.runtime.db, OWNER_ACTOR, h.server.runtime.clock()),
      { scope: 'RCP' },
    );
    expect(
      (settled.handled_by_others ?? []).filter((problem) => problem.kind === 'promote_failed'),
    ).toEqual([]);
    expect(
      (
        await result(
          { epic, accept_decision_id: decision_id, ok: true, step: 'smoke', log_tail: '' },
          headers,
        )
      ).status,
    ).toBe(400);
  });

  it('rejects smoke after one successful detached promote', async () => {
    const { epic, reviewId } = await fixture();
    expect(
      (
        await ownerPost(`/api/review/${epic}/decisions`, {
          round: 1,
          verdicts: [{ hr_item_id: reviewId, kind: 'approve' }],
        })
      ).status,
    ).toBe(200);
    const accept_decision_id = JSON.parse(acceptedEvent(epic)[0]!.data)
      .accept_decision_id as string;
    const headers = { 'x-docket-host-capability': CAPABILITY };
    expect(
      (
        await result(
          { epic, accept_decision_id, ok: true, step: 'promote', log_tail: 'exit_0' },
          headers,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await result(
          { epic, accept_decision_id, ok: false, step: 'smoke', log_tail: 'exit_1' },
          headers,
        )
      ).status,
    ).toBe(400);
    expect(fact(epic)).toMatchObject({ promote_failed: false, smoke_passed: false });
    expect(state(epic)).toMatchObject({ status: 'done', substatus: 'released' });
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(epic)).toEqual({
      status: 'done',
    });
  });

  it('makes unconfirmed host process termination explicit to the producer', async () => {
    const { epic, reviewId } = await fixture();
    expect(
      (
        await ownerPost(`/api/review/${epic}/decisions`, {
          round: 1,
          verdicts: [{ hr_item_id: reviewId, kind: 'approve' }],
        })
      ).status,
    ).toBe(200);
    const accept_decision_id = JSON.parse(acceptedEvent(epic)[0]!.data)
      .accept_decision_id as string;
    expect(
      (
        await result(
          {
            epic,
            accept_decision_id,
            ok: false,
            step: 'promote',
            log_tail: 'termination_unconfirmed',
          },
          { 'x-docket-host-capability': CAPABILITY },
        )
      ).status,
    ).toBe(200);
    const detail = h.server.runtime.services.views.itemDetail(
      readContext(h.server.runtime.db, OWNER_ACTOR, h.server.runtime.clock()),
      { id: epic },
    );
    expect((detail.problems ?? []).find((row) => row.kind === 'promote_failed')).toBeUndefined();
    const bug = sql()
      .prepare(
        "SELECT description_md FROM items WHERE project_key = 'RCP' AND type = 'Bug' AND title = ?",
      )
      .get(`Investigate failed update for ${epic}`) as { description_md: string };
    expect(bug.description_md).toContain('termination could not be confirmed');
  });

  it('clears an older failure problem when a newer owner-reviewed attempt exists', async () => {
    const { epic, reviewId } = await fixture();
    expect(
      (
        await ownerPost(`/api/review/${epic}/decisions`, {
          round: 1,
          verdicts: [{ hr_item_id: reviewId, kind: 'approve' }],
        })
      ).status,
    ).toBe(200);
    const oldDecision = JSON.parse(acceptedEvent(epic)[0]!.data).accept_decision_id as string;
    expect(
      (
        await result(
          { epic, accept_decision_id: oldDecision, ok: false, step: 'promote', log_tail: 'exit_1' },
          { 'x-docket-host-capability': CAPABILITY },
        )
      ).status,
    ).toBe(200);
    const problems = () =>
      (
        h.server.runtime.services.views.needsYou(
          readContext(h.server.runtime.db, OWNER_ACTOR, h.server.runtime.clock()),
          { scope: 'RCP' },
        ).handled_by_others ?? []
      ).filter((problem) => problem.kind === 'promote_failed');
    expect(problems()).toHaveLength(0);
    const newDecision = 'rd_01M935TESTNEWDECISION0000000';
    const newPacket = 'pkt_01M935TESTNEWPACKET000000';
    const when = '2026-11-06T12:00:00.000Z';
    sql()
      .prepare(
        "INSERT INTO packets (id,item_id,round,content_hash,created_by,state,version,created_at,updated_at) VALUES (?,?,2,?,'producer','decided',1,?,?)",
      )
      .run(newPacket, epic, 'b'.repeat(64), when, when);
    sql()
      .prepare(
        "INSERT INTO review_decisions (id,packet_id,hr_item_id,kind,decided_at,created_at,updated_at) VALUES (?,?,?,'approve',?,?,?)",
      )
      .run(newDecision, newPacket, reviewId, when, when, when);
    sql()
      .prepare(
        "INSERT INTO release_promotions (id,epic_id,project_key,accept_decision_id,state,created_at,updated_at) VALUES (?,?,?,?,'running',?,?)",
      )
      .run('pro_01M935TESTNEWATTEMPT0000', epic, 'RCP', newDecision, when, when);
    expect(problems()).toHaveLength(0);
  });

  it('undo and project deletion remove their promotion rows', async () => {
    const { epic, reviewId } = await fixture();
    const accepted = await ownerPost(`/api/review/${epic}/decisions`, {
      round: 1,
      verdicts: [{ hr_item_id: reviewId, kind: 'approve' }],
    });
    const mutation = ((await accepted.json()) as { mutation_id: string }).mutation_id;
    expect((await ownerPost(`/api/mutations/${mutation}/undo`, {})).status).toBe(200);
    expect(
      sql().prepare('SELECT count(*) AS n FROM release_promotions WHERE epic_id = ?').get(epic),
    ).toEqual({ n: 0 });
    const deleted = await ownerRequest('/api/projects/RCP', { confirm_key: 'RCP' }, 'DELETE');
    expect(deleted.status).toBe(200);
    expect(
      sql()
        .prepare('SELECT count(*) AS n FROM release_promotions WHERE project_key = ?')
        .get('RCP'),
    ).toEqual({ n: 0 });
  });

  it('a Jira-imported epic has no promotion attempt or promotion problem', () => {
    const plan = mapSnapshot({
      site: 'https://jira.example.test',
      project: { key: 'JX', name: 'Imported release fixture' },
      fields: [],
      issues: [
        {
          id: '1',
          key: 'JX-1',
          fields: {
            summary: 'Imported epic',
            issuetype: { name: 'Epic' },
            status: { name: 'To Do', statusCategory: { key: 'new' } },
          },
        },
      ],
      comments: {},
    });
    h.server.runtime.write.run(
      { actor: OWNER_ACTOR, operation: 'test.jira-import', args: {} },
      (w) =>
        commitPlan(w, {
          import_id: 'imp_dkt262',
          site: 'https://jira.example.test',
          plan,
          report: buildReport(plan),
          target: { kind: 'new', key: 'JX', name: 'Imported release fixture' },
          docsDir: h.server.runtime.config.paths.docs,
          documents: h.server.runtime.services.documents,
          known: [],
        }),
    );
    expect(
      sql().prepare('SELECT count(*) AS n FROM release_promotions WHERE project_key = ?').get('JX'),
    ).toEqual({ n: 0 });
    expect(fact('JX-1')).toMatchObject({
      promote_running: false,
      promote_failed: false,
      smoke_passed: false,
    });
    expect(
      (
        h.server.runtime.services.views.needsYou(
          readContext(h.server.runtime.db, OWNER_ACTOR, h.server.runtime.clock()),
          { scope: 'JX' },
        ).handled_by_others ?? []
      ).filter((problem) => problem.kind === 'promote_failed'),
    ).toEqual([]);
  });

  it('uses indexed receipt and fact reads without scanning items or events', async () => {
    const { epic, reviewId } = await fixture();
    expect(
      (
        await ownerPost(`/api/review/${epic}/decisions`, {
          round: 1,
          verdicts: [{ hr_item_id: reviewId, kind: 'approve' }],
        })
      ).status,
    ).toBe(200);
    const accepted = sql()
      .prepare("SELECT data FROM events WHERE item_id = ? AND type = 'epic.release_accepted'")
      .get(epic) as { data: string };
    const decision = JSON.parse(accepted.data).accept_decision_id;
    for (const [query, args] of [
      [
        'SELECT * FROM release_promotions WHERE epic_id = ? AND accept_decision_id = ?',
        [epic, decision],
      ],
      [
        'SELECT r.state FROM release_promotions r JOIN review_decisions d ON d.id = r.accept_decision_id WHERE r.epic_id = ? AND d.packet_id = ? LIMIT 1',
        [
          epic,
          (
            sql().prepare('SELECT packet_id FROM review_decisions WHERE id = ?').get(decision) as {
              packet_id: string;
            }
          ).packet_id,
        ],
      ],
      ["SELECT r.epic_id FROM release_promotions r WHERE r.state = 'failed'", []],
      [
        "SELECT r.epic_id FROM release_promotions r WHERE r.state = 'failed' AND NOT EXISTS (SELECT 1 FROM release_promotions newer WHERE newer.epic_id = r.epic_id AND (newer.created_at > r.created_at OR (newer.created_at = r.created_at AND newer.id > r.id)))",
        [],
      ],
    ] as const) {
      const details = sql()
        .prepare(`EXPLAIN QUERY PLAN ${query}`)
        .all(...args) as { detail: string }[];
      expect(details.filter((row) => /\bSCAN (?:items|events)\b/i.test(row.detail))).toEqual([]);
      expect(
        details.some((row) =>
          /SEARCH.*(?:release_promotions_accept|release_promotions_state_project)/i.test(
            row.detail,
          ),
        ),
      ).toBe(true);
    }
  });
});
