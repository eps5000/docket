/** DKT-111: synced merge evidence and the set_status close warning. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectOk, startHarness, type ContractHarness } from '../contract/harness.js';
import { minutes } from '../us1-helpers.js';

let h: ContractHarness;

beforeEach(async () => {
  h = await startHarness({ log: () => {} });
});
afterEach(async () => h.close());

async function ticket(title: string): Promise<string> {
  const result = expectOk(
    await h.call('create_item', { project: 'RCP', type: 'Task', title, status: 'planning' }),
  );
  return (result.structured.item as { id: string }).id;
}

function status(id: string, state: 'ready' | 'progress') {
  h.server.runtime.db.sqlite.prepare('UPDATE items SET status = ? WHERE id = ?').run(state, id);
}

async function blocks(from: string, to: string, satisfied_when: 'done' | 'merged') {
  expectOk(await h.call('link_items', { from, to, type: 'blocks', satisfied_when }));
}

function syncedPr(id: string, state: 'open' | 'merged', kind: 'primary' | 'related' = 'primary') {
  const now = h.server.clock.now().toISOString();
  const prId = `synthetic#${id}`;
  const sql = h.server.runtime.db.sqlite;
  sql
    .prepare(
      `INSERT INTO github_prs (id, repo, number, title, head_branch, state, draft, ci, opened_at, remote_updated_at, created_at, updated_at)
       VALUES (?, 'synthetic/repo', 1, 'Synthetic PR', ?, ?, 0, 'passed', ?, ?, ?, ?)`,
    )
    .run(prId, `dev/${id}`, state, now, now, now, now);
  sql
    .prepare(
      `INSERT INTO github_pr_links (id, pr_id, item_id, kind, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(`${prId}|${id}`, prId, id, kind, now, now);
}

describe('merged PR links', () => {
  it('shows Queued in Work and get_context after a synced primary PR clears the merge wait', async () => {
    const merged = await ticket('Merged blocker');
    const active = await ticket('Active blocker');
    const waiter = await ticket('Waiting ticket');
    status(merged, 'progress');
    status(active, 'ready');
    status(waiter, 'ready');
    await blocks(merged, waiter, 'merged');
    await blocks(active, waiter, 'done');
    syncedPr(merged, 'open');
    const close = expectOk(await h.call('set_status', { id: merged, status: 'done' }));
    expect(close.structured.warnings).toEqual([
      expect.objectContaining({
        code: 'merged_pr_missing',
        items: [waiter],
        text: expect.stringContaining(
          'Producer: confirm merge or closure of https://github.com/synthetic/repo/pull/1',
        ),
      }),
    ]);

    const waitingContext = expectOk(await h.call('get_context', { id: waiter, budget: 'small' }));
    expect(waitingContext.text).toContain('https://github.com/synthetic/repo/pull/1');
    const work = async () =>
      (await (await h.server.request('/api/work?scope=RCP&layout=list')).json()) as {
        items: { id: string; wait?: { kind: string } }[];
      };
    const row = (items: Awaited<ReturnType<typeof work>>['items']) =>
      items.find((item) => item.id === waiter)!;
    h.server.clock.advance(minutes(20));
    expect(row((await work()).items).wait?.kind).toBe('blocked');
    h.server.runtime.db.sqlite.prepare("UPDATE github_prs SET state='merged'").run();
    expect(row((await work()).items).wait?.kind).toBe('queued');
    const context = expectOk(await h.call('get_context', { id: waiter, budget: 'small' }));
    expect((context.structured.context as { wait_kind?: { kind: string } }).wait_kind?.kind).toBe(
      'queued',
    );
  });

  it('closes with a coded warning for merge waiters only when no merged PR is known', async () => {
    const missing = await ticket('Missing PR');
    const missingWaiter = await ticket('Waiting for missing PR');
    const known = await ticket('Known PR');
    const knownWaiter = await ticket('Waiting for known PR');
    for (const id of [missing, known]) status(id, 'progress');
    for (const id of [missingWaiter, knownWaiter]) status(id, 'ready');
    await blocks(missing, missingWaiter, 'merged');
    await blocks(known, knownWaiter, 'merged');
    syncedPr(known, 'merged');

    const absent = expectOk(await h.call('set_status', { id: missing, status: 'done' }));
    expect((absent.structured.item as { status: string }).status).toBe('done');
    expect(absent.structured.warnings).toEqual([
      expect.objectContaining({
        code: 'merged_pr_missing',
        items: [missingWaiter],
        text: expect.stringContaining('link_artifact'),
      }),
    ]);
    expect(absent.text).toContain('cleared_no_merge');
    const present = expectOk(await h.call('set_status', { id: known, status: 'done' }));
    expect(present.structured.warnings).toBeUndefined();
  });
});
