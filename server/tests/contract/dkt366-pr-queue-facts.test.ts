/**
 * DKT-366: the server stores each collected PR's changed lines and its whole
 * merge-queue event set in one ingest (decision dec_01M9FAT07HZCENC2HM1QJSPA1R).
 * `additions` NULL means the queue facts were not collected; set with no event
 * rows means the PR never queued. Records are built by the collector's own
 * toRecord from the recorded GraphQL fixtures and posted over HTTP.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { startHarness, type ContractHarness } from './harness.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const { toRecord } = await import(
  /* @vite-ignore */ pathToFileURL(join(root, 'tools', 'docket-sync', 'lib', 'github.mjs')).href
);
const recorded = JSON.parse(
  readFileSync(
    join(root, 'server', 'tests', 'fixtures', 'github', 'dkt366-queue-prs.json'),
    'utf8',
  ),
) as Record<string, Record<string, unknown>>;

const REPO = 'eps5000/docket';
const RUN = { ok: true, interval_ms: 60_000 };
type Record_ = Record<string, unknown> & { number: number };

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness();
  const sql = h.server.runtime.db.sqlite;
  const now = h.server.runtime.clock().toISOString();
  sql
    .prepare(
      "INSERT INTO settings (key, value, created_at, updated_at) VALUES ('github_connection', ?, ?, ?)",
    )
    .run(JSON.stringify({ enabled: true }), now, now);
  sql
    .prepare(
      "INSERT INTO project_git (project_key, github_repo, branch_rule, created_at, updated_at) VALUES ('RCP', ?, 'warn', ?, ?)",
    )
    .run(REPO, now, now);
});
afterEach(() => h.close());

const post = async (records: unknown[]) => {
  const res = await h.server.request('/api/sync/github', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ records, run: RUN }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as { accepted: number; changed: number; ignored: number };
};
const record = (number: '735' | '743', over: Record<string, unknown> = {}): Record_ =>
  ({ ...toRecord(REPO, recorded[number], 'main'), ...over }) as Record_;
const row = (number: number) =>
  h.server.runtime.db.sqlite
    .prepare('SELECT additions, deletions FROM github_prs WHERE id = ?')
    .get(`${REPO}#${number}`) as { additions: number | null; deletions: number | null };
const events = (number: number) =>
  h.server.runtime.db.sqlite
    .prepare('SELECT kind, at, source FROM github_pr_queue_events WHERE pr_id = ? ORDER BY at, id')
    .all(`${REPO}#${number}`) as { kind: string; at: string; source: string }[];
const entries = (number: number) => events(number).filter((e) => e.kind === 'entered').length;
const FACTS = ['additions', 'deletions', 'queue_events'];
const withoutFacts = (r: Record_) =>
  Object.fromEntries(Object.entries(r).filter(([field]) => !FACTS.includes(field)));

it('advertises the queue facts so new collectors send them', async () => {
  const boot = (await (await h.server.request('/api/bootstrap')).json()) as {
    sync_capabilities: Record<string, boolean>;
  };
  expect(boot.sync_capabilities.github_queue_facts).toBe(true);
});

it('stores one entry and one exit with their times, and the changed lines', async () => {
  expect(await post([record('735')])).toMatchObject({ accepted: 1, changed: 1 });
  expect(row(735)).toEqual({ additions: 631, deletions: 36 });
  expect(events(735)).toEqual([
    { kind: 'entered', at: '2026-12-10T01:44:07.000Z', source: 'mergify_label' },
    { kind: 'left', at: '2026-12-10T01:59:51.000Z', source: 'mergify_label' },
  ]);
  // The same facts again change nothing.
  expect(await post([record('735')])).toMatchObject({ accepted: 1, changed: 0 });
});

it('stores a dequeue and re-queue as two entries, so the dequeue count is 1', async () => {
  await post([record('743')]);
  expect(entries(743)).toBe(2);
  expect(entries(743) - 1).toBe(1);
  expect(row(743)).toEqual({ additions: 413, deletions: 21 });
});

it("stores GitHub's native queue events the same way", async () => {
  await post([
    record('735', {
      queue_events: [
        { kind: 'entered', at: '2026-12-10T05:00:00.000Z', source: 'github_queue' },
        { kind: 'left', at: '2026-12-10T05:05:00.000Z', source: 'github_queue' },
        { kind: 'entered', at: '2026-12-10T05:06:00.000Z', source: 'github_queue' },
      ],
    }),
  ]);
  expect(events(735).map((e) => `${e.kind}/${e.source}`)).toEqual([
    'entered/github_queue',
    'left/github_queue',
    'entered/github_queue',
  ]);
  expect(entries(735)).toBe(2);
});

it('ingests a record without the new fields and leaves its queue facts unavailable', async () => {
  const old = withoutFacts(record('743'));
  expect(await post([old])).toMatchObject({ accepted: 1, changed: 1 });
  expect(row(743)).toEqual({ additions: null, deletions: null });
  expect(events(743)).toEqual([]);
  // Only part of the facts reads the same way: never additions without events.
  await post([{ ...old, additions: 5, deletions: 1 }]);
  expect(row(743)).toEqual({ additions: null, deletions: null });
});

it('marks a collected PR that never queued with lines and no events', async () => {
  await post([record('735', { queue_events: [] })]);
  expect(row(735)).toEqual({ additions: 631, deletions: 36 });
  expect(events(735)).toEqual([]);
});

it('clears stored facts when the collector could not collect them this time', async () => {
  await post([record('743')]);
  expect(events(743)).toHaveLength(4);
  // A timeline over the collector's 50-event read, or a malformed one.
  const uncollected = { additions: null, deletions: null, queue_events: null };
  expect(await post([record('743', uncollected)])).toMatchObject({ changed: 1 });
  expect(row(743)).toEqual({ additions: null, deletions: null });
  expect(events(743)).toEqual([]);
  expect(await post([record('743', uncollected)])).toMatchObject({ changed: 0 });
  // A mixed record is not the marker: what is stored stays.
  await post([record('743')]);
  await post([record('743', { additions: null })]);
  expect(row(743)).toEqual({ additions: 413, deletions: 21 });
  expect(events(743)).toHaveLength(4);
});

it('replaces the whole event set on each collection, and an older record keeps it', async () => {
  const first = record('743');
  const queued = (first.queue_events as unknown[]).slice(0, 1);
  await post([{ ...first, queue_events: queued }]);
  expect(events(743)).toHaveLength(1);
  expect(await post([first])).toMatchObject({ changed: 1 });
  expect(events(743)).toHaveLength(4);
  expect(await post([{ ...first, additions: 420 }])).toMatchObject({ changed: 1 });
  expect(row(743)).toEqual({ additions: 420, deletions: 21 });
  // A helper from before DKT-366 has no facts to send; what is stored stays.
  expect(await post([withoutFacts(first)])).toMatchObject({ changed: 0 });
  expect(row(743)).toEqual({ additions: 420, deletions: 21 });
  expect(events(743)).toHaveLength(4);
});
