import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectOk, startHarness, type ContractHarness } from './harness.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'build' } });
});
afterEach(async () => h.close());

async function readyPair() {
  const epic = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: 'Concurrent Build',
        status: 'planning',
        outcome_md: 'Build two tickets.',
        acceptance: ['Both tickets are delivered.'],
      }),
    ).structured.item as { id: string }
  ).id;
  expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }));
  h.server.runtime.db.sqlite.prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(epic);
  h.server.runtime.db.sqlite
    .prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)')
    .run(epic);
  const tickets: string[] = [];
  for (const title of ['First Build', 'Second Build']) {
    const ticket = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Implementation',
          title,
          status: 'planning',
          epic,
          outcome_md: title,
          acceptance: ['Merge and verify.'],
          shared: 'none',
        }),
      ).structured.item as { id: string }
    ).id;
    h.server.runtime.db.sqlite
      .prepare("UPDATE items SET status = 'ready' WHERE id = ?")
      .run(ticket);
    tickets.push(ticket);
  }
  return { epic, tickets };
}

async function releaseMergePair() {
  const { tickets } = await readyPair();
  const ticket = tickets[0]!;
  const runId = expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b))
    .structured.run_id as string;
  expectOk(
    await h.call(
      'set_checks',
      {
        id: ticket,
        checks: [{ text: 'Exact build', state: 'pass', evidence: 'Verified on merged head' }],
      },
      h.b,
    ),
  );
  h.server.runtime.write.run(
    { actor: OWNER_ACTOR, operation: 'connect test GitHub', args: {} },
    (w) => {
      h.server.runtime.services.sync.setGithub(w, { enabled: true });
      h.server.runtime.services.sync.setGithubProject(w, {
        key: 'RCP',
        github_repo: 'example/repo',
        branch_rule: 'off',
        branch_exempt: [],
      });
    },
  );
  const other = await startHarness({
    seed: false,
    dataDir: h.server.dataDir,
    autoClaimParent: false,
    env: { DOCKET_ENGINE_WRITES: 'build' },
  });
  return { ticket, runId, other };
}

function ingestMerged(other: ContractHarness, ticket: string, number: number) {
  const at = h.server.runtime.clock().toISOString();
  return other.server.runtime.services.sync.ingest(other.server.runtime.write, 'github', {
    records: [
      { key: 'repo:example/repo', kind: 'repo', repo: 'example/repo', ok: true, error: null, at },
      {
        key: `example/repo#${number}`,
        kind: 'pr',
        repo: 'example/repo',
        number,
        title: 'Concurrent Build',
        head_branch: `feature/${ticket.toLowerCase()}-build`,
        state: 'merged',
        draft: false,
        head_sha: 'a'.repeat(40),
        merged_at: at,
        ci: 'passed',
        opened_at: at,
        remote_updated_at: at,
        related_keys: [],
      },
    ],
    run: { ok: true, interval_ms: 300_000 },
  });
}

function ticketStatuses(ticket: string): string[] {
  const rows = h.server.runtime.db.sqlite
    .prepare(
      "SELECT json_extract(data, '$.status.new') AS status FROM events WHERE item_id = ? AND type = 'item.status_changed' ORDER BY seq",
    )
    .all(ticket) as { status: string }[];
  return rows.map((row) => row.status);
}

describe('DKT-266 Build transaction races', () => {
  it('serializes two implementer claims through distinct SQLite connections', async () => {
    const { epic, tickets } = await readyPair();
    const other = await startHarness({
      seed: false,
      dataDir: h.server.dataDir,
      autoClaimParent: false,
      env: { DOCKET_ENGINE_WRITES: 'build' },
    });
    try {
      expect(other.server.runtime.db.sqlite).not.toBe(h.server.runtime.db.sqlite);
      const claims = await Promise.all([
        h.call('claim_lead', { id: tickets[0], agent_label: 'first' }, h.b),
        other.call('claim_lead', { id: tickets[1], agent_label: 'second' }),
      ]);
      claims.forEach(expectOk);
      const rows = h.server.runtime.db.sqlite
        .prepare('SELECT id, status FROM items WHERE id IN (?, ?, ?) ORDER BY id')
        .all(epic, ...tickets) as { id: string; status: string }[];
      expect(rows).toEqual([epic, ...tickets].sort().map((id) => ({ id, status: 'progress' })));
      const events = h.server.runtime.db.sqlite
        .prepare(
          "SELECT item_id FROM events WHERE type = 'item.status_changed' AND json_extract(data, '$.engine') = 1 AND item_id IN (?, ?, ?) ORDER BY seq",
        )
        .all(epic, ...tickets) as { item_id: string }[];
      expect(events.map((e) => e.item_id)).toEqual([epic, ...tickets]);
    } finally {
      await other.close();
    }
  });

  it('allows only one concurrent lead for the same ticket', async () => {
    const { tickets } = await readyPair();
    const other = await startHarness({
      seed: false,
      dataDir: h.server.dataDir,
      autoClaimParent: false,
      env: { DOCKET_ENGINE_WRITES: 'build' },
    });
    try {
      const claims = await Promise.all([
        h.call('claim_lead', { id: tickets[0], agent_label: 'first' }, h.b),
        other.call('claim_lead', { id: tickets[0], agent_label: 'second' }),
      ]);
      expect(claims.filter((r) => !r.isError)).toHaveLength(1);
      expect(
        claims.filter((r) => r.isError).map((r) => (r.structuredContent as { code: string }).code),
      ).toEqual(['conflict']);
      const count = h.server.runtime.db.sqlite
        .prepare(
          "SELECT count(*) AS n FROM events WHERE item_id = ? AND type = 'item.status_changed' AND json_extract(data, '$.engine') = 1",
        )
        .get(tickets[0]) as { n: number };
      expect(count.n).toBe(1);
    } finally {
      await other.close();
    }
  });

  it('finishes a run while merge ingest triggers exactly one Done transition', async () => {
    const { tickets } = await readyPair();
    const ticket = tickets[0]!;
    const runId = expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b))
      .structured.run_id as string;
    expectOk(
      await h.call(
        'set_checks',
        {
          id: ticket,
          checks: [{ text: 'Exact build', state: 'pass', evidence: 'Tests green' }],
        },
        h.b,
      ),
    );
    h.server.runtime.write.run(
      { actor: OWNER_ACTOR, operation: 'connect test GitHub', args: {} },
      (w) => {
        h.server.runtime.services.sync.setGithub(w, { enabled: true });
        h.server.runtime.services.sync.setGithubProject(w, {
          key: 'RCP',
          github_repo: 'example/repo',
          branch_rule: 'off',
          branch_exempt: [],
        });
      },
    );
    const other = await startHarness({
      seed: false,
      dataDir: h.server.dataDir,
      autoClaimParent: false,
      env: { DOCKET_ENGINE_WRITES: 'build' },
    });
    try {
      const at = h.server.runtime.clock().toISOString();
      const [finished] = await Promise.all([
        h.call(
          'finish_run',
          {
            run_id: runId,
            result: 'finished',
            summary: 'Merged work',
            exit: { outcome: 'complete' },
          },
          h.b,
        ),
        Promise.resolve().then(() =>
          other.server.runtime.services.sync.ingest(other.server.runtime.write, 'github', {
            records: [
              {
                key: 'repo:example/repo',
                kind: 'repo',
                repo: 'example/repo',
                ok: true,
                error: null,
                at,
              },
              {
                key: 'example/repo#269',
                kind: 'pr',
                repo: 'example/repo',
                number: 269,
                title: 'Concurrent Build',
                head_branch: `feature/${ticket.toLowerCase()}-build`,
                state: 'merged',
                draft: false,
                head_sha: 'a'.repeat(40),
                merged_at: at,
                ci: 'passed',
                opened_at: at,
                remote_updated_at: at,
                related_keys: [],
              },
            ],
            run: { ok: true, interval_ms: 300_000 },
          }),
        ),
      ]);
      expectOk(finished);
      expect(
        h.server.runtime.db.sqlite.prepare('SELECT status FROM items WHERE id = ?').get(ticket),
      ).toEqual({ status: 'done' });
      const count = h.server.runtime.db.sqlite
        .prepare(
          "SELECT count(*) AS n FROM events WHERE item_id = ? AND type = 'item.status_changed' AND json_extract(data, '$.status.new') = 'done' AND json_extract(data, '$.engine') = 1",
        )
        .get(ticket) as { n: number };
      expect(count.n).toBe(1);
    } finally {
      await other.close();
    }
  });

  it('serializes release_lead against a Done-producing merge on separate connections', async () => {
    const { ticket, runId, other } = await releaseMergePair();
    try {
      expect(other.server.runtime.db.sqlite).not.toBe(h.server.runtime.db.sqlite);
      const [released] = await Promise.all([
        h.call('release_lead', { id: ticket, run_id: runId, reason: 'Handing over' }, h.b),
        Promise.resolve().then(() => ingestMerged(other, ticket, 276)),
      ]);
      // The merge commits first. Since DKT-783 the close ends the lead with the ticket,
      // so the release that follows finds its run ended (finished as the ticket closed).
      expect(released.isError).toBe(true);
      expect(released.structuredContent).toMatchObject({
        code: 'conflict',
        current: { state: 'finished', end_reason: 'finished', item_status: 'done' },
      });
      expect(
        h.server.runtime.db.sqlite.prepare('SELECT status FROM items WHERE id = ?').get(ticket),
      ).toEqual({ status: 'done' });
      const statuses = ticketStatuses(ticket);
      expect(statuses.filter((status) => status === 'done')).toHaveLength(1);
      expect(statuses.slice(statuses.indexOf('done'))).toEqual(['done']);
      expect(
        h.server.runtime.db.sqlite.prepare('SELECT state FROM runs WHERE id = ?').get(runId),
      ).toEqual({ state: 'finished' });
    } finally {
      await other.close();
    }
  });

  it('advances Ready to Done when the merge arrives after release_lead', async () => {
    const { ticket, runId, other } = await releaseMergePair();
    try {
      expectOk(
        await h.call('release_lead', { id: ticket, run_id: runId, reason: 'Handing over' }, h.b),
      );
      expect(
        h.server.runtime.db.sqlite.prepare('SELECT status FROM items WHERE id = ?').get(ticket),
      ).toEqual({ status: 'ready' });
      ingestMerged(other, ticket, 277);
      expect(
        h.server.runtime.db.sqlite.prepare('SELECT status FROM items WHERE id = ?').get(ticket),
      ).toEqual({ status: 'done' });
      expect(ticketStatuses(ticket)).toEqual(['progress', 'ready', 'done']);
    } finally {
      await other.close();
    }
  });
});
