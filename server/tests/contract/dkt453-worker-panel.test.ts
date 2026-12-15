/**
 * DKT-453: what the ticket's Worker panel reads beyond DKT-452's Workers rows: who started a worker
 * and when, and which of the ticket's notes are messages between worker, producer and owner.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readWorkers, runDispatcherPass } from '../../src/domain/dispatcher.js';
import {
  OWNER_ACTOR,
  SYSTEM_ACTOR,
  type Actor,
  type WriteContext,
} from '../../src/domain/write.js';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer, ORIGIN, type TestServer } from '../integration/harness.js';

const KEY = 'host_test_capability_1234567890123456';
let s: TestServer;
let n = 0;
const sql = () => s.runtime.db.sqlite;
const now = () => s.clock.now().toISOString();
const as = <T>(actor: Actor, fn: (w: WriteContext) => T): T =>
  s.runtime.write.run({ actor, operation: `test.${++n}`, args: {} }, fn).result;
const rowsOf = (item: string) =>
  readWorkers(s.runtime.db, s.runtime.config, now(), 'RCP')
    .groups.flatMap((g) => g.rows)
    .filter((r) => r.item_id === item);
const created = (id: string) =>
  sql().prepare('SELECT created_at FROM dispatches WHERE id = ?').pluck().get(id) as string;

async function csrf() {
  const page = await s.request('/api/needs-you', { headers: { origin: ORIGIN } });
  const cookie = page.headers.get('set-cookie') ?? '';
  return { origin: ORIGIN, cookie, 'x-docket-csrf': /docket_csrf=([^;]+)/.exec(cookie)?.[1] ?? '' };
}
async function owner(path: string, body: object = {}) {
  const response = await s.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(await csrf()) },
    body: JSON.stringify({ idempotency_key: `owner-${++n}`, ...body }),
  });
  expect(response.status, await response.clone().text()).toBe(200);
  return (await response.json()) as { dispatch_id: string };
}

beforeEach(() => {
  s = createTestServer({ env: { DOCKET_HOST_RECEIPT_KEY: KEY }, dispatcher: false });
  insertProject(s.runtime.db, 'RCP');
  sql()
    .prepare(
      `UPDATE worker_settings SET started_by = 'docket', role_agents_json = '{"implementer":"codex"}' WHERE project_key = 'RCP'`,
    )
    .run();
  sql()
    .prepare(
      "INSERT INTO worker_machines (id,name,kind,state,slots,sort,config_json) VALUES ('wm_local','This PC','local','ready',4,0,'{}')",
    )
    .run();
  insertItem(s.runtime.db, { id: 'RCP-1', status: 'progress', title: 'Shopping' });
  for (const id of ['RCP-2', 'RCP-3', 'RCP-4'])
    insertItem(s.runtime.db, { id, status: 'ready', title: `Ticket ${id}` });
  sql()
    .prepare("UPDATE items SET type = 'Epic', producer = 'rcp-producer' WHERE id = 'RCP-1'")
    .run();
  sql()
    .prepare(
      `INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at)
       VALUES ('run_producer','RCP-1','codex','rcp-producer',1,'open',?,'report',?,?)`,
    )
    .run(now(), now(), now());
  sql().prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id <> 'RCP-1'").run();
  as(OWNER_ACTOR, (w) => {
    for (const id of ['RCP-2', 'RCP-3', 'RCP-4']) {
      s.runtime.services.items.update(w, {
        id,
        outcome_md: 'It works.',
        acceptance: ['One line'],
      } as never);
      s.runtime.services.sharedChanges.declare(w, { id, none: true } as never);
    }
  });
});
afterEach(async () => s.cleanup());

describe('DKT-453 who started a worker', () => {
  it("Docket's pass: started_by docket, started_at its queue time", () => {
    runDispatcherPass(s.runtime.write, s.runtime.config);
    const [row] = rowsOf('RCP-3');
    expect(row).toMatchObject({ started_by: 'docket', started_at: created(row!.dispatch_id!) });
  });

  it("an owner's later write about a Docket worker doesn't make it the owner's", () => {
    runDispatcherPass(s.runtime.write, s.runtime.config);
    const [row] = rowsOf('RCP-3');
    s.clock.advance(60_000);
    as(OWNER_ACTOR, (w) =>
      w.event({
        type: 'worker.updated',
        summary: 'Owner queued a worker message',
        item_id: 'RCP-3',
        project_key: 'RCP',
        data: { dispatch: { id: row!.dispatch_id, message_id: 'msg_1', message_state: 'queued' } },
      }),
    );
    expect(rowsOf('RCP-3')).toMatchObject([{ started_by: 'docket' }]);
  });

  it("the owner's Start: started_by owner", async () => {
    s.clock.advance(60_000);
    const { dispatch_id } = await owner('/api/items/RCP-2/workers');
    expect(rowsOf('RCP-2')).toMatchObject([
      { dispatch_id, started_by: 'owner', started_at: created(dispatch_id) },
    ]);
    // A later pass's worker on another ticket is still Docket's.
    runDispatcherPass(s.runtime.write, s.runtime.config);
    expect(rowsOf('RCP-3')).toMatchObject([{ started_by: 'docket' }]);
  });

  it("a producer's request: started_by producer", () => {
    sql()
      .prepare(
        `INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,created_at)
         VALUES ('dp_asked','RCP','RCP-4','verifier','wm_local','codex','working','Agent started','producer',?)`,
      )
      .run(now());
    expect(rowsOf('RCP-4')).toMatchObject([
      { dispatch_id: 'dp_asked', started_by: 'producer', started_at: now() },
    ]);
  });

  it("Docket's restart of a producer's worker: started_by docket", () => {
    sql()
      .prepare(
        `INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,restarts,created_at)
         VALUES ('dp_again','RCP','RCP-4','verifier','wm_local','codex','working','Agent started','producer',1,?)`,
      )
      .run(now());
    expect(rowsOf('RCP-4')).toMatchObject([{ dispatch_id: 'dp_again', started_by: 'docket' }]);
  });
});

describe('DKT-453 messages on the ticket', () => {
  const note = (type: string, text: string, to?: string) =>
    as(SYSTEM_ACTOR, (w) =>
      w.event({
        type: type as never,
        summary: text,
        item_id: 'RCP-2',
        project_key: 'RCP',
        data: { text, ...(to ? { to } : {}) },
      }),
    );
  it('a note to the worker or to the producer says so on its Activity row; other notes do not', async () => {
    note('note.added', 'Cover the paused project', 'worker');
    note('producer_note.added', 'Which file?', 'producer');
    note('note.added', 'Plain note');
    // Only the two note types carry it.
    note('owner_note.added', 'Owner note', 'worker');
    const detail = (await (await s.request('/api/items/RCP-2')).json()) as {
      activity: { summary: string; to?: string }[];
    };
    const by = (summary: string) => detail.activity.find((a) => a.summary === summary)!;
    expect(by('Cover the paused project').to).toBe('worker');
    expect(by('Which file?').to).toBe('producer');
    expect(by('Plain note')).not.toHaveProperty('to');
    expect(by('Owner note')).not.toHaveProperty('to');
  });
});
