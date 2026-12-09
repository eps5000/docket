import { workResponse } from '@docket/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadSampleSeed } from '../../src/db/seed/loader.js';
import { WaitReader } from '../../src/domain/wait.js';
import { createTestServer, type TestServer } from './harness.js';

let s: TestServer;

beforeEach(() => {
  s = createTestServer();
  loadSampleSeed(s.runtime.db, { now: s.clock.now(), docsDir: s.runtime.config.paths.docs });
});
afterEach(async () => s.cleanup());

describe('DKT-320 bounded Work reads', () => {
  it('uses the latest work event by time, ignores later bookkeeping, and falls back when no event exists', async () => {
    const sql = s.runtime.db.sqlite;
    const baseline = workResponse.parse(await (await s.request('/api/work?layout=list')).json());
    const [withWork, withoutWork] = baseline.items.slice(0, 2);
    expect(withWork).toBeDefined();
    expect(withoutWork).toBeDefined();
    sql.prepare('DELETE FROM events WHERE item_id IN (?, ?)').run(withWork!.id, withoutWork!.id);

    const insert = sql.prepare(
      `INSERT INTO events (at, actor_kind, project_key, item_id, type, summary, data, mutation_id)
       VALUES (?, 'agent', ?, ?, ?, ?, '{}', ?)`,
    );
    const project = withWork!.id.split('-')[0]!;
    insert.run(
      '2026-01-01T00:00:00.000Z',
      project,
      withWork!.id,
      'note.added',
      'earlier work',
      'dkt320-early',
    );
    insert.run(
      '2026-01-03T00:00:00.000Z',
      project,
      withWork!.id,
      'note.added',
      'latest work',
      'dkt320-latest',
    );
    // A later insertion has an older timestamp; seq must not decide last_activity_at.
    insert.run(
      '2026-01-02T00:00:00.000Z',
      project,
      withWork!.id,
      'note.added',
      'late insertion',
      'dkt320-late',
    );
    insert.run(
      '2026-01-04T00:00:00.000Z',
      project,
      withWork!.id,
      'run.activity',
      'bookkeeping',
      'dkt320-bookkeeping',
    );

    const response = await s.request('/api/work?layout=list');
    expect(response.status).toBe(200);
    const work = workResponse.parse(await response.json());
    expect(work.items.find((item) => item.id === withWork!.id)?.last_activity_at).toBe(
      '2026-01-03T00:00:00.000Z',
    );
    expect(work.items.find((item) => item.id === withoutWork!.id)?.last_activity_at).toBe(
      (
        sql.prepare('SELECT updated_at FROM items WHERE id = ?').get(withoutWork!.id) as {
          updated_at: string;
        }
      ).updated_at,
    );
  });

  it('prefetched leads match individual reads for expired leases and parked leads', () => {
    const sql = s.runtime.db.sqlite;
    const lead = sql
      .prepare("SELECT item_id FROM runs WHERE is_lead = 1 AND state = 'open' LIMIT 1")
      .get() as { item_id: string } | undefined;
    expect(lead).toBeDefined();
    const now = s.clock.now().toISOString();
    sql
      .prepare('UPDATE runs SET lease_expires_at = ? WHERE item_id = ? AND is_lead = 1')
      .run('2000-01-01T00:00:00.000Z', lead!.item_id);
    const expired = new WaitReader(s.runtime.db, now);
    expired.primeLeads([lead!.item_id]);
    expect(expired.lead(lead!.item_id)).toEqual(
      new WaitReader(s.runtime.db, now).lead(lead!.item_id),
    );
    expect(expired.lead(lead!.item_id)).toBeNull();

    sql
      .prepare("UPDATE runs SET state = 'parked' WHERE item_id = ? AND is_lead = 1")
      .run(lead!.item_id);
    const parked = new WaitReader(s.runtime.db, now);
    parked.primeLeads([lead!.item_id]);
    expect(parked.lead(lead!.item_id)).toEqual(
      new WaitReader(s.runtime.db, now).lead(lead!.item_id),
    );
    expect(parked.lead(lead!.item_id)?.state).toBe('parked');
  });
});
