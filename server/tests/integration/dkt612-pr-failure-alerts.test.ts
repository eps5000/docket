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
const entered = { kind: 'entered', source: 'mergify_label', at: '2026-10-02T01:00:00Z' };
const left = { ...entered, kind: 'left', at: '2026-10-02T02:00:00Z' };
const pr = {
  kind: 'pr',
  key: REPO + '#612',
  repo: REPO,
  number: 612,
  title: 'Fix',
  head_branch: 'dev/rcp-17-fix',
  head_sha: 'a'.repeat(40),
  state: 'open',
  draft: false,
  ci: 'pending',
  merged_at: null,
  opened_at: entered.at,
  remote_updated_at: left.at,
  related_keys: [],
  additions: 1,
  deletions: 0,
  queue_events: [entered],
};
function notes() {
  return h.server.runtime.db.sqlite
    .prepare(
      "SELECT type,summary,json_extract(data,'$.to') AS recipient FROM events WHERE item_id='RCP-17' AND type IN ('note.added','producer_note.added','owner_note.added') ORDER BY seq",
    )
    .all();
}
it('alerts the ticket worker once per failed head, including across repeated syncs', async () => {
  expectOk(await h.call('claim_lead', { id: 'RCP-17', agent_label: 'worker' }));
  await post([pr]);
  const failed = { ...pr, ci: 'failed' };
  await post([failed]);
  expect(notes()).toEqual([
    {
      type: 'note.added',
      recipient: 'worker',
      summary: expect.stringMatching(
        /#612.*checks failed.*https:\/\/github.com\/eps5000\/docket\/pull\/612/,
      ),
    },
  ]);
  await post([failed]);
  await post([{ ...failed, title: 'Updated' }]);
  expect(notes()).toHaveLength(1);
  await post([{ ...failed, head_sha: 'b'.repeat(40) }]);
  expect(notes()).toHaveLength(2);
});
it('alerts the producer once when an unattended PR leaves unmerged', async () => {
  await post([pr]);
  const dropped = { ...pr, queue_events: [entered, left] };
  await post([dropped]);
  expect(notes()).toEqual([
    {
      type: 'producer_note.added',
      recipient: 'producer',
      summary: expect.stringMatching(/#612.*left the merge queue.*without merging/),
    },
  ]);
  await post([dropped]);
  await post([{ ...pr, queue_events: null, additions: null, deletions: null }]);
  await post([dropped]);
  expect(notes()).toHaveLength(1);
});
it('stays silent on a merged exit', async () => {
  await post([pr]);
  await post([{ ...pr, state: 'merged', merged_at: left.at, queue_events: [entered, left] }]);
  expect(notes()).toEqual([]);
});
it('Docket Sync refuses a requeue mutation before invoking GitHub', () => {
  expect(() => assertReadOnly(['api', 'graphql', '-f', 'query=mutation { addComment }'])).toThrow(
    'not_read_only',
  );
});

it('queues one Docket message for the claimed dispatch even after a check retry', async () => {
  const claim = expectOk(await h.call('claim_lead', { id: 'RCP-17', agent_label: 'worker' }));
  const db = h.server.runtime.db.sqlite;
  db.prepare(
    "INSERT INTO dispatches (id,project_key,item_id,role,run_id,agent,state,reason,requested_by,created_at) VALUES ('dp_test','RCP','RCP-17','implementer',?,'codex','parked','Ready','docket',?)",
  ).run(claim.structured.run_id, entered.at);
  const failed = { ...pr, ci: 'failed' };
  await post([failed]);
  await post([pr]);
  await post([failed]);
  expect(
    db.prepare("SELECT dispatch_id,body,state FROM worker_messages WHERE `from`='docket'").all(),
  ).toEqual([
    {
      dispatch_id: 'dp_test',
      body: expect.stringContaining('#612 checks failed'),
      state: 'queued',
    },
  ]);
  expect(notes()).toHaveLength(1);
});

it('reports each push cancellation even when no check failed (#1378)', async () => {
  const queued = { ...pr, number: 1378, key: REPO + '#1378', ci: 'passed' };
  await post([queued]);
  // Mergify skipped the queue check. Sync records the exit and new head, no failed CI.
  const canceled = {
    ...queued,
    head_sha: 'bd5840f90bdac8d8707ae4cf3e8b1fcb9eb974a0',
    queue_events: [entered, left],
  };
  await post([canceled]);
  await post([canceled]);
  const alert = {
    type: 'producer_note.added',
    recipient: 'producer',
    summary: expect.stringMatching(/#1378.*new commits.*no longer queued.*request.*again/i),
  };
  expect(notes()).toEqual([alert]);
  const requested = [entered, left, { ...entered, at: '2026-10-02T03:00:00Z' }];
  await post([{ ...canceled, queue_events: requested }]);
  const again = {
    ...canceled,
    head_sha: 'c'.repeat(40),
    queue_events: [...requested, { ...left, at: '2026-10-02T04:00:00Z' }],
  };
  await post([again]);
  await post([again]);
  expect(notes()).toEqual([alert, alert]);
});
