import { afterEach, describe, expect, it } from 'vitest';
import {
  expectNotFound,
  expectOk,
  expectValidation,
  PRODUCT_RESULT_MODES,
  startHarness,
  textOf,
  type ContractHarness,
} from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function epic(): Promise<string> {
  const created = expectOk(
    await h!.call('create_item', {
      project: 'RCP',
      type: 'Epic',
      title: 'Plan a garden',
      status: 'planning',
      outcome_md: 'The garden plan is ready.',
    }),
  );
  return (created.structured.item as { id: string }).id;
}

describe('DKT-189 planning frictions', () => {
  it('tells a planner to omit tickets from an ordinary handoff note', async () => {
    h = await startHarness();
    const id = await epic();
    const error = expectValidation(
      await h.call('add_note', { id, text: 'Ready for the producer.', tickets: ['RCP-17'] }),
    );
    expect(error.message).toContain('Omit tickets for a handoff note');
    expect(error.message).toContain('readiness: pass or gaps');
    expectOk(await h.call('add_note', { id, text: 'Ready for the producer.' }));
  });

  it('reads a planning document through get_item in bounded text chunks', async () => {
    h = await startHarness();
    const id = await epic();
    const content = '# Plan\n' + 'A'.repeat(8183) + '🌱' + 'B'.repeat(1000);
    expectOk(
      await h.call('put_document', {
        item_id: id,
        name: 'plan.md',
        kind: 'planning',
        content_text: content,
      }),
    );
    const first = expectOk(await h.call('get_item', { id, document_name: 'plan.md' }));
    const chunk = first.structured.document_text as {
      name: string;
      content: string;
      next_offset: number | null;
    };
    expect(chunk.name).toBe('plan.md');
    expect(chunk.content.length).toBeLessThan(content.length);
    expect(chunk.content).not.toContain('�');
    expect(first.text).toContain(chunk.content);
    expect(chunk.next_offset).toBeGreaterThan(0);
    const second = expectOk(
      await h.call('get_item', {
        id,
        document_name: 'plan.md',
        document_offset: chunk.next_offset,
      }),
    );
    expect(chunk.content + (second.structured.document_text as { content: string }).content).toBe(
      content,
    );
    expectOk(
      await h.call('put_document', {
        item_id: id,
        name: 'plan.md',
        kind: 'planning',
        content_text: '# Revised plan\n',
      }),
    );
    const latest = expectOk(await h.call('get_item', { id, document_name: 'plan.md' }));
    expect(latest.structured.document_text).toMatchObject({
      version_no: 2,
      content: '# Revised plan\n',
      next_offset: null,
    });
    const other = await epic();
    expectNotFound(await h.call('get_item', { id: other, document_name: 'plan.md' }));
  });

  it('includes planning text for text-only clients', async () => {
    h = await startHarness({ env: PRODUCT_RESULT_MODES });
    const structured = await h.connect({ name: 'structured-client', version: '1' });
    const created = expectOk(
      await h.call(
        'create_item',
        { project: 'RCP', type: 'Epic', title: 'Text plan', status: 'planning' },
        structured,
      ),
    );
    const id = (created.structured.item as { id: string }).id;
    expectOk(
      await h.call(
        'put_document',
        { item_id: id, name: 'spec.md', kind: 'planning', content_text: '# Text plan\n' },
        structured,
      ),
    );
    const read = await h.call('get_item', { id, view: 'summary', document_name: 'spec.md' });
    expect(read.structuredContent).toBeUndefined();
    expect(textOf(read)).toContain('# Text plan');
  });

  it('rejects non-text planning files and offsets beyond the file', async () => {
    h = await startHarness();
    const id = await epic();
    expectOk(
      await h.call('put_document', {
        item_id: id,
        name: 'plan.md',
        kind: 'planning',
        content_text: 'plan',
      }),
    );
    expectValidation(
      await h.call('get_item', { id, document_name: 'plan.md', document_offset: 5 }),
    );
    expectOk(
      await h.call('put_document', {
        item_id: id,
        name: 'diagram.png',
        kind: 'planning',
        content_base64: Buffer.from('image bytes').toString('base64'),
      }),
    );
    const nonText = expectValidation(
      await h.call('get_item', { id, document_name: 'diagram.png' }),
    );
    expect(nonText.message).toContain('not text');
  });

  it('tells a verifier to omit orchestrator and accepts the child run without it', async () => {
    h = await startHarness();
    const id = await epic();
    const lead = expectOk(await h.call('claim_lead', { id }));
    const parent_run_id = lead.structured.run_id as string;
    const refused = expectValidation(
      await h.call('start_run', {
        id,
        parent_run_id,
        agent_label: 'read-only-verifier',
        orchestrator: { name: 'orca' },
      }),
    );
    expect(refused.message).toContain('omit orchestrator');
    expect(refused.message).toContain('parent_run_id');
    const child = expectOk(
      await h.call('start_run', { id, parent_run_id, agent_label: 'read-only-verifier' }),
    );
    expect(child.structured.run_id).toBeTruthy();
    expect(textOf(await h.call('get_item', { id, view: 'full' }))).toContain('read-only-verifier');
  });
});
