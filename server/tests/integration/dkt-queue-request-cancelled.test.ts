import { afterEach, beforeEach, it, expect } from 'vitest';
import { expectOk, startHarness, type ContractHarness } from '../contract/harness.js';
const { assertReadOnly } = await import(
  /* @vite-ignore */ new URL('../../../tools/docket-sync/lib/gh.mjs', import.meta.url).href
);
const REPO = 'eps5000/docket';
const RUN = { ok: true, interval_ms: 60_000 };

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
function notes() {
  return h.server.runtime.db.sqlite
    .prepare(
      "SELECT type,summary,json_extract(data,'$.to') AS recipient FROM events WHERE item_id='RCP-17' AND type IN ('note.added','producer_note.added','owner_note.added') ORDER BY seq",
    )
    .all();
}
const { toRecord, OPEN_QUERY, CHANGED_QUERY } = await import(
  /* @vite-ignore */ new URL('../../../tools/docket-sync/lib/github.mjs', import.meta.url).href
);
const { forServer } = await import(
  /* @vite-ignore */ new URL('../../../tools/docket-sync/lib/runner.mjs', import.meta.url).href
);
const cancelled = {
  author: { __typename: 'Bot', login: 'mergify' },
  id: 'IC_first',
  createdAt: '2026-12-28T21:00:00Z',
  body: '> `queue`\n\n#### 🛑 The queue request has been cancelled: new commits were pushed\n\n<details>private</details>',
};
const request = { author: { __typename: 'User', login: 'dev' }, body: '@mergifyio queue' };
function collect(nodes: unknown[], timeline: unknown[] = []) {
  return toRecord(REPO, {
    number: 1378,
    title: 'Fix',
    headRefName: 'dev/rcp-17-fix',
    headRefOid: 'a'.repeat(40),
    state: 'OPEN',
    createdAt: '2026-12-28T20:00:00Z',
    updatedAt: '2026-12-28T22:00:00Z',
    additions: 1,
    deletions: 0,
    timelineItems: { nodes: timeline, pageInfo: { hasNextPage: false } },
    comments: { nodes },
  });
}
it('alerts the worker once per cancellation even with unchanged head, timestamps and empty timeline', async () => {
  expectOk(await h.call('claim_lead', { id: 'RCP-17', agent_label: 'worker' }));
  await post([collect([request])]);
  const first = collect([request, cancelled]);
  await post([first]);
  expect(notes()).toEqual([
    {
      type: 'note.added',
      recipient: 'worker',
      summary: expect.stringMatching(/#1378.*no longer queued.*request the queue again/),
    },
  ]);
  await post([first]);
  await post([collect([request, cancelled, request])]);
  expect(notes()).toHaveLength(1);
  await post([collect([request, cancelled, request, { ...cancelled, id: 'IC_second' }])]);
  expect(notes()).toHaveLength(2);
  expect(first.queue_events).toEqual([]);
});
it('routes an unattended cancellation to the producer, ignoring stale or untrusted reports', async () => {
  for (const record of [
    collect([{ ...cancelled, author: { __typename: 'User', login: 'mergify' } }]),
    collect([{ ...cancelled, body: '### 🛑 Queue request cancelled' }]),
    collect([cancelled, request]),
    collect(
      [cancelled],
      [{ __typename: 'AddedToMergeQueueEvent', createdAt: '2026-12-28T21:01:00Z' }],
    ),
    { ...collect([cancelled]), state: 'merged', merged_at: '2026-12-28T22:00:00Z' },
  ])
    await post([record]);
  expect(notes()).toEqual([]);
  await post([collect([cancelled])]);
  expect(notes()).toEqual([
    {
      type: 'producer_note.added',
      recipient: 'producer',
      summary: expect.stringContaining('no longer queued'),
    },
  ]);
});
it('uses guarded reads and sends only an identity to capable servers', () => {
  for (const query of [OPEN_QUERY, CHANGED_QUERY]) {
    assertReadOnly(['api', 'graphql', '-f', 'query=' + query]);
    expect(query).toContain('comments(last:');
  }
  const record = collect([cancelled]);
  expect(JSON.stringify(record)).not.toContain('private');
  const caps = {
    githubQueueFacts: true,
    githubDecisionMain: true,
    githubDeliveryCi: true,
    githubCiFields: true,
  };
  expect(forServer(record, 'github', caps)).not.toHaveProperty('queue_request_cancelled');
  expect(
    forServer(record, 'github', { ...caps, githubQueueCancellation: true }).queue_request_cancelled,
  ).toBe(cancelled.id);
});
