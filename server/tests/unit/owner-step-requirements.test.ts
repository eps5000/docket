import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { askForm } from '../helpers.js';
import {
  hostInstallTargets,
  missingHostInstallSteps,
  ownerStepsOf,
} from '../../src/domain/owner-step-requirements.js';
import { requireItem } from '../../src/domain/model.js';
import { assertKnockOnsReady } from '../../src/domain/readiness.js';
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
          { part: 'file:chats-host', change: 'change' },
          { part: 'file:unrelated-doc', change: 'change' },
        ],
        new_parts: [
          { key: 'file:sync-host', paths: ['Tools/Docket-Sync/lib/runner.mjs'] },
          { key: 'file:relay-host', paths: ['tools/docket-relay/lib/relay.mjs'] },
          { key: 'file:promote-host', paths: ['tools/docket-promote/docket-promote.mjs'] },
          { key: 'file:chats-host', paths: ['tools/docket-chats/lib/runner.mjs'] },
          { key: 'file:unrelated-doc', paths: ['docs/docket-sync.md'] },
        ],
      }),
    );
    const item = requireItem(h.server.runtime.db, id);
    expect(hostInstallTargets(h.server.runtime.db, item)).toEqual([
      'tools/docket-sync',
      'tools/docket-relay',
      'tools/docket-promote',
      'tools/docket-chats',
    ]);
    expect(missingHostInstallSteps(h.server.runtime.db, item)).toEqual([
      'tools/docket-sync',
      'tools/docket-relay',
      'tools/docket-promote',
      'tools/docket-chats',
    ]);
    expect(() => assertKnockOnsReady(h.server.runtime.db, [item])).toThrowError(
      'Declare the owner steps on each ticket first.',
    );
    expect(() =>
      assertKnockOnsReady(h.server.runtime.db, [item], 'ready', undefined, true),
    ).toThrowError(
      'Declare the owner steps on each ticket first, or give a reason to override Ready.',
    );
  });

  it('derives current release review, owner decision, and Epic Ready from their records', async () => {
    const epic = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'Owner-reviewed release',
          status: 'planning',
        }),
      ).structured.item as { id: string }
    ).id;
    const review = expectOk(
      await h.call('declare_human_review', { id: epic, items: ['Accept or defer release.'] }),
    ).structured.human_review as { id: string }[];
    const ticket = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Implementation',
          title: 'Owner decision',
          status: 'planning',
        }),
      ).structured.item as { id: string }
    ).id;
    const question = expectOk(
      await h.call('ask_owner', { id: ticket, ...askForm('Which host is approved?') }),
    ).structured.question_id as string;
    const unrelated = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Implementation',
          title: 'Unrelated',
          status: 'planning',
        }),
      ).structured.item as { id: string }
    ).id;
    const db = h.server.runtime.db;
    expect(ownerStepsOf(db, requireItem(db, epic))).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'release_review', target: review[0]!.id }),
        expect.objectContaining({ kind: 'epic_ready', target: epic }),
      ]),
    );
    expect(ownerStepsOf(db, requireItem(db, ticket))).toEqual([
      expect.objectContaining({ kind: 'owner_decision', target: question }),
    ]);
    expect(ownerStepsOf(db, requireItem(db, unrelated))).toEqual([]);
  });
});
