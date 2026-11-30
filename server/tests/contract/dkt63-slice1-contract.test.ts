/**
 * DKT-60 slice 1 contract (DKT-63; MCP_SPEC §5.17, §6): the four new fields
 * are accepted by their tools' schemas and answer `unavailable` "<field> is not
 * available yet" without changing anything, until the ticket that owns each
 * rule lands (DKT-66, DKT-67, DKT-68). The three error codes, the Problem kinds
 * and the review-move routes are in the shared contract.
 */
import {
  ERROR_CODES,
  HTTP_STATUS,
  PROBLEM_KINDS,
  SERVER_INSTRUCTIONS,
  ToolError,
  type ToolErrorShape,
} from '@docket/shared';
import { afterEach, describe, expect, it } from 'vitest';
import {
  expectOk,
  expectToolError,
  expectValidation,
  startHarness,
  type ContractHarness,
} from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const version = (id: string) =>
  (
    h!.server.runtime.db.sqlite.prepare('SELECT version FROM items WHERE id = ?').get(id) as {
      version: number;
    }
  ).version;

function notAvailable(err: ToolErrorShape, field: string) {
  expect(err.message).toBe(
    `${field} is not available yet. Leave it out for now; nothing was changed.`,
  );
  expect(err.details).toEqual({ field });
}

describe('slice 1 error codes (MCP_SPEC §6)', () => {
  it('exist with their HTTP statuses and are listed in the server instructions', () => {
    expect(ERROR_CODES).toEqual(
      expect.arrayContaining([
        'producer_cannot_lead',
        'review_item_protected',
        'acceptance_protected',
      ]),
    );
    expect(HTTP_STATUS.producer_cannot_lead).toBe(403);
    expect(HTTP_STATUS.review_item_protected).toBe(403);
    expect(HTTP_STATUS.acceptance_protected).toBe(400);
    expect(SERVER_INSTRUCTIONS).toContain(
      '| release_gates | producer_cannot_lead | review_item_protected | acceptance_protected |',
    );
    expect(new ToolError('acceptance_protected', 'x.').toJSON().code).toBe('acceptance_protected');
  });

  it('the Problem kinds workflow_missing and workflow_switch_unreadable exist', () => {
    expect(PROBLEM_KINDS).toEqual(
      expect.arrayContaining(['workflow_missing', 'workflow_switch_unreadable']),
    );
  });
});

describe('slice 1 fields answer "not available yet" until their tickets land', () => {
  it('update_item producer (DKT-68) and move_acceptance (DKT-67)', async () => {
    h = await startHarness();
    const epic = version('RCP-1');
    notAvailable(
      expectToolError(
        await h.call('update_item', {
          id: 'RCP-1',
          expected_version: epic,
          producer: 'rcp-1-producer',
        }),
        'unavailable',
      ),
      'update_item producer',
    );
    const v = version('RCP-17');
    notAvailable(
      expectToolError(
        await h.call('update_item', {
          id: 'RCP-17',
          expected_version: v,
          move_acceptance: { lines: [1], to: 'RCP-16' },
        }),
        'unavailable',
      ),
      'update_item move_acceptance',
    );
    // Nothing was written.
    expect(version('RCP-1')).toBe(epic);
    expect(version('RCP-17')).toBe(v);
    // Their shapes are checked first.
    expectValidation(
      await h.call('update_item', {
        id: 'RCP-1',
        expected_version: epic,
        producer: 'x'.repeat(41),
      }),
    );
    expectValidation(
      await h.call('update_item', {
        id: 'RCP-17',
        expected_version: v,
        move_acceptance: { lines: ['1'], to: 'RCP-16' },
      }),
    );
  });

  it('update_human_review move_to_check (DKT-66), one of text, remove or move_to_check', async () => {
    h = await startHarness();
    const run_id = expectOk(await h.call('claim_lead', { id: 'RCP-17', agent_label: 'w1' }))
      .structured.run_id as string;
    const declared = expectOk(
      await h.call('declare_human_review', { id: 'RCP-17', items: ['Try it on a phone.'], run_id }),
    ).structured as { human_review: { id: string; version: number }[] };
    const hr = declared.human_review[0]!;
    const base = { id: 'RCP-17', hr_item_id: hr.id, expected_version: hr.version, run_id };
    notAvailable(
      expectToolError(
        await h.call('update_human_review', {
          ...base,
          move_to_check: {
            check: 'Phone layout e2e passes at 390px',
            reason: 'An agent can run it.',
          },
        }),
        'unavailable',
      ),
      'update_human_review move_to_check',
    );
    expectValidation(
      await h.call('update_human_review', {
        ...base,
        text: 'Edited.',
        move_to_check: { check: 'c', reason: 'r' },
      }),
    );
    expectValidation(await h.call('update_human_review', base));
  });

  it('submit_packet built_from_documents (DKT-66), else built_from_commit', async () => {
    h = await startHarness();
    const run_id = expectOk(await h.call('claim_lead', { id: 'RCP-17', agent_label: 'w1' }))
      .structured.run_id as string;
    expectOk(
      await h.call('declare_human_review', { id: 'RCP-17', items: ['Read the design.'], run_id }),
    );
    const packet = {
      id: 'RCP-17',
      run_id,
      estimate: '5 min',
      how: ['Read design.md v2.'],
      checked: [],
    };
    notAvailable(
      expectToolError(
        await h.call('submit_packet', {
          ...packet,
          built_from_documents: [{ name: 'design.md', version: 2 }],
        }),
        'unavailable',
      ),
      'submit_packet built_from_documents',
    );
    expectValidation(await h.call('submit_packet', packet));
    expectValidation(
      await h.call('submit_packet', {
        ...packet,
        built_from_commit: 'abc1234',
        built_from_documents: [{ name: 'design.md', version: 2 }],
      }),
    );
  });
});

describe('the review-move routes (UI_SPEC §6.1) answer 501 until DKT-66', () => {
  it('Approve or Keep, and Approve all', async () => {
    h = await startHarness();
    const owner = (path: string, body: unknown) =>
      h!.server.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const one = await owner('/api/review-moves/rvm_1/decision', { decision: 'approve' });
    expect(one.status).toBe(501);
    const all = await owner('/api/projects/RCP/review-moves/approve-all', { move_ids: ['rvm_1'] });
    expect(all.status).toBe(501);
    const bad = await owner('/api/review-moves/rvm_1/decision', { decision: 'remove' });
    expect(bad.status).toBe(400);
  });
});
