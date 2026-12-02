/**
 * DKT-66 (DKT-60 FR-106, FR-108; guardrails.md G2 test 2): the 11-27 replay.
 *
 * On 2026-11-27, between 05:54 and 05:57, one unlabelled `codex` session
 * removed 13 human review items from 8 DKT tickets (DKT-52's list: DKT-4 x2,
 * DKT-2, DKT-6, DKT-10 x2, DKT-11, DKT-12, DKT-13, DKT-14 x2, DKT-19 x2),
 * DKT-4's Release accept-or-defer item among them. The old author check was
 * the client alone, so any `codex` session counted as the author.
 *
 * Here the same shape is rebuilt with synthetic text: the items declared while
 * the tickets were shaped (some by that same unlabelled client, some by a
 * labelled producer), the tickets readied, the Release's item marked by the
 * upgrade backfill, then the same 13 removals replayed. Each is refused, item
 * by item: the Release's accept item with `release_accept`, the rest with
 * `set_at_ready`, and nothing is removed.
 */
import { legacyRelease } from '../release-helpers.js';
import { RELEASE_ACCEPT_TEXT } from '@docket/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { In } from '../../src/domain/contracts.js';
import { ensureReleaseAcceptItems } from '../../src/domain/release-migration.js';
import { OWNER_ACTOR, type Actor } from '../../src/domain/write.js';
import { addProject, declareNone, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
beforeEach(() => {
  d = startDomain({ seed: false, now: new Date('2026-11-26T09:00:00.000Z') });
  addProject(d, 'DKT');
});
afterEach(() => d.cleanup());

/** The 11-27 removals per ticket (DKT-52), by the tickets' keys then. */
const REMOVED: Record<string, number> = {
  'DKT-2': 1,
  'DKT-4': 2,
  'DKT-6': 1,
  'DKT-10': 2,
  'DKT-11': 1,
  'DKT-12': 1,
  'DKT-13': 1,
  'DKT-14': 2,
  'DKT-19': 2,
};

describe('the 11-27 replay (guardrails.md G2 test 2)', () => {
  it('13 removals by one unlabelled codex session are refused item by item, DKT-4’s with release_accept', () => {
    const producer = d.agent('codex', { label: 'dkt-1-producer' });
    const unlabelled = d.agent('codex');
    const create = (type: 'Epic' | 'Implementation', title: string, epic?: string) =>
      d.write(producer, (w, s) =>
        s.items.create(w, {
          project: 'DKT',
          type,
          title,
          status: 'planning',
          priority: 2,
          ...(epic ? { epic } : {}),
        } as In<'create_item'>),
      ).id;

    const epic = create('Epic', 'Make Orca work custody and cleanup reliable');
    // DKT-151: a legacy Release, as DKT-4 was.
    const release = legacyRelease(d.server.runtime.write, epic);
    // Before DKT-60 the Release had no accept item from Docket; its producer declared one.
    d.sql.prepare('DELETE FROM hr_items WHERE item_id = ?').run(release);
    d.write(producer, (w, s) =>
      s.items.setStatus(w, { id: release, status: 'planning' } as In<'set_status'>),
    );

    const tickets = new Map<string, string>([['DKT-4', release]]);
    for (const key of Object.keys(REMOVED)) {
      if (key !== 'DKT-4') tickets.set(key, create('Implementation', `Synthetic ${key}`, epic));
    }

    // Shaping: each ticket's items, alternately by the unlabelled session and the producer.
    let n = 0;
    for (const [key, id] of tickets) {
      const texts = Array.from({ length: REMOVED[key]! }, (_, i) =>
        key === 'DKT-4' && i === 0 ? RELEASE_ACCEPT_TEXT : `Owner check ${i + 1} on ${key}`,
      );
      const by = n++ % 2 === 0 ? unlabelled : producer;
      d.write(by, (w, s) => s.humanReview.declare(w, { id, items: texts }));
      declareNone(d, id);
      d.clock.advance(60_000);
      // DKT-60 FR-303: no notes, so the owner readies it.
      d.write(OWNER_ACTOR, (w, s) =>
        s.items.setStatus(w, { id, status: 'ready' } as In<'set_status'>),
      );
    }

    // The upgrade: the Release's existing item with the standard text is marked, not duplicated.
    const backfill = d.server.runtime.write.run(
      { actor: OWNER_ACTOR, operation: 'test', args: {} },
      (w) => ensureReleaseAcceptItems(w),
    ).result;
    expect(backfill).toEqual({ added: [], marked: [release] });

    // 11-27: the same session removes every one of them.
    d.clock.advance(24 * 3600_000);
    const outcomes: { ticket: string; why: unknown }[] = [];
    for (const [key, id] of tickets) {
      const items = d.rows<{ id: string; version: number }>(
        'SELECT id, version FROM hr_items WHERE item_id = ? ORDER BY position',
        id,
      );
      for (const hr of items) {
        const err = d.fails(
          unlabelled as Actor,
          (w, s) =>
            s.humanReview.update(w, {
              id,
              hr_item_id: hr.id,
              expected_version: hr.version,
              remove: true,
            } as In<'update_human_review'>),
          'review_item_protected',
        );
        expect(err.details).toMatchObject({ hr_item_id: hr.id });
        outcomes.push({ ticket: key, why: err.details!.why });
      }
    }
    expect(outcomes).toHaveLength(13);
    expect(outcomes.filter((o) => o.why === 'release_accept')).toEqual([
      { ticket: 'DKT-4', why: 'release_accept' },
    ]);
    expect(outcomes.filter((o) => o.why === 'set_at_ready')).toHaveLength(12);
    // Nothing was removed.
    expect(
      d.row<{ n: number }>("SELECT count(*) AS n FROM events WHERE type = 'human_review.removed'")
        .n,
    ).toBe(0);
    expect(d.row<{ n: number }>('SELECT count(*) AS n FROM hr_items').n).toBe(13);
  });
});
