import type { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { readContext, runSessionRoutes } from '../../src/domain/contracts.js';
import { createTestDb, insertItem, insertProject } from '../helpers.js';
import { newRunResumeToken, runResumeDigest } from '../../src/run-resume.js';
import { CLIENT_A, expectForbidden, expectToolError, expectOk, startHarness } from './harness.js';

it('explains how to continue after a credentialed lead session ends without renewing refused calls', async () => {
  const h = await startHarness();
  try {
    const id = 'RCP-17';
    const agent_label = 'session-worker';
    const claimed = await h.call('claim_lead', { id, agent_label, resume_capability: true });
    const run_id = expectOk(claimed).structured.run_id as string;
    const token = claimed._meta?.['docket/run_resume_token'] as string;
    const { db, mcp } = h.server.runtime;
    const read = () =>
      db.sqlite
        .prepare(
          'SELECT session_id, resume_token_digest, lease_expires_at, state FROM runs WHERE id = ?',
        )
        .get(run_id) as { session_id: string; lease_expires_at: string };
    const transport = h.a.transport as StreamableHTTPClientTransport;
    const before = read();
    expect(before).toMatchObject({
      session_id: transport.sessionId,
      resume_token_digest: runResumeDigest(run_id, token),
      state: 'open',
      lease_expires_at: expect.any(String),
    });
    expect(mcp.hasStream(before.session_id)).toBe(true);
    await transport.terminateSession();
    await h.a.close();
    expect(mcp.session(before.session_id)).toBeUndefined();
    const next = await h.connect(CLIENT_A);
    h.server.clock.advance(60_000);
    const heartbeat = await h.call('heartbeat', { run_id }, next);
    const afterHeartbeat = read();
    h.server.clock.advance(60_000);
    const note = { id, run_id, text: 'Continuing work.' };
    const write = await h.call('add_note', note, next);
    expect(afterHeartbeat).toEqual(before);
    expect(read()).toEqual(before);
    for (const result of [heartbeat, write]) {
      const { message } = expectForbidden(result);
      expect.soft(message).toContain('recover_run_session');
      expect.soft(message).toContain('start_run');
    }
    expectOk(
      await h.call(
        'recover_run_session',
        {
          target_run_id: run_id,
          agent_label,
          role: 'implementer',
          resume_token: token,
          next_resume_token: newRunResumeToken(),
        },
        next,
      ),
    );
    expectOk(await h.call('heartbeat', { run_id }, next));
    expectOk(await h.call('add_note', note, next));
    expect(Date.parse(read().lease_expires_at)).toBeGreaterThan(
      Date.parse(before.lease_expires_at),
    );
  } finally {
    await h.close();
  }
});

it('lets a fresh client continue under a child without the lead token or a change of lead', async () => {
  const h = await startHarness();
  try {
    const id = 'RCP-17';
    const run_id = expectOk(
      await h.call('claim_lead', { id, agent_label: 'lead', resume_capability: true }),
    ).structured.run_id as string;
    const transport = h.a.transport as StreamableHTTPClientTransport;
    const session = transport.sessionId!;
    const refused = async () => expectForbidden(await h.call('heartbeat', { run_id }, h.b)).message;
    const live = await refused();
    expect(live).toContain('stream is live');
    expect(live).not.toMatch(/recover_run_session|start_run|take_over/);
    await transport.terminateSession();
    await h.a.close();
    const { db, mcp, config } = h.server.runtime;
    expect(mcp.session(session)).toBeUndefined();
    const lead = () =>
      db.sqlite
        .prepare(
          "SELECT id, lease_expires_at FROM runs WHERE item_id = ? AND is_lead = 1 AND state = 'open'",
        )
        .get(id);
    const original = lead();
    expect(original).toMatchObject({ id: run_id });
    h.server.clock.advance(60_000);
    const ended = await refused();
    expect(ended).not.toContain(session);
    expect(ended).toContain(`parent_run_id ${run_id}`);
    expect(ended).toMatch(/recover_run_session.*start_run.*claim_lead.*docket-lead-release/);
    expect(ended).not.toContain('take_over');
    expect(ended).toContain('cannot renew or take over');
    const child = expectOk(
      await h.call(
        'start_run',
        { id, parent_run_id: run_id, agent_label: 'continuation', resume_capability: true },
        h.b,
      ),
    ).structured.run_id;
    expect(child).toEqual(expect.any(String));
    expect(child).not.toBe(run_id);
    expectOk(await h.call('heartbeat', { run_id: child }, h.b));
    expectOk(
      await h.call('add_note', { id, run_id: child, text: 'Work continues under the child.' }, h.b),
    );
    expect(lead()).toEqual(original);
    h.server.clock.advance(config.leaseMs);
    const expired = await refused();
    expect(expired).toContain('expired');
    expect(expired).not.toMatch(/recover_run_session|start_run/);
    const replacement = expectOk(
      await h.call('claim_lead', { id, agent_label: 'replacement', resume_capability: true }, h.b),
    ).structured.run_id;
    expect(lead()).toMatchObject({ id: replacement });
    expectOk(await h.call('heartbeat', { run_id: replacement }, h.b));
  } finally {
    await h.close();
  }
});

it('routes parked epic recovery to its recorded producer without suggesting lease expiry or host release', async () => {
  const h = await startHarness();
  try {
    const id = 'RCP-1';
    const agent_label = 'rcp-1-producer';
    const { db } = h.server.runtime;
    const { version } = db.sqlite.prepare('SELECT version FROM items WHERE id = ?').get(id) as {
      version: number;
    };
    expectOk(await h.call('update_item', { id, expected_version: version, producer: agent_label }));
    const run_id = expectOk(
      await h.call('claim_lead', { id, agent_label, resume_capability: true }),
    ).structured.run_id;
    expectOk(
      await h.call('park_run', {
        run_id,
        reason: 'Awaiting coordinator relay.',
        waiting_on: { orchestrator: true },
      }),
    );
    await (h.a.transport as StreamableHTTPClientTransport).terminateSession();
    await h.a.close();
    const { message } = expectForbidden(await h.call('heartbeat', { run_id }, h.b));
    expect(message).toMatch(/recover_run_session.*start_run.*silence.*producer.*claim_lead/);
    expect(message).not.toMatch(/lease expiry|docket-lead-release|take_over/);
    h.server.clock.advance(h.server.runtime.config.takeoverAfterMs + 1);
    expect(message).toMatch(/recorded connection.*docket-producer-replace.*owner/);
    // A label alone does not prove continuity for a parked epic with no checkout.
    expectToolError(await h.call('claim_lead', { id, agent_label }, h.b), 'takeover_needs_triage');
  } finally {
    await h.close();
  }
});

it('orders a ticket producer ahead of host release and never suggests takeover by a child', async () => {
  const h = await startHarness();
  try {
    const id = 'RCP-17';
    const producer = 'rcp-1-producer';
    const sql = h.server.runtime.db.sqlite;
    sql.prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = ?").run(id);
    const { version } = sql.prepare("SELECT version FROM items WHERE id = 'RCP-1'").get() as {
      version: number;
    };
    expectOk(
      await h.call('update_item', { id: 'RCP-1', expected_version: version, producer }, h.b),
    );
    expectOk(await h.call('claim_lead', { id: 'RCP-1', agent_label: producer }, h.b));
    const run_id = expectOk(
      await h.call('claim_lead', {
        id,
        producer,
        agent_label: 'ticket-worker',
        resume_capability: true,
      }),
    ).structured.run_id;
    await (h.a.transport as StreamableHTTPClientTransport).terminateSession();
    await h.a.close();
    const { message } = expectForbidden(await h.call('heartbeat', { run_id }, h.b));
    expect(message).toMatch(
      /start_run.*claim_lead.*recorded producer.*release_lead.*own lead run.*docket-lead-release/,
    );
  } finally {
    await h.close();
  }
});

it.each([
  ['open', true, ['live']],
  ['open', false, ['recover', 'child', 'claim', 'release']],
  ['parked', false, ['recover', 'child', 'release']],
] as const)('computes %s lead routes with stream live=%s without MCP', (state, live, expected) => {
  const { db, dir, cleanup } = createTestDb();
  try {
    insertProject(db);
    insertItem(db, { id: 'RCP-1' });
    const now = '2026-11-14T12:00:00.000Z';
    const expires = '2026-11-14T12:05:00.000Z';
    db.sqlite
      .prepare(
        `INSERT INTO runs (id,item_id,client,is_lead,state,session_id,lease_expires_at,
        last_signal_at,last_signal_kind,created_at,updated_at)
       VALUES ('lead','RCP-1','codex',1,?,'bound',?,?,'session',?,?)`,
      )
      .run(state, expires, now, now, now);
    const config = loadConfig({}, { dataDir: dir });
    const routes = (at: string) =>
      runSessionRoutes(
        readContext(db, { kind: 'agent', client: 'codex', label: null }, at),
        'lead',
        config,
        (id) => live && id === 'bound',
      ).map((route) => route.kind);
    expect(routes(now)).toEqual(expected);
    expect(routes(expires)).toEqual(state === 'parked' ? expected : ['ended']);
  } finally {
    cleanup();
  }
});
