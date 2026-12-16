/** DKT-310: the live MCP and owner routes on a disposable seeded instance. */
import { connectAgent, expect, test, useSeededContainer } from './fixtures/index';
import { ownerApprovePlanning, ownerClearStatusPin, ownerReady } from './fixtures/owner';
import type { McpAgent } from './fixtures/mcp';

useSeededContainer();

const AGENT_KEY = 'agent_file:global/skill:docket-worker--shared-parts';
const AGENT_PATH = 'skills/docket-worker/references/shared-parts.md';
const BUDGET = 'budget:skill:docket-worker--shared-parts';
// DKT-362: a changed budget declaration requires the decision-records part (K4).
const DECISION = 'doc:global/docs/decisions/README.md#decision-records';

async function ok(agent: McpAgent, tool: string, args: Record<string, unknown>) {
  const result = await agent.call(tool, args);
  expect(result.isError, `${tool}: ${result.text}`).toBe(false);
  return result.structured;
}

test('missing knock-on fails, correction passes, review flags a file, and cross-epic work sequences', async () => {
  const agent = await connectAgent('codex');
  const verifier = await connectAgent('claude');
  try {
    const planning = await ok(agent, 'create_item', {
      project: 'RCP',
      type: 'Epic',
      title: 'Synthetic knock-on epic',
      status: 'planning',
      outcome_md: 'The reference and budget agree.',
      acceptance: ['The child is verified.'],
    });
    const epic = (planning.item as { id: string }).id;
    const created = await ok(agent, 'create_item', {
      project: 'RCP',
      type: 'Task',
      title: 'Synthetic knock-on journey',
      epic,
      status: 'planning',
      outcome_md: 'The worker reference is updated.',
      acceptance: ['The updated reference is verified.'],
    });
    const id = (created.item as { id: string }).id;
    await ok(agent, 'declare_shared_changes', {
      id,
      changes: [{ part: AGENT_KEY, change: 'change' }],
      new_parts: [{ key: AGENT_KEY, paths: [AGENT_PATH] }],
    });
    const context = await ok(agent, 'get_context', { id, budget: 'large' });
    const knockOn = (
      context.context as { shared: { knock_on_check: { missing: { required: string }[] } } }
    ).shared.knock_on_check;
    expect(knockOn.missing.map((row) => row.required)).toContain(BUDGET);
    const lead = await ok(agent, 'claim_lead', { id: epic, agent_label: 'knock-on-producer' });
    const check = await ok(verifier, 'start_run', {
      id: epic,
      parent_run_id: lead.run_id,
      agent_label: 'knock-on-verifier',
    });
    const failed = await verifier.call('add_note', {
      id: epic,
      text: 'Premature pass.',
      readiness: 'pass',
      tickets: [id],
      run_id: check.run_id,
    });
    expect(failed.structured).toMatchObject({ code: 'validation' });
    expect(failed.text).toContain(BUDGET);
    await ok(agent, 'declare_shared_changes', {
      id,
      changes: [
        { part: AGENT_KEY, change: 'change' },
        { part: BUDGET, change: 'change' },
        { part: DECISION, change: 'change' },
      ],
      new_parts: [
        { key: BUDGET, paths: ['skills/docket-worker/SKILL.md'] },
        { key: DECISION, paths: ['docs/decisions/*.md'] },
      ],
    });
    await ok(verifier, 'add_note', {
      id: epic,
      text: `Corrected declarations checked.\nRule for ${id}: none needed, a synthetic reference edit`,
      readiness: 'pass',
      tickets: [id],
      run_id: check.run_id,
    });
    await ownerReady(id);
    expect((await ok(agent, 'get_item', { id })).item).toMatchObject({ status: 'ready' });

    const changed = await ok(agent, 'create_item', {
      project: 'RCP',
      type: 'Task',
      title: 'Synthetic changed-file review',
      status: 'planning',
      outcome_md: 'A file is reported.',
      acceptance: ['The file is reviewed.'],
    });
    const changedId = (changed.item as { id: string }).id;
    await ok(agent, 'declare_shared_changes', { id: changedId, none: true });
    await ownerReady(changedId);
    const changedLead = await ok(agent, 'claim_lead', { id: changedId });
    await ok(agent, 'set_status', {
      id: changedId,
      status: 'done',
      changed_files: [AGENT_PATH],
      run_id: changedLead.run_id,
    });
    const changedContext = await ok(agent, 'get_context', { id: changedId, budget: 'large' });
    expect(JSON.stringify((changedContext.context as { shared: unknown }).shared)).toContain(
      AGENT_KEY,
    );

    // Complete planning for the synthetic epic, then overlap its in-flight child
    // with a child of the seeded RCP epic.
    await ownerApprovePlanning(
      agent,
      epic,
      lead.run_id as string,
      { kind: 'confirm_outcomes', outcomes: 'The reference and budget agree.' },
      'Confirm outcomes',
    );
    const documents: { name: string; document_version_id: string }[] = [];
    for (const name of ['spec.md', 'plan.md']) {
      const document = await ok(agent, 'put_document', {
        item_id: epic,
        kind: 'planning',
        name,
        content_text: `# Synthetic ${name}`,
        run_id: lead.run_id,
      });
      documents.push({ name, document_version_id: document.document_version_id as string });
    }
    await ownerApprovePlanning(
      agent,
      epic,
      lead.run_id as string,
      { kind: 'approve_planning_set', documents },
      'Approve planning set',
    );
    await ok(verifier, 'add_note', {
      id: epic,
      text: `Current synthetic plan and ticket checked.\nRule for ${id}: none needed, a synthetic reference edit`,
      readiness: 'pass',
      tickets: [id],
      run_id: check.run_id,
    });
    await ok(verifier, 'finish_run', {
      run_id: check.run_id,
      result: 'finished',
      summary: 'Synthetic planning verification complete.',
    });
    await ok(agent, 'release_lead', {
      id: epic,
      run_id: lead.run_id,
      reason: 'Planning complete.',
    });
    await ownerReady(epic);
    await ownerClearStatusPin(epic);
    await ownerClearStatusPin(id);

    const global = 'budget:tool-list';
    await ok(agent, 'declare_shared_changes', {
      id,
      changes: [
        { part: AGENT_KEY, change: 'change' },
        { part: BUDGET, change: 'change' },
        { part: global, change: 'change' },
        { part: DECISION, change: 'change' },
      ],
      new_parts: [{ key: global, paths: ['server/tests/contract/token-budget.test.ts'] }],
    });
    const epicLead = await ok(agent, 'claim_lead', { id: epic, agent_label: 'knock-on-producer' });
    await ok(verifier, 'declare_shared_changes', {
      id: 'RCP-17',
      changes: [{ part: global, change: 'change' }],
    });
    const firstRun = await ok(agent, 'claim_lead', { id });
    expect((await ok(agent, 'get_item', { id })).item).toMatchObject({ status: 'progress' });
    const refused = await verifier.call('claim_lead', { id: 'RCP-17' });
    expect(refused.isError).toBe(true);
    expect(refused.structured).toMatchObject({ code: 'seam_conflict' });
    const second = await ok(verifier, 'get_context', { id: 'RCP-17', budget: 'large' });
    expect(second.context).toMatchObject({
      blockers: [expect.objectContaining({ id })],
      shared: { outcomes: [expect.objectContaining({ with: id, outcome: 'sequence' })] },
    });
    await ok(agent, 'release_lead', { id, run_id: firstRun.run_id, reason: 'E2E complete.' });
    await ok(agent, 'release_lead', { id: epic, run_id: epicLead.run_id, reason: 'E2E complete.' });
  } finally {
    await verifier.close();
    await agent.close();
  }
});
