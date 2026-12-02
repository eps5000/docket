import { afterEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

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
