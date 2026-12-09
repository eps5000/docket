import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  hostInstallTargets,
  missingHostInstallSteps,
} from '../../src/domain/owner-step-requirements.js';
import { requireItem } from '../../src/domain/model.js';
import { expectOk, startHarness, type ContractHarness } from '../contract/harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

describe('DKT-206 host-installed owner steps', () => {
  it('requires each installed helper root and ignores an unrelated file', async () => {
    const id = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Implementation',
          title: 'Install host helpers',
          status: 'planning',
        }),
      ).structured.item as { id: string }
    ).id;
    expectOk(
      await h.call('declare_shared_changes', {
        id,
        changes: [
          { part: 'file:sync-host', change: 'change' },
          { part: 'file:relay-host', change: 'change' },
          { part: 'file:promote-host', change: 'change' },
          { part: 'file:unrelated-doc', change: 'change' },
        ],
        new_parts: [
          { key: 'file:sync-host', paths: ['tools/docket-sync/lib/runner.mjs'] },
          { key: 'file:relay-host', paths: ['tools/docket-relay/lib/relay.mjs'] },
          { key: 'file:promote-host', paths: ['tools/docket-promote/docket-promote.mjs'] },
          { key: 'file:unrelated-doc', paths: ['docs/docket-sync.md'] },
        ],
      }),
    );
    const item = requireItem(h.server.runtime.db, id);
    expect(hostInstallTargets(h.server.runtime.db, item)).toEqual([
      'tools/docket-sync',
      'tools/docket-relay',
      'tools/docket-promote',
    ]);
    expect(missingHostInstallSteps(h.server.runtime.db, item)).toEqual([
      'tools/docket-sync',
      'tools/docket-relay',
      'tools/docket-promote',
    ]);
  });
});
