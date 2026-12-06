import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { readContext } from '../../src/domain/contracts.js';
import { SYSTEM_ACTOR } from '../../src/domain/write.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: '' } });
});
afterEach(() => h.close());

async function epic() {
  const id = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: 'After-review contract',
        status: 'planning',
        outcome_md: 'Release the documented result.',
        acceptance: ['Owner judges the staged result.'],
      }),
    ).structured.item as { id: string }
  ).id;
  const db = h.server.runtime.db.sqlite;
  const version = (
    db.prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }
  ).version;
  h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test.postmortem', args: {} }, (w) =>
    h.server.runtime.services.items.ownerPatch(w, {
      id,
      expected_version: version,
      postmortem: {},
    }),
  );
  db.prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(id);
  const run_id = expectOk(await h.call('claim_lead', { id, agent_label: 'producer' })).structured
    .run_id as string;
  db.prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(id);
  return { id, run_id };
}

describe('DKT-155 MCP and item read contract', () => {
  it('set_checks accepts after_review and exposes it with the staged packet target', async () => {
    const { id, run_id } = await epic();
    const checks = expectOk(
      await h.call('set_checks', {
        id,
        run_id,
        checks: [
          { text: 'Post-acceptance smoke', after_review: true },
          { text: 'CI passed', state: 'pass' },
        ],
      }),
    ).structured.checks as { id: string; after_review: boolean; state: string }[];
    expect(checks.map((c) => c.after_review)).toEqual([true, false]);
    const hr = expectOk(
      await h.call('declare_human_review', { id, run_id, items: ['Judge the staged result'] }),
    ).structured;
    expect((hr.human_review as unknown[]).length).toBe(1);
    const packet = expectOk(
      await h.call('submit_packet', {
        id,
        run_id,
        built_from_commit: 'abcdef1',
        estimate: '5 min',
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version abcdef1.'],
        checked: [],
      }),
    ).structured;
    expect((packet.item as { status: string }).status).toBe('review');
    const read = h.server.runtime.services.views.itemDetail(
      readContext(h.server.runtime.db, SYSTEM_ACTOR, new Date()),
      { id },
    ).item;
    const packetRead = h.server.runtime.services.views.itemDetail(
      readContext(h.server.runtime.db, SYSTEM_ACTOR, new Date()),
      { id },
    ).open_packet;
    expect(read.checklist.checks.map((c) => c.after_review)).toEqual([true, false]);
    expect(packetRead?.verify_target).toContain('docket-dev http://127.0.0.1:7421');
  });

  it('a code-free epic Release may build its packet from a document version', async () => {
    const { id, run_id } = await epic();
    expectOk(
      await h.call('declare_human_review', { id, run_id, items: ['Judge the staged document'] }),
    );
    const doc = expectOk(
      await h.call('put_document', {
        item_id: id,
        name: 'release-notes.md',
        kind: 'other',
        content_text: '# Release notes',
      }),
    ).structured;
    const packet = expectOk(
      await h.call('submit_packet', {
        id,
        run_id,
        built_from_documents: [{ name: 'release-notes.md', version: doc.version_no }],
        estimate: '5 min',
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version docs-v1.'],
        checked: [],
      }),
    ).structured;
    expect((packet.item as { status: string }).status).toBe('review');
    const row = h.server.runtime.db.sqlite
      .prepare('SELECT built_from_commit, built_from_documents FROM packets WHERE item_id = ?')
      .get(id) as { built_from_commit: string | null; built_from_documents: string };
    expect(row.built_from_commit).toBeNull();
    expect(JSON.parse(row.built_from_documents)).toMatchObject([
      { name: 'release-notes.md', version: 1 },
    ]);
  });
});
