import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { askForm } from '../helpers.js';
import { ownerReady } from '../integration/harness.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

async function ticket(title: string) {
  return expectOk(
    await h.call('create_item', {
      project: 'RCP',
      type: 'Implementation',
      title,
      status: 'planning',
      outcome_md: 'The host helper is installed after a reviewed merge.',
      acceptance: ['The installed helper is read back.'],
    }),
  ).structured.item as { id: string; version: number };
}

const hostStep = {
  kind: 'host_install',
  target: 'tools/docket-sync',
  text: 'Install the reviewed docket-sync helper from main.',
};

async function hostChange(id: string) {
  expectOk(
    await h.call('declare_shared_changes', {
      id,
      changes: [{ part: 'file:dkt206-sync', change: 'change' }],
      new_parts: [{ key: 'file:dkt206-sync', paths: ['tools/docket-sync/sources/github.mjs'] }],
    }),
  );
}

async function readiness(id: string) {
  const run_id = expectOk(
    await h.call('claim_lead', { id, agent_label: 'readiness-verifier' }, h.b),
  ).structured.run_id as string;
  return h.call(
    'add_note',
    { id, text: 'Checked declared owner steps.', readiness: 'pass', run_id },
    h.b,
  );
}

describe('DKT-206 upcoming owner-step declaration', () => {
  it('stores a typed host-install step with attributed provenance for item reads', async () => {
    const item = await ticket('Host sync');
    expectOk(
      await h.call('update_item', {
        id: item.id,
        expected_version: item.version,
        owner_steps: [hostStep],
      }),
    );
    const read = expectOk(await h.call('get_item', { id: item.id })).structured.item as {
      owner_steps: { kind: string; target: string; text: string; source: string }[];
    };
    expect(read.owner_steps).toMatchObject([{ ...hostStep, source: 'declared' }]);
    const context = expectOk(await h.call('get_context', { id: item.id, budget: 'large' }));
    expect(context.structured.context).toMatchObject({
      owner_steps: [{ ...hostStep, source: 'declared' }],
      owner_steps_total: 1,
    });
    expect(context.text).toContain('host_install: Install the reviewed docket-sync helper');
  });

  it('refuses readiness when a host-installed part has no matching owner step', async () => {
    const item = await ticket('Host sync without approval');
    await hostChange(item.id);
    const refusal = expectToolError(await readiness(item.id), 'validation');
    expect(refusal.message).toContain('tools/docket-sync');
    expect(refusal.message).toContain('owner step');
  });

  it('accepts readiness when the exact host-install step was declared', async () => {
    const item = await ticket('Host sync with approval');
    await hostChange(item.id);
    expectOk(
      await h.call('update_item', {
        id: item.id,
        expected_version: item.version,
        owner_steps: [hostStep],
      }),
    );
    expectOk(await readiness(item.id));
  });

  it('derives owner review, open owner decision and epic Ready from their source records', async () => {
    const epic = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'Reviewed release',
          status: 'planning',
          outcome_md: 'The owner accepts the reviewed release.',
          acceptance: ['The owner accepts or defers the reviewed release.'],
        }),
      ).structured.item as { id: string }
    ).id;
    const review = expectOk(
      await h.call('declare_human_review', {
        id: epic,
        items: ['Accept or defer the staged release.'],
      }),
    ).structured.human_review as { id: string }[];
    const pending = await ticket('Decision before build');
    const question = expectOk(
      await h.call('ask_owner', {
        id: pending.id,
        ...askForm('Which approved host may run this?'),
      }),
    ).structured.question_id as string;
    const epicSteps = (
      expectOk(await h.call('get_item', { id: epic })).structured.item as {
        owner_steps: { kind: string; target: string; source: string }[];
      }
    ).owner_steps;
    expect(epicSteps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'release_review',
          target: review[0]!.id,
          source: 'human_review',
        }),
        expect.objectContaining({ kind: 'epic_ready', target: epic, source: 'workflow' }),
      ]),
    );
    const ticketSteps = (
      expectOk(await h.call('get_item', { id: pending.id })).structured.item as {
        owner_steps: { kind: string; target: string; source: string }[];
      }
    ).owner_steps;
    expect(ticketSteps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'owner_decision', target: question, source: 'question' }),
      ]),
    );
  });

  it('requires a reason and append-only declaration after Ready', async () => {
    const item = await ticket('Ready host update');
    expectOk(
      await h.call('update_item', {
        id: item.id,
        expected_version: item.version,
        owner_steps: [hostStep],
      }),
    );
    expectOk(await h.call('declare_shared_changes', { id: item.id, none: true }));
    ownerReady(h.server.runtime, item.id);
    const ready = expectOk(await h.call('get_item', { id: item.id })).structured.item as {
      version: number;
    };
    const second = {
      kind: 'owner_decision',
      target: item.id,
      text: 'Choose the approved maintenance window.',
    };
    const noReason = expectToolError(
      await h.call('update_item', {
        id: item.id,
        expected_version: ready.version,
        owner_steps: [hostStep, second],
      }),
      'validation',
    );
    expect(noReason.message).toContain('reason');
    expectOk(
      await h.call('update_item', {
        id: item.id,
        expected_version: ready.version,
        owner_steps: [hostStep, second],
        owner_steps_reason: 'Maintenance timing became an owner choice during Build.',
      }),
    );
    const after = expectOk(await h.call('get_item', { id: item.id })).structured.item as {
      version: number;
    };
    expectToolError(
      await h.call('update_item', {
        id: item.id,
        expected_version: after.version,
        owner_steps: [second],
        owner_steps_reason: 'Remove the earlier install step.',
      }),
      'validation',
    );
  });
});
