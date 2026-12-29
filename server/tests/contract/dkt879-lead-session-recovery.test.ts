import type { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { expect, it } from 'vitest';
import { newRunResumeToken, runResumeDigest } from '../../src/run-resume.js';
import { CLIENT_A, expectForbidden, expectOk, startHarness } from './harness.js';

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
