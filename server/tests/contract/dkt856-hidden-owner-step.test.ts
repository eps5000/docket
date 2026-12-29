import { expect, it } from 'vitest';
import { ownerReady } from '../integration/harness.js';
import { expectOk, expectToolError, startHarness } from './harness.js';

it.each([
  { kind: 'release_review', text: 'Update production and verify there.', first: true },
  { kind: 'owner_decision', text: 'Accept the production release.', first: false },
])(
  'keeps live instructions visible and accepts an append alongside a hidden $kind',
  async ({ kind, text, first }) => {
    const h = await startHarness();
    try {
      const { id, version } = expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Implementation',
          title: 'Worker settings',
          status: 'planning',
          outcome_md: 'Workers use the reviewed settings.',
          acceptance: ['Settings are visible.'],
        }),
      ).structured.item as { id: string; version: number };
      const obsolete = {
        kind,
        target: 'production_smoke',
        text,
      };
      const live = {
        kind: kind === 'release_review' ? 'owner_decision' : 'release_review',
        target: 'production_smoke',
        text: 'Choose the worker settings.',
      };
      const mixed = {
        ...live,
        text: first ? obsolete.text + ' ' + live.text : live.text + ' ' + obsolete.text,
      };
      expectOk(
        await h.call('update_item', {
          id,
          expected_version: version,
          owner_steps: [obsolete, mixed],
        }),
      );
      expectOk(await h.call('declare_shared_changes', { id, none: true }));
      ownerReady(h.server.runtime, id);
      const overview = await h.server.request('/api/overview?scope=RCP');
      const { owner_steps_ahead } = (await overview.json()) as {
        owner_steps_ahead: { rows: { item_id: string }[] };
      };
      expect.soft(owner_steps_ahead.rows.filter((row) => row.item_id === id)).toMatchObject([live]);
      const read = async () =>
        expectOk(await h.call('get_item', { id })).structured.item as {
          version: number;
          owner_steps: (typeof live)[];
        };
      const ready = await read();
      expect.soft(ready.owner_steps).toMatchObject([live]);
      const context = expectOk(await h.call('get_context', { id, budget: 'large' }));
      expect
        .soft(context.structured.context)
        .toMatchObject({ owner_steps: [live], owner_steps_total: 1 });
      const append = {
        kind: 'host_install',
        target: 'tools/docket-sync',
        text: 'Install the reviewed helper.',
      };
      const args = {
        id,
        expected_version: ready.version,
        owner_steps_reason: 'The helper now needs installation.',
      };
      expectToolError(
        await h.call('update_item', { ...args, owner_steps: [append] }),
        'validation',
      );
      const visible = ready.owner_steps.map(({ kind, target, text }) => ({ kind, target, text }));
      expectOk(await h.call('update_item', { ...args, owner_steps: [...visible, append] }));
      expect((await read()).owner_steps).toEqual([
        ...ready.owner_steps,
        expect.objectContaining(append),
      ]);
      const stored = h.server.runtime.db.sqlite
        .prepare('SELECT owner_steps FROM items WHERE id = ?')
        .get(id) as { owner_steps: string };
      expect(JSON.parse(stored.owner_steps)).toMatchObject([obsolete, mixed, append]);
    } finally {
      await h.close();
    }
  },
);
