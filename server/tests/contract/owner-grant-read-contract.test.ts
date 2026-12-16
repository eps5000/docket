import { afterEach, describe, expect, it } from 'vitest';
import { itemDetailResponse } from '@docket/shared';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { askForm } from '../helpers.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';
import { asRead } from '../integration/harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('MCP decision source read contract', () => {
  it('returns the same exact owner source in list and context text and structured output', async () => {
    h = await startHarness();
    const decision = h.server.runtime.write.run(
      { actor: OWNER_ACTOR, operation: 'test', args: {} },
      (w) =>
        h!.server.runtime.services.decisions.publish(w, {
          project: 'RCP',
          scope: { kind: 'item', id: 'RCP-17' },
          title: 'Synthetic owner choice',
          decision: 'Proceed only in the test.',
        }),
    ).result;
    const seq = (
      h.server.runtime.db.sqlite
        .prepare(
          "SELECT seq FROM events WHERE type='decision.published' AND json_extract(data,'$.decision_id')=?",
        )
        .get(decision.id) as { seq: number }
    ).seq;
    const listed = expectOk(
      await h.call('list_decisions', { project: 'RCP', in_scope_of: 'RCP-17' }),
    );
    const record = (
      listed.structured.items as { id: string; source_event_seq: number | null; version: number }[]
    ).find((x) => x.id === decision.id);
    expect(record).toMatchObject({ source_event_seq: seq, version: 1 });
    expect(listed.text).toContain(
      `${decision.id} Synthetic owner choice (owner) · v1 · owner source ${seq}`,
    );
    const context = expectOk(await h.call('get_context', { id: 'RCP-17', budget: 'large' }));
    const contextual = (
      context.structured.context as { decisions: { id: string; source_event_seq: number | null }[] }
    ).decisions.find((x) => x.id === decision.id);
    expect(contextual?.source_event_seq).toBe(seq);
    expect(context.text).toContain(
      `${decision.id} Synthetic owner choice (owner) · v1 · owner source ${seq}`,
    );
  });
});

describe('answer delivery read contract', () => {
  it('separates an ended asking run, relay acknowledgment, and unrelated reads from bound delivery', async () => {
    h = await startHarness();
    const coordinator = 'read-contract-coordinator';
    const dispatch = 'ctx_read_contract';
    const coordinatorSession = (
      expectOk(await h.call('whoami', {}, h.b)).structured as {
        session_id: string;
      }
    ).session_id;
    const claimed = expectOk(
      await h.call('claim_lead', {
        id: 'RCP-17',
        agent_label: 'asking-agent',
        orchestrator: {
          name: coordinator,
          dispatch_id: dispatch,
          run_id: 'run_coordinator_home',
          session_id: coordinatorSession,
        },
      }),
    );
    const runId = claimed.structured.run_id as string;
    const asked = expectOk(
      await h.call('ask_owner', { id: 'RCP-17', run_id: runId, ...askForm('Which unit?') }),
    );
    const questionId = asked.structured.question_id as string;
    const answer = 'Private owner answer for one delivery';
    const response = await h.server.request('/api/items/RCP-17/answer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(
        asRead(h.server.runtime.db.sqlite, { question_id: questionId, text: answer }),
      ),
    });
    expect(response.status, await response.text()).toBe(200);
    expectOk(
      await h.call('finish_run', { run_id: runId, result: 'finished', summary: 'Asked owner.' }),
    );
    const relayId = (
      h.server.runtime.db.sqlite
        .prepare('SELECT id FROM question_relays WHERE question_id = ?')
        .get(questionId) as { id: string }
    ).id;
    const relayClient = await h.connect({ name: 'docket-relay', version: '1.0' });
    expectOk(
      await h.call(
        'record_question_relay_attempt',
        { relay_id: relayId, attempt_key: 'ended-run-attempt', dispatch_id: dispatch },
        relayClient,
      ),
    );
    expectOk(
      await h.call(
        'ack_question_relay',
        { question_id: questionId, coordinator, agent_label: coordinator, dispatch_id: dispatch },
        h.b,
      ),
    );
    const status = async () => {
      const res = await h!.server.request('/api/items/RCP-17');
      expect(res.status).toBe(200);
      return itemDetailResponse.parse(await res.json()).latest_question_status;
    };
    const otherSession = await h.connect({ name: 'codex-mcp-client', version: '1.0.0' });
    const unrelated = expectOk(await h.call('get_item', { id: 'RCP-17' }, otherSession));
    expect(JSON.stringify(unrelated.structured)).not.toContain(answer);
    expect(unrelated.text).not.toContain(answer);
    const apiRead = await h.server.request('/api/items/RCP-17');
    expect(apiRead.status).toBe(200);
    expect(
      itemDetailResponse.parse(await apiRead.json()).latest_question_status?.delivered_at,
    ).toBeNull();
    expect(await status()).toMatchObject({
      question_id: questionId,
      relay_state: 'acknowledged',
      relay_attempt_count: 1,
      delivered_at: null,
      read_by_agent_at: null,
    });
    const bound = {
      id: 'RCP-17',
      run_id: runId,
      agent_label: coordinator,
      coordinator_dispatch_id: dispatch,
    };
    const delivered = expectOk(await h.call('get_item', bound, h.b));
    expect(delivered.text).toContain(answer);
    const deliveredAt = (await status())?.delivered_at;
    expect(deliveredAt).toBeTruthy();
    expect(await status()).toMatchObject({
      relay_state: 'acknowledged',
      delivered_at: deliveredAt,
      read_by_agent_at: deliveredAt,
    });
    const replay = expectOk(await h.call('get_item', bound, h.b));
    expect(replay.text).not.toContain(answer);
    expect(await status()).toMatchObject({
      delivered_at: deliveredAt,
      read_by_agent_at: deliveredAt,
    });
  });
});
