import { describe, expect, it } from 'vitest';
import type { NeedsYouResponse } from '@docket/shared';
import { OWNER_ACTOR, SYSTEM_ACTOR } from '../../src/domain/write.js';
import { sessionFingerprint } from '../../src/domain/epic-producer.js';
import { routeNeedsYou } from '../../src/domain/needs-you-routing.js';
import { remainingTicketResources } from '../../src/domain/resource-cleanup.js';
import { startDomain } from '../us1-helpers.js';

const empty = (): NeedsYouResponse => ({
  for_you_now: [],
  problems: [],
  deferred: [],
  planning_queue: [],
  agent_counts: {},
});

function fixture() {
  const d = startDomain();
  const actor = d.agent('codex', { label: 'held-worker' });
  const run = d.write(actor, (w, s) =>
    s.runs.claim(w, { id: 'RCP-17', agent_label: 'held-worker' }),
  ).run_id;
  const { epic_id } = d.row<{ epic_id: string }>(
    'SELECT epic_id FROM items WHERE id = ?',
    'RCP-17',
  );
  const now = d.clock.now().toISOString();
  const holdAt = new Date(Date.parse(now) - 25 * 60 * 60_000).toISOString();
  d.sql
    .prepare('UPDATE items SET status = ?, producer = ?, producer_session = ? WHERE id = ?')
    .run('progress', 'held-producer', sessionFingerprint('sess-producer'), epic_id);
  d.sql.prepare('UPDATE items SET status = ? WHERE id = ?').run('done', 'RCP-17');
  d.sql.prepare('UPDATE runs SET state = ? WHERE id = ?').run('finished', run);
  const identity = {
    kind: 'container',
    host: 'local',
    engine: 'eng_test',
    container_id: 'a'.repeat(64),
    created_at: holdAt,
  };
  d.sql
    .prepare(
      `INSERT INTO resource_register
    (id, request_key, request_hash, kind, state, custody, item_id, run_id, host_id,
     identity_key, identity, receipt_boundary, lease_holder, lease_expires_at,
     hold_reason, created_at, updated_at)
    VALUES ('rrg_held_owner', 'request_owner', '', 'container', 'unknown', 'held', 'RCP-17', ?,
      'local', 'identity_owner', ?, 'before_use', ?, ?, 'host state unknown', ?, ?)`,
    )
    .run(run, JSON.stringify(identity), run, now, holdAt, holdAt);
  const holdSeq = d.write(SYSTEM_ACTOR, (w) =>
    w.event({
      type: 'resource.register_changed',
      item_id: 'RCP-17',
      project_key: 'RCP',
      summary: 'Resource rrg_held_owner: held',
      data: {
        resource_id: 'rrg_held_owner',
        action: 'host_unknown',
        state: 'unknown',
        custody: 'held',
      },
    }),
  );
  d.sql.prepare('UPDATE events SET at = ? WHERE seq = ?').run(holdAt, holdSeq);
  const record = {
    key: 'rrg_held_owner',
    item_id: 'RCP-17',
    run_id: run,
    kind: 'container',
    state: 'triage',
    reason: 'resource_still_present',
    observed_at: now,
  };
  const present = (observedAt = now) =>
    d.sql
      .prepare(
        "INSERT OR REPLACE INTO sync_sources (name, detail, created_at, updated_at) VALUES ('resource-cleanup', ?, ?, ?)",
      )
      .run(
        JSON.stringify({
          rows: {},
          register_rows: { rrg_held_owner: { ...record, observed_at: observedAt } },
        }),
        now,
        now,
      );
  const note = (label = 'held-producer', session = 'sess-producer') => {
    const text =
      'Held resource unresolved: rrg_held_owner - exact container remains after host recheck';
    d.write(d.agent('claude', { label, session_id: session }), (w) =>
      w.event({
        type: 'producer_note.added',
        item_id: 'RCP-17',
        project_key: 'RCP',
        summary: text,
        data: { text, to: 'producer', author_session: sessionFingerprint(session) },
      }),
    );
    return d.row<{ seq: number }>('SELECT max(seq) AS seq FROM events').seq;
  };
  const route = () => routeNeedsYou(empty(), d.server.runtime.db, 'all', now);
  return { d, run, epic_id, now, holdAt, holdSeq, identity, present, note, route };
}

describe('DKT-203 held resource owner routing', () => {
  it('routes an aged present hold to coordinator first, then one owner choice after producer triage', async () => {
    const f = fixture();
    try {
      expect(f.route().handled_by_others).toMatchObject([
        { id: 'resource:rrg_held_owner', resolver: 'coordinator' },
      ]);
      expect(f.route().owner_actions).toEqual([]);
      f.d.sql
        .prepare('UPDATE events SET at = ? WHERE seq = ?')
        .run(new Date(Date.parse(f.now) - 23 * 60 * 60_000).toISOString(), f.holdSeq);
      expect(f.route().handled_by_others).toEqual([]);
      f.d.sql.prepare('UPDATE events SET at = ? WHERE seq = ?').run(f.holdAt, f.holdSeq);
      f.present();
      f.note('other-agent');
      expect(f.route().owner_actions).toEqual([]);
      const seq = f.note();
      f.note();
      expect(f.route().owner_actions).toMatchObject([
        {
          id: 'resource:rrg_held_owner',
          kind: 'triage',
          resource_decision: { resource_id: 'rrg_held_owner' },
        },
      ]);
      expect(f.route().owner_actions).toHaveLength(1);
      expect(
        f.d.services.views
          .needsYou(f.d.read(OWNER_ACTOR), { scope: 'all' })
          .owner_actions?.filter((a) => a.id === 'resource:rrg_held_owner'),
      ).toHaveLength(1);
      expect(
        remainingTicketResources(f.d.server.runtime.db, f.d.server.runtime.config, f.epic_id).some(
          (r) => r.name === 'rrg_held_owner',
        ),
      ).toBe(true);
      f.present(new Date(Date.parse(f.now) - 6 * 60_000).toISOString());
      expect(f.route().owner_actions).toEqual([]);
      f.present();
      expect(() =>
        f.d.write(f.d.agent('claude'), (w, s) =>
          s.resourceRegister.ownerDisposition(w, 'rrg_held_owner', {
            action: 'keep',
            triage_seq: seq,
          }),
        ),
      ).toThrow(/Only the owner/);
      const currentSeq = f.route().owner_actions![0]!.resource_decision!.triage_seq;
      const kept = f.d.write(OWNER_ACTOR, (w, s) =>
        s.resourceRegister.ownerDisposition(w, 'rrg_held_owner', {
          action: 'keep',
          triage_seq: currentSeq,
        }),
      );
      expect(kept).toMatchObject({ state: 'released', observation_source: 'owner_kept' });
      expect(
        remainingTicketResources(f.d.server.runtime.db, f.d.server.runtime.config, f.epic_id).some(
          (r) => r.name === 'rrg_held_owner',
        ),
      ).toBe(false);
      expect(f.route().owner_actions).toEqual([]);
      expect(f.route().handled_by_others).toEqual([]);
    } finally {
      await f.d.cleanup();
    }
  });

  it('starts the 24-hour clock at the latest hold transition', async () => {
    const f = fixture();
    try {
      f.d.write(SYSTEM_ACTOR, (w) =>
        w.event({
          type: 'resource.register_changed',
          item_id: 'RCP-17',
          project_key: 'RCP',
          summary: 'Resource rrg_held_owner: host_unknown',
          data: {
            resource_id: 'rrg_held_owner',
            action: 'host_unknown',
            state: 'unknown',
            custody: 'held',
          },
        }),
      );
      f.present();
      f.note();
      expect(f.route().owner_actions).toEqual([]);
      expect(f.route().handled_by_others).toEqual([]);
      const oldEnough = new Date(Date.parse(f.now) - 24 * 60 * 60_000 - 60_000).toISOString();
      f.d.sql
        .prepare(
          "UPDATE events SET at = ? WHERE type = 'resource.register_changed' AND summary = ?",
        )
        .run(oldEnough, 'Resource rrg_held_owner: host_unknown');
      expect(f.route().owner_actions).toHaveLength(1);
    } finally {
      await f.d.cleanup();
    }
  });

  it('records stop authority without host action and refuses stale or untriaged choices', async () => {
    const f = fixture();
    try {
      f.present();
      const seq = f.note();
      expect(() =>
        f.d.write(OWNER_ACTOR, (w, s) =>
          s.resourceRegister.ownerDisposition(w, 'rrg_held_owner', {
            action: 'stop',
            triage_seq: seq - 1,
          }),
        ),
      ).toThrow(/fresh host presence and producer triage/);
      const stopped = f.d.write(OWNER_ACTOR, (w, s) =>
        s.resourceRegister.ownerDisposition(w, 'rrg_held_owner', {
          action: 'stop',
          triage_seq: seq,
        }),
      );
      expect(stopped).toMatchObject({
        state: 'unknown',
        custody: 'held',
        hold_reason: 'owner_stop_authorized',
      });
      expect(f.route().owner_actions).toEqual([]);
      expect(f.route().handled_by_others).toMatchObject([
        {
          id: 'resource:rrg_held_owner',
          resolver: 'coordinator',
          next_step: expect.stringContaining('recorded owner authorization'),
        },
      ]);
      expect(
        f.d.rows(
          "SELECT summary FROM events WHERE type = 'resource.register_changed' AND summary LIKE '%owner_stop_authorized%' ",
        ),
      ).toHaveLength(1);
    } finally {
      await f.d.cleanup();
    }
  });

  it('never promotes a legacy run_resources row into a managed owner action', async () => {
    const f = fixture();
    try {
      f.d.sql.prepare('DELETE FROM resource_register WHERE id = ?').run('rrg_held_owner');
      f.d.sql
        .prepare(
          `INSERT INTO run_resources
        (id, run_id, kind, label, locator, started_at, created_at, updated_at)
        VALUES ('rsc_legacy', ?, 'container', 'legacy container', '{}', ?, ?, ?)`,
        )
        .run(f.run, f.holdAt, f.holdAt, f.holdAt);
      f.present();
      f.note();
      expect(f.route().owner_actions).toEqual([]);
      expect(f.route().handled_by_others).toEqual([]);
    } finally {
      await f.d.cleanup();
    }
  });

  it('keeps an identity-less managed hold with the coordinator', async () => {
    const f = fixture();
    try {
      f.d.sql
        .prepare('UPDATE resource_register SET identity_key = NULL, identity = NULL WHERE id = ?')
        .run('rrg_held_owner');
      f.present();
      f.note();
      expect(f.route().owner_actions).toEqual([]);
      expect(f.route().handled_by_others).toMatchObject([
        { id: 'resource:rrg_held_owner', resolver: 'coordinator' },
      ]);
    } finally {
      await f.d.cleanup();
    }
  });
});
