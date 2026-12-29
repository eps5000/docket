import { afterEach, beforeEach, expect, it } from 'vitest';
import { reconcileWorkflowBatch } from '../../src/jobs/workflow-reconcile.js';
import { ORIGIN } from '../integration/harness.js';
import { startHarness, expectOk, type ContractHarness } from './harness.js';

let h: ContractHarness;
let epic: string;
async function create(title: string, parent?: string) {
  return expectOk(
    await h.call('create_item', {
      project: 'RCP',
      type: parent ? 'Implementation' : 'Epic',
      title,
      status: 'planning',
      outcome_md: 'A bounded outcome.',
      acceptance: ['A ticket is built.'],
      ...(parent ? { epic: parent, shared: 'none' } : {}),
    }),
  ).structured.item as { id: string; version: number };
}
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_PROTECTED_MODE: 'off' } });
  epic = (await create('Pin attribution')).id;
});
afterEach(() => h.close());
const by = 'a script (self-reported User-Agent: fixture/1)';
async function patch({ id, version }: { id: string; version: number }, status = 'ready') {
  const response = await h.server.app.request(ORIGIN + '/api/items/' + id, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', 'user-agent': 'fixture/1 extra' },
    body: JSON.stringify({ status, expected_version: version }),
  });
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  return body;
}
it('identifies the script holding eight Ready tickets absent from startable work', async () => {
  const ids: string[] = [];
  for (let i = 0; i < 8; i++) {
    const ticket = await create('Pin fixture ' + i, epic);
    await patch(ticket);
    ids.push(ticket.id);
  }
  const ready = expectOk(
    await h.call('search_items', { project: 'RCP', epic, filter: 'ready_to_start' }),
  ).structured.items as { id: string }[];
  expect(ready).toEqual([]);
  const summaries = expectOk(
    await h.call('search_items', {
      project: 'RCP',
      epic,
      status: ['ready'],
      fields: ['status', 'status_pin', 'status_pin_by'],
    }),
  ).structured.items;
  expect(summaries).toHaveLength(8);
  expect(summaries).toEqual(
    expect.arrayContaining(
      ids.map((id) =>
        expect.objectContaining({
          id,
          status: 'ready',
          status_pin: 'ready',
          status_pin_by: by,
        }),
      ),
    ),
  );
  for (const id of ids) {
    const result = expectOk(await h.call('get_item', { id }));
    expect(result.text).toContain('held at ready by ' + by + '.');
    expect(result.structured.item).toMatchObject({
      status: 'ready',
      status_pin: 'ready',
      status_pin_by: by,
    });
  }
});
it('reports the hold in owner detail as well as MCP workflow text and PATCH', async () => {
  const ticket = await create('Route agreement', epic);
  const patched = await patch(ticket);
  const result = expectOk(await h.call('get_item', { id: ticket.id }));
  expect(result.text).toContain('held at ready');
  const detail = await (await h.server.app.request(ORIGIN + '/api/items/' + ticket.id)).json();
  const pin = { status_pin: 'ready', status_pin_by: by };
  expect(detail).toMatchObject({ item: pin });
  expect(result.structured.item).toMatchObject(pin);
  expect(patched).toMatchObject({ item: pin });
});
it('excludes a new script Planning pin from the owner repair scan and preserves old owner attribution', async () => {
  const old = await create('Old owner pin', epic);
  const ticket = await create('New script pin', epic);
  const db = h.server.runtime.db.sqlite;
  db.prepare("UPDATE items SET status='ready' WHERE id IN (?,?)").run(epic, ticket.id);
  db.prepare(
    "UPDATE items SET status_pin='planning',status_pin_by='owner',status_pin_at=? WHERE id=?",
  ).run(h.server.clock.now().toISOString(), old.id);
  const scan = () => reconcileWorkflowBatch(h.server.runtime, { after: epic, limit: 25 });
  await patch(ticket, 'planning');
  const first = scan();
  expect(first.complete).toBe(true);
  expect(first.moved.map((m) => m.id)).not.toContain(ticket.id);
  const read = db.prepare('SELECT status_pin,status_pin_by FROM items WHERE id=?');
  expect(read.get(old.id)).toEqual({ status_pin: 'planning', status_pin_by: 'owner' });
  expect(read.get(ticket.id)).toEqual({ status_pin: 'planning', status_pin_by: by });
  db.prepare("UPDATE items SET status_pin_by='owner' WHERE id=?").run(ticket.id);
  expect(scan().scanned).toBe(first.scanned + 1);
});
