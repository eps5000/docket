import { afterEach, describe, expect, it } from 'vitest';
import { composeWorkerBrief } from '../../src/domain/worker-briefs.js';
import { MCP_HEADERS, ORIGIN, PROTECTED_MODE, initializeBody } from '../integration/harness.js';
import { expectNotFound, expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('DKT-411 stored worker brief', () => {
  it('is the run brief version and reads back through get_item for another client', async () => {
    h = await startHarness({ env: PROTECTED_MODE });
    const brief = composeWorkerBrief({
      role: 'implementer',
      item: { id: 'RCP-17', title: 'Fix the reload jump', type: 'Bug' },
      workspace: { path: 'C:/work/rcp-17', branch: 'eps5000/rcp-17', base_ref: 'origin/main' },
      agent_label: 'rcp-17-implementer',
    });
    const run_id = expectOk(
      await h.call('claim_lead', {
        id: 'RCP-17',
        agent_label: 'rcp-17-implementer',
        workspace: { path: 'C:/work/rcp-17', branch: 'eps5000/rcp-17', base_ref: 'origin/main' },
        brief,
      }),
    ).structured.run_id as string;

    const item = expectOk(await h.call('get_item', { id: 'RCP-17', view: 'full' }, h.b)).structured
      .item as { runs: { run_id: string; brief_document_version_id: string | null }[] };
    expect(item.runs.find((run) => run.run_id === run_id)?.brief_document_version_id).toMatch(
      /^dv_/,
    );
    const read = expectOk(
      await h.call('get_item', { id: 'RCP-17', document_name: `brief-${run_id}.md` }, h.b),
    ).structured.document_text as { content: string };
    expect(read.content).toBe(brief);

    expectNotFound(
      await h.call('get_item', { id: 'DOC-10', document_name: `brief-${run_id}.md` }, h.b),
    );
    const withoutToken = await h.server.app.request(`${ORIGIN}/mcp`, {
      method: 'POST',
      headers: MCP_HEADERS,
      body: initializeBody(),
    });
    expect(withoutToken.status).toBe(401);
  });
});
