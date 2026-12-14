/** DKT-545: compare the original all-in-one pass with the bounded item pass at 20/5k/100k. */
import { performance } from 'node:perf_hooks';
import { afterAll, describe, expect, it } from 'vitest';
import { sweepOnce } from '../../src/jobs/sweeper.js';
import { expirePartLeases } from '../../src/domain/shared-changes.js';
import { SYSTEM_ACTOR } from '../../src/domain/write.js';
import { createTestServer } from '../integration/harness.js';
import { insertProject } from '../helpers.js';

const server = createTestServer();
afterAll(() => server.cleanup());

function fixture() {
  const db = server.runtime.db.sqlite;
  const at = server.clock.now().toISOString();
  const item = db.prepare(
    `INSERT INTO items (id,project_key,type,title,description_md,outcome_md,status,priority,imported,version,created_at,updated_at)
     VALUES (?,?,'Implementation','Scale item','','','ready',2,0,1,?,?)`,
  );
  const event = db.prepare(
    `INSERT INTO events (at,actor_kind,project_key,item_id,type,summary,mutation_id)
     VALUES (?,'agent',?,?,'note.added','Scale event',?)`,
  );
  const ids: string[] = [];
  db.transaction(() => {
    for (let p = 0; p < 20; p++) {
      const key = `P${String.fromCharCode(65 + Math.floor(p / 26))}${String.fromCharCode(65 + (p % 26))}`;
      insertProject(server.runtime.db, key);
      for (let i = 1; i <= 250; i++) {
        const id = `${key}-${i}`;
        item.run(id, key, at, at);
        ids.push(id);
      }
    }
    for (let i = 0; i < 100_000; i++) {
      const id = ids[i % ids.length]!;
      event.run(at, id.split('-')[0], id, `scale-${i}`);
    }
  })();
  return ids;
}

function addExpired(ids: string[], prefix: string) {
  const db = server.runtime.db.sqlite;
  const at = server.clock.now().toISOString();
  const expired = new Date(server.clock.now().getTime() - 1_000).toISOString();
  const run = db.prepare(
    `INSERT INTO runs (id,item_id,client,is_lead,state,last_signal_at,last_signal_kind,lease_expires_at,created_at,updated_at)
     VALUES (?,?,'codex',1,'open',?,'session',?,?,?)`,
  );
  for (let i = 0; i < 8; i++) {
    const id = ids[i]!;
    db.prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(id);
    run.run(`${prefix}_${i}`, id, at, expired, at, at);
  }
}

describe('DKT-545 scale pass', () => {
  it('measures the before and after pass with 20 projects, 5,000 items and 100,000 events', () => {
    const ids = fixture();
    const runtime = server.runtime;
    addExpired(ids.slice(0, 8), 'old');
    const beforeStart = performance.now();
    const before = runtime.write.run(
      { actor: SYSTEM_ACTOR, operation: 'perf.old-sweep', args: {} },
      (w) => {
        runtime.services.runs.expireCoordinatorParks(w);
        const { interrupted } = runtime.services.runs.expireLeases(w);
        runtime.services.runs.endSilentChildren(w);
        runtime.services.runs.expireProducerHolds(w);
        expirePartLeases(w);
        runtime.services.chatTurns.expire(w);
        return interrupted;
      },
    ).result;
    const beforeMs = performance.now() - beforeStart;
    addExpired(ids.slice(8, 16), 'new');
    const afterStart = performance.now();
    const after = sweepOnce(runtime).interrupted;
    const afterMs = performance.now() - afterStart;
    console.log(
      `DKT-545 scale pass: before=${beforeMs.toFixed(1)}ms after=${afterMs.toFixed(1)}ms; projects=20 items=5000 events=100000 due=8`,
    );
    expect(before).toHaveLength(8);
    expect(after).toHaveLength(8);
    expect(afterMs).toBeLessThan(250);
  });
});
