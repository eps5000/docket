import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { HTTP_STATUS } from '@docket/shared';
import { expectOk, startHarness, type ContractHarness } from './harness.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { applyTransitions } from '../../src/domain/workflow/transitions.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

const db = () => h.server.runtime.db.sqlite;

async function ownerApi() {
  const unlock = await h.server.app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  const cookie = `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`;
  return async (method: string, path: string, body?: unknown) => {
    const response = await h.server.app.request(`${ORIGIN}${path}`, {
      method,
      headers: {
        cookie,
        'x-docket-csrf': cookies.docket_csrf!.value,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
}

async function createTicket() {
  return (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Implementation',
        title: 'Pinned ticket',
        status: 'planning',
        outcome_md: 'A pinned outcome.',
        acceptance: ['Owner can hold the status.'],
        shared: 'none',
      }),
    ).structured.item as { id: string }
  ).id;
}

describe('DKT-260 planning writer', () => {
  it('lets owner Ready authority start standalone work without pinning its next transition', async () => {
    await h.close();
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning,build,release' } });
    const id = await createTicket();
    const owner = await ownerApi();
    const version = (
      db().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }
    ).version;
    const ready = await owner('PATCH', `/api/items/${id}`, {
      expected_version: version,
      status: 'ready',
    });
    expect(ready.status).toBe(200);
    expect(db().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(id)).toEqual({
      status: 'ready',
      status_pin: null,
    });
    expectOk(await h.call('claim_lead', { id, agent_label: 'standalone-builder' }));
    expect(db().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(id)).toEqual({
      status: 'progress',
      status_pin: null,
    });
    expect(
      evaluate(h.server.runtime.db, id, h.server.runtime.clock().toISOString()).flags,
    ).toMatchObject({
      pinned: false,
      disagrees: false,
    });
  });

  it('migrates owner status pins as nullable item columns', async () => {
    const id = await createTicket();
    const row = db()
      .prepare('SELECT status_pin, status_pin_at, status_pin_by FROM items WHERE id = ?')
      .get(id) as {
      status_pin: string | null;
      status_pin_at: string | null;
      status_pin_by: string | null;
    };
    expect(row).toEqual({ status_pin: null, status_pin_at: null, status_pin_by: null });
  });

  it('keeps the legacy set_status response and event when writes are disabled', async () => {
    const id = await createTicket();
    const result = expectOk(
      await h.call('set_status', { id, status: 'canceled', reason: 'No longer needed' }),
    ).structured;
    expect((result.item as { status: string }).status).toBe('canceled');
    const event = db()
      .prepare(
        "SELECT data FROM events WHERE item_id = ? AND type = 'item.status_changed' ORDER BY seq DESC LIMIT 1",
      )
      .get(id) as { data: string };
    expect(JSON.parse(event.data)).toMatchObject({ status: { old: 'planning', new: 'canceled' } });
    expect(JSON.parse(event.data)).not.toHaveProperty('engine');
  });

  it('refuses an agent Ready move owned by the planning engine with the next action', async () => {
    expect(HTTP_STATUS.engine_owned).toBe(409);
    await h.close();
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning' } });
    const epic = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'Engine epic',
          status: 'planning',
          outcome_md: 'An engine planned outcome.',
          acceptance: ['Build ticket becomes Ready.'],
        }),
      ).structured.item as { id: string }
    ).id;
    const ticket = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Implementation',
          title: 'Engine ticket',
          status: 'planning',
          epic,
          outcome_md: 'A build outcome.',
          acceptance: ['Engine moves it.'],
          shared: 'none',
        }),
      ).structured.item as { id: string }
    ).id;
    const result = await h.call('set_status', { id: ticket, status: 'ready' });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      code: 'engine_owned',
      details: { next_action: expect.any(String), workflow_state: { phase: 'planning' } },
    });
    expect(db().prepare('SELECT status FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'planning',
    });
  });

  it('keeps an epic Inbox to Planning move with the owner request when enabled', async () => {
    await h.close();
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning' } });
    const epic = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'Owner request epic',
          status: 'inbox',
          outcome_md: 'An owner-requested outcome.',
          acceptance: ['Planning starts on request.'],
        }),
      ).structured.item as { id: string }
    ).id;
    const result = await h.call('set_status', { id: epic, status: 'planning' });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      code: 'engine_owned',
      details: { next_action: expect.any(String) },
    });
  });

  it('holds an owner status pin through a later transition and shows disagreement', async () => {
    await h.close();
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning' } });
    const epic = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'Ready epic',
          status: 'planning',
          outcome_md: 'A bounded outcome.',
          acceptance: ['A ticket is built.'],
        }),
      ).structured.item as { id: string }
    ).id;
    const ticket = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Implementation',
          title: 'Ready ticket',
          status: 'planning',
          epic,
          outcome_md: 'A ticket outcome.',
          acceptance: ['A ticket is built.'],
          shared: 'none',
        }),
      ).structured.item as { id: string }
    ).id;
    db().prepare("UPDATE items SET status = 'ready' WHERE id IN (?, ?)").run(epic, ticket);
    const version = (
      db().prepare('SELECT version FROM items WHERE id = ?').get(ticket) as { version: number }
    ).version;
    const owner = await ownerApi();
    expect(
      (
        await owner('PATCH', `/api/items/${ticket}`, {
          expected_version: version,
          status: 'planning',
        })
      ).status,
    ).toBe(200);
    const pinned = db()
      .prepare('SELECT status, status_pin, status_pin_at, status_pin_by FROM items WHERE id = ?')
      .get(ticket) as Record<string, unknown>;
    expect(pinned).toMatchObject({
      status: 'planning',
      status_pin: 'planning',
      status_pin_by: 'owner',
    });
    expect(pinned.status_pin_at).toEqual(expect.any(String));
    for (const type of ['run.started', 'note.added', 'artifact.linked'] as const)
      h.server.runtime.write.run(
        { actor: OWNER_ACTOR, operation: `test ${type}`, args: {} },
        (w) => {
          const seq = w.event({
            type,
            summary: `A later ${type} event`,
            item_id: ticket,
            project_key: 'RCP',
          });
          expect(
            applyTransitions(w, [ticket], { event_seq: seq }, w.now, h.server.runtime.config).moved,
          ).toEqual([]);
        },
      );
    expect(db().prepare('SELECT status FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'planning',
    });
    expect(
      evaluate(h.server.runtime.db, ticket, h.server.runtime.clock().toISOString()).flags,
    ).toMatchObject({ pinned: true, disagrees: true });
    const shown = expectOk(await h.call('get_item', { id: ticket })).structured.item as {
      workflow_state: { flags: { pinned: boolean; disagrees: boolean } };
    };
    expect(shown.workflow_state.flags).toMatchObject({ pinned: true, disagrees: true });
    const clear = await owner('DELETE', `/api/items/${ticket}/status-pin`);
    expect(clear.status).toBe(200);
    expect(db().prepare('SELECT status_pin FROM items WHERE id = ?').get(ticket)).toEqual({
      status_pin: null,
    });
    expect(db().prepare('SELECT status FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'ready',
    });
    const undo = await owner('POST', `/api/mutations/${String(clear.body.mutation_id)}/undo`);
    expect(undo.status).toBe(200);
    expect(db().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'planning',
      status_pin: 'planning',
    });
  });

  it('does not pin an unchanged owner status that agrees with the facts', async () => {
    await h.close();
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning' } });
    const id = await createTicket();
    const version = (
      db().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }
    ).version;
    const owner = await ownerApi();
    const patch = await owner('PATCH', `/api/items/${id}`, {
      expected_version: version,
      status: 'planning',
    });
    expect(patch.status).toBe(200);
    expect(db().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(id)).toEqual({
      status: 'planning',
      status_pin: null,
    });
    expect(db().prepare('SELECT status_pin FROM items WHERE id = ?').get(id)).toEqual({
      status_pin: null,
    });
  });

  it('replaces an old override with an agreeing owner move and restores it on Undo', async () => {
    await h.close();
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning,build,release' } });
    const epic = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'Parent ready for Build',
          status: 'planning',
          outcome_md: 'Build is approved.',
          acceptance: ['Build ticket becomes Ready.'],
        }),
      ).structured.item as { id: string }
    ).id;
    const id = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Implementation',
          title: 'Override then agree',
          status: 'planning',
          epic,
          outcome_md: 'Implement approved work.',
          acceptance: ['Owner move is reversible.'],
          shared: 'none',
        }),
      ).structured.item as { id: string }
    ).id;
    db().prepare("UPDATE items SET status = 'ready' WHERE id IN (?, ?)").run(epic, id);
    const owner = await ownerApi();
    let version = (
      db().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }
    ).version;
    expect(
      (await owner('PATCH', `/api/items/${id}`, { expected_version: version, status: 'planning' }))
        .status,
    ).toBe(200);
    expect(db().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(id)).toEqual({
      status: 'planning',
      status_pin: 'planning',
    });
    version = (
      db().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }
    ).version;
    const agreeing = await owner('PATCH', `/api/items/${id}`, {
      expected_version: version,
      status: 'ready',
    });
    expect(agreeing.status).toBe(200);
    expect(db().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(id)).toEqual({
      status: 'ready',
      status_pin: null,
    });
    expect(
      (await owner('POST', `/api/mutations/${String(agreeing.body.mutation_id)}/undo`)).status,
    ).toBe(200);
    expect(db().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(id)).toEqual({
      status: 'planning',
      status_pin: 'planning',
    });
  });

  it('replaces a prior pin when the owner cancels and restores it on Undo', async () => {
    await h.close();
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning,build,release' } });
    const id = await createTicket();
    db()
      .prepare(
        "UPDATE items SET status = 'progress', status_pin = 'progress', status_pin_at = ?, status_pin_by = 'owner' WHERE id = ?",
      )
      .run(new Date().toISOString(), id);
    const owner = await ownerApi();
    const version = (
      db().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }
    ).version;
    const canceled = await owner('POST', `/api/items/${id}/cancel`, {
      expected_version: version,
      reason: 'Owner canceled the work.',
    });
    expect(canceled.status).toBe(200);
    expect(db().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(id)).toEqual({
      status: 'canceled',
      status_pin: null,
    });
    expect(
      (await owner('POST', `/api/mutations/${String(canceled.body.mutation_id)}/undo`)).status,
    ).toBe(200);
    expect(db().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(id)).toEqual({
      status: 'progress',
      status_pin: 'progress',
    });
  });

  it('keeps an in-flight epic at its existing phase floor', async () => {
    await h.close();
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning' } });
    const epic = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'Grandfathered epic',
          status: 'planning',
          outcome_md: 'Already building.',
          acceptance: ['Build remains open.'],
        }),
      ).structured.item as { id: string }
    ).id;
    db().prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(epic);
    h.server.runtime.write.run(
      { actor: OWNER_ACTOR, operation: 'test in-flight event', args: {} },
      (w) => {
        const seq = w.event({
          type: 'note.added',
          summary: 'Existing build activity',
          item_id: epic,
          project_key: 'RCP',
        });
        expect(
          applyTransitions(w, [epic], { event_seq: seq }, w.now, h.server.runtime.config).moved,
        ).toEqual([]);
      },
    );
    expect(db().prepare('SELECT status FROM items WHERE id = ?').get(epic)).toEqual({
      status: 'progress',
    });
  });

  it('moves a verified epic and all Build tickets to Ready in the readiness transaction', async () => {
    await h.close();
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning' } });
    const epic = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'Planning group',
          status: 'planning',
          outcome_md: 'A planned outcome.',
          acceptance: ['Build is ready.'],
        }),
      ).structured.item as { id: string }
    ).id;
    const lead = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }))
      .structured.run_id as string;
    for (const name of ['spec.md', 'plan.md', 'prototype.html'])
      expectOk(
        await h.call('put_document', {
          item_id: epic,
          name,
          kind: 'planning',
          content_text: `# ${name}`,
          run_id: lead,
        }),
      );
    const pinned = db()
      .prepare(
        `SELECT d.name, v.id AS document_version_id FROM documents d
      JOIN document_versions v ON v.document_id = d.id WHERE d.item_id = ? AND d.kind = 'planning'`,
      )
      .all(epic);
    const at = h.server.runtime.clock().toISOString();
    for (const kind of ['outcomes', 'set']) {
      db()
        .prepare(
          `INSERT INTO decision_records
        (id, project_key, scope_kind, scope_id, title, decision_md, authority, author, created_at, updated_at)
        VALUES (?, 'RCP', 'epic', ?, 'Planning approval', 'Approved by owner', 'owner', 'owner', ?, ?)`,
        )
        .run(`dec_t5_${kind}`, epic, at, at);
      db()
        .prepare(
          `INSERT INTO questions (id, item_id, text, asked_by, answer, answered_at, created_at, updated_at)
        VALUES (?, ?, 'Planning approval?', 'planner', 'Yes', ?, ?, ?)`,
        )
        .run(`q_t5_${kind}`, epic, at, at, at);
      db()
        .prepare(
          `INSERT INTO planning_approvals
        (id, epic_id, kind, question_id, documents_json, decision_id, approved_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          `pap_t5_${kind}`,
          epic,
          kind,
          `q_t5_${kind}`,
          JSON.stringify(kind === 'set' ? pinned : []),
          `dec_t5_${kind}`,
          at,
          at,
          at,
        );
    }
    const tickets: string[] = [];
    for (const type of ['Implementation', 'Bug', 'Implementation']) {
      const ticket = (
        expectOk(
          await h.call('create_item', {
            project: 'RCP',
            type,
            title: `${type} child`,
            status: 'planning',
            epic,
            outcome_md: 'A build outcome.',
            acceptance:
              type === 'Bug'
                ? ['The outcome is proven.', 'Regression test: planning-bug.test.ts']
                : ['The outcome is proven.'],
            shared: 'none',
          }),
        ).structured.item as { id: string }
      ).id;
      tickets.push(ticket);
      if (type === 'Bug')
        expectOk(
          await h.call('set_checks', {
            id: ticket,
            checks: [{ text: 'Regression test: planning-bug.test.ts' }],
          }),
        );
    }
    const early = await h.call('claim_lead', { id: tickets[0], agent_label: 'early' }, h.b);
    expect(early.isError).toBe(true);
    expect(early.structuredContent).toMatchObject({ code: 'epic_not_ready' });
    const verifier = expectOk(
      await h.call('start_run', { id: epic, parent_run_id: lead, agent_label: 'verifier' }, h.b),
    ).structured.run_id as string;
    expectOk(
      await h.call(
        'add_note',
        {
          id: epic,
          run_id: verifier,
          text: 'Current planning and tickets pass.',
          readiness: 'pass',
          tickets,
        },
        h.b,
      ),
    );
    const rows = db()
      .prepare(
        'SELECT id, status FROM items WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id',
      )
      .all(JSON.stringify([epic, ...tickets])) as { id: string; status: string }[];
    expect(rows).toEqual([epic, ...tickets].sort().map((id) => ({ id, status: 'ready' })));
    const events = db()
      .prepare(
        "SELECT item_id, data FROM events WHERE type = 'item.status_changed' AND item_id IN (SELECT value FROM json_each(?)) AND json_extract(data, '$.engine') = 1 ORDER BY seq",
      )
      .all(JSON.stringify([epic, ...tickets])) as { item_id: string; data: string }[];
    expect(events.map((e) => e.item_id)).toEqual([epic, ...tickets]);
    // A second SQLite connection cannot observe an epic-only intermediate
    // state while the writer reconciles all three items under one write lock.
    db()
      .prepare("UPDATE items SET status = 'planning' WHERE id IN (SELECT value FROM json_each(?))")
      .run(JSON.stringify([epic, ...tickets]));
    const reader = new Database(h.server.runtime.db.path, { readonly: true });
    const observed = () =>
      reader
        .prepare(
          'SELECT id, status FROM items WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id',
        )
        .all(JSON.stringify([epic, ...tickets])) as { id: string; status: string }[];
    try {
      h.server.runtime.write.run(
        { actor: OWNER_ACTOR, operation: 'test concurrent visibility', args: {} },
        (w) => {
          const seq = w.event({
            type: 'note.added',
            summary: 'Reconcile the verified planning set',
            item_id: epic,
            project_key: 'RCP',
          });
          expect(
            applyTransitions(
              w,
              [epic, ...tickets],
              { event_seq: seq },
              w.now,
              h.server.runtime.config,
            ).moved,
          ).toHaveLength(4);
          expect(observed()).toEqual(
            [epic, ...tickets].sort().map((id) => ({ id, status: 'planning' })),
          );
        },
      );
      expect(observed()).toEqual([epic, ...tickets].sort().map((id) => ({ id, status: 'ready' })));
    } finally {
      reader.close();
    }
    // A second server has its own SQLite connection. It races a real claim
    // against the complete Ready move at the same fixed clock instant.
    db()
      .prepare("UPDATE items SET status = 'planning' WHERE id IN (SELECT value FROM json_each(?))")
      .run(JSON.stringify([epic, ...tickets]));
    const other = await startHarness({
      seed: false,
      dataDir: h.server.dataDir,
      env: { DOCKET_ENGINE_WRITES: 'planning' },
      autoClaimParent: false,
    });
    try {
      expect(other.server.runtime.db.path).toBe(h.server.runtime.db.path);
      expect(other.server.runtime.db.sqlite).not.toBe(h.server.runtime.db.sqlite);
      const before = await other.call('claim_lead', { id: tickets[0], agent_label: 'before' });
      expect(before.structuredContent).toMatchObject({ code: 'epic_not_ready' });
      const inRace = other.call('claim_lead', { id: tickets[0], agent_label: 'racing' });
      let moveCauseSeq = 0;
      h.server.runtime.write.run(
        { actor: OWNER_ACTOR, operation: 'test Ready/claim race', args: {} },
        (w) => {
          const seq = w.event({
            type: 'note.added',
            summary: 'Reconcile before a concurrent claim',
            item_id: epic,
            project_key: 'RCP',
          });
          moveCauseSeq = seq;
          expect(
            applyTransitions(
              w,
              [epic, ...tickets],
              { event_seq: seq },
              w.now,
              h.server.runtime.config,
            ).moved,
          ).toHaveLength(4);
        },
      );
      const raced = await inRace;
      expect(
        raced.isError ? (raced.structuredContent as { code: string }).code : 'admitted',
      ).toMatch(/^(epic_not_ready|admitted)$/);
      if (!raced.isError) {
        const boundary = db()
          .prepare(
            `SELECT
              (SELECT max(seq) FROM events WHERE type = 'item.status_changed'
                AND json_extract(data, '$.cause_event_seq') = ?) AS last_ready_seq,
              (SELECT max(seq) FROM events WHERE type = 'claim.granted' AND item_id = ?) AS claim_seq`,
          )
          .get(moveCauseSeq, tickets[0]) as { last_ready_seq: number; claim_seq: number };
        expect(boundary.claim_seq).toBeGreaterThan(boundary.last_ready_seq);
      }
      expect(
        db()
          .prepare(
            'SELECT status FROM items WHERE id IN (SELECT value FROM json_each(?)) AND id != ?',
          )
          .all(JSON.stringify(tickets), tickets[0]),
      ).toEqual([{ status: 'ready' }, { status: 'ready' }]);
      const third = await h.connect({ name: 'independent-build-agent', version: '1' });
      const claims = await Promise.all([
        raced.isError
          ? h.call('claim_lead', { id: tickets[0], agent_label: 'first' }, h.b)
          : Promise.resolve(raced),
        h.call('claim_lead', { id: tickets[0], agent_label: 'second' }, third),
      ]);
      expect(claims.filter((c) => !c.isError)).toHaveLength(1);
      expect(
        claims.filter((c) => c.isError).map((c) => (c.structuredContent as { code: string }).code),
      ).toEqual(['conflict']);
    } finally {
      await other.close();
    }
    expect(
      (
        db()
          .prepare(
            "SELECT count(*) AS n FROM runs WHERE item_id = ? AND is_lead = 1 AND state IN ('open','needs_input','parked')",
          )
          .get(tickets[0]) as { n: number }
      ).n,
    ).toBe(1);
    // With only Planning writes enabled, a Build claim stays Ready until the
    // Build writer is enabled. Other approved tickets remain claimable.
    expect(db().prepare('SELECT status FROM items WHERE id = ?').get(epic)).toMatchObject({
      status: 'ready',
    });
    for (const id of tickets.slice(1))
      expectOk(await h.call('claim_lead', { id, agent_label: `builder-${id}` }, h.b));
    // A new child after the first claim has not passed mid-flight triage/scope.
    h.server.clock.advance(1_000);
    const late = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Implementation',
          title: 'Late Build request',
          status: 'planning',
          epic,
          outcome_md: 'A later outcome.',
          acceptance: ['The later outcome is checked.'],
          shared: 'none',
        }),
      ).structured.item as { id: string }
    ).id;
    expect(evaluate(h.server.runtime.db, late, h.server.runtime.clock().toISOString()).phase).toBe(
      'build',
    );
    expectOk(await h.call('claim_lead', { id: late, agent_label: 'late-build' }, h.b));
  });

  it('admits a Build claim by open phase even if the stored ticket status still says Planning', async () => {
    await h.close();
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning' } });
    const epic = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'Phase gate epic',
          status: 'planning',
          outcome_md: 'One outcome.',
          acceptance: ['A ticket is built.'],
        }),
      ).structured.item as { id: string }
    ).id;
    expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }));
    const ticket = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Implementation',
          title: 'Phase gate ticket',
          status: 'planning',
          epic,
          outcome_md: 'A shaped outcome.',
          acceptance: ['It is built.'],
          shared: 'none',
        }),
      ).structured.item as { id: string }
    ).id;
    db().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(epic);
    expect(
      evaluate(h.server.runtime.db, ticket, h.server.runtime.clock().toISOString()).phase,
    ).toBe('build');
    const claim = expectOk(
      await h.call('claim_lead', { id: ticket, agent_label: 'implementer' }, h.b),
    ).structured;
    expect(claim.run_id).toEqual(expect.any(String));
  });

  it('writes the owner planning request status through the engine when enabled', async () => {
    await h.close();
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning' } });
    const epic = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'Request engine epic',
          status: 'inbox',
          outcome_md: 'One bounded outcome.',
          acceptance: ['Plan it.'],
        }),
      ).structured.item as { id: string }
    ).id;
    const version = (
      db().prepare('SELECT version FROM items WHERE id = ?').get(epic) as { version: number }
    ).version;
    const owner = await ownerApi();
    const request = await owner('POST', `/api/items/${epic}/planning-request`, {
      expected_version: version,
    });
    expect(request.status).toBe(200);
    expect(db().prepare('SELECT status FROM items WHERE id = ?').get(epic)).toEqual({
      status: 'planning',
    });
    const event = db()
      .prepare(
        "SELECT data FROM events WHERE item_id = ? AND type = 'item.status_changed' ORDER BY seq DESC LIMIT 1",
      )
      .get(epic) as { data: string };
    expect(JSON.parse(event.data)).toMatchObject({
      engine: true,
      status: { old: 'inbox', new: 'planning' },
    });
    expect(
      (await owner('POST', `/api/mutations/${String(request.body.mutation_id)}/undo`)).status,
    ).toBe(200);
    expect(db().prepare('SELECT status FROM items WHERE id = ?').get(epic)).toEqual({
      status: 'inbox',
    });
  });
});
