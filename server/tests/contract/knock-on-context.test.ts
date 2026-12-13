import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CSRF_HEADER_NAME } from '@docket/shared';
import { BlockIndex } from '../../src/domain/model.js';
import { insertProject } from '../helpers.js';
import { ORIGIN, ownerReady, parseSetCookies } from '../integration/harness.js';
import { AGENT_KEY, AGENT_PATH } from '../fixtures/knock-on-files.js';
import { expectOk, startHarness, textOf, type ContractHarness } from './harness.js';
import { seedFreshGithubSource } from './fresh-github-source.js';

let h: ContractHarness;
const AGENT_BUDGET = 'budget:skill:docket-worker--shared-parts';
beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

const sql = () => h.server.runtime.db.sqlite;
async function item(title: string, project = 'RCP') {
  const out = expectOk(
    await h.call('create_item', { project, type: 'Task', title, status: 'planning' }),
  );
  return (out.structured.item as { id: string }).id;
}
async function declare(
  id: string,
  changes: { part: string; change: 'change' }[],
  new_parts: { key: string; paths: string[] }[] = [],
  includeBudgetDecision = true,
) {
  const decision = 'doc:global/docs/decisions/README.md#decision-records';
  const withDecision =
    includeBudgetDecision && changes.some(({ part }) => part.startsWith('budget:'));
  return expectOk(
    await h.call('declare_shared_changes', {
      id,
      changes:
        withDecision && !changes.some(({ part }) => part === decision)
          ? [...changes, { part: decision, change: 'change' as const }]
          : changes,
      ...(new_parts.length || withDecision
        ? {
            new_parts:
              withDecision && !new_parts.some(({ key }) => key === decision)
                ? [...new_parts, { key: decision, paths: ['docs/decisions/*.md'] }]
                : new_parts,
          }
        : {}),
    }),
  );
}
const context = async (id: string) =>
  expectOk(await h.call('get_context', { id, budget: 'large' }));
async function ownerPost(path: string, body: unknown) {
  const app = h.server.app;
  const unlocked = await app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlocked);
  const csrf = cookies.docket_csrf!.value;
  return app.request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: {
      cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${csrf}`,
      'content-type': 'application/json',
      [CSRF_HEADER_NAME]: csrf,
    },
    body: JSON.stringify(body),
  });
}

describe('DKT-309 get_context.shared catalog result', () => {
  it('requires a decision record for a declared budget cap change (DKT-362)', async () => {
    const id = await item('Raise tool-list cap');
    const budget = 'budget:tool-list';
    const decision = 'doc:global/docs/decisions/README.md#decision-records';
    await declare(
      id,
      [{ part: budget, change: 'change' }],
      [{ key: budget, paths: ['server/tests/contract/token-budget.test.ts'] }],
      false,
    );

    const before = (
      (await context(id)).structured.context as {
        shared: { knock_on_check: { missing: { trigger: string; required: string }[] } };
      }
    ).shared.knock_on_check;
    expect(before.missing).toContainEqual(
      expect.objectContaining({ trigger: budget, required: decision }),
    );

    await declare(
      id,
      [
        { part: budget, change: 'change' },
        { part: decision, change: 'change' },
      ],
      [{ key: decision, paths: ['docs/decisions/*.md'] }],
    );
    const after = (
      (await context(id)).structured.context as {
        shared: { knock_on_check: { missing: { required: string }[] } };
      }
    ).shared.knock_on_check;
    expect(after.missing).not.toContainEqual(expect.objectContaining({ required: decision }));
  });

  it('names missing K1 and K2 declarations with a bounded correction', async () => {
    const id = await item('Tool change');
    await declare(
      id,
      [{ part: 'tool:declare_shared_changes', change: 'change' }],
      [{ key: 'tool:declare_shared_changes', paths: ['shared/src/mcp-copy.ts'] }],
    );
    const result = await context(id);
    const shared = (
      result.structured.context as { shared: { knock_on_check: Record<string, unknown> } }
    ).shared;
    expect(shared.knock_on_check).toMatchObject({
      runtime: 'computed',
      migration_detection: 'catalogued',
      state: 'missing',
    });
    expect(shared.knock_on_check.missing as { required: string; declare: string }[]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          required: 'doc:global/docs/MCP_SPEC.md#5.15',
          declare: 'declare_shared_changes: add doc:global/docs/MCP_SPEC.md#5.15',
        }),
        expect.objectContaining({ required: 'budget:tool-list' }),
      ]),
    );
    expect(shared.knock_on_check.shown as number).toBeLessThanOrEqual(20);
    expect(textOf(await h.call('get_context', { id, budget: 'large' }))).toContain(
      'knock-ons: missing',
    );
  });

  it('uses the external migration registry and reports missing mapping, not a guessed fixture', async () => {
    const id = await item('External migration');
    await declare(
      id,
      [{ part: 'file:db/migrations/001.sql', change: 'change' }],
      [{ key: 'file:db/migrations/001.sql', paths: ['db/migrations/001.sql'] }],
    );
    const shared = (
      (await context(id)).structured.context as {
        shared: { knock_on_check: Record<string, unknown> };
      }
    ).shared;
    expect(shared.knock_on_check).toMatchObject({
      migration_detection: 'catalogued',
      state: 'mapping_needed',
      unmapped: ['file:db/migrations/001.sql'],
    });
  });

  it('reports absent changed-file evidence as unknown even when declarations have no knock-ons', async () => {
    const id = await item('Ordinary file');
    await declare(
      id,
      [{ part: 'file:src/ordinary.ts', change: 'change' }],
      [{ key: 'file:src/ordinary.ts', paths: ['src/ordinary.ts'] }],
    );
    const shared = (
      (await context(id)).structured.context as {
        shared: { knock_on_check: Record<string, unknown> };
      }
    ).shared;
    expect(shared.knock_on_check).toMatchObject({
      state: 'unknown_files',
      total_missing: 0,
      shown: 0,
    });
  });

  it('accepts a registered broad file alias for a required spec section', async () => {
    const id = await item('Tool and broad spec file');
    const broad = 'file:docs/MCP_SPEC.md';
    await declare(
      id,
      [
        { part: 'tool:declare_shared_changes', change: 'change' },
        { part: broad, change: 'change' },
      ],
      [
        { key: 'tool:declare_shared_changes', paths: ['shared/src/mcp-copy.ts'] },
        { key: broad, paths: ['docs/MCP_SPEC.md'] },
        { key: 'doc:global/docs/MCP_SPEC.md#5.15', paths: ['docs/MCP_SPEC.md'] },
      ],
    );
    const shared = (
      (await context(id)).structured.context as {
        shared: { knock_on_check: { missing: { required: string }[] } };
      }
    ).shared;
    expect(shared.knock_on_check.missing.map((row) => row.required)).not.toContain(
      'doc:global/docs/MCP_SPEC.md#5.15',
    );
  });

  it('maps a registered Docket migration to its registered migration-tag test', async () => {
    insertProject(h.server.runtime.db, 'DKT');
    const id = await item('Docket migration', 'DKT');
    const migration = 'file:server/src/db/migrations/0056_knock_on_parts.sql';
    const fixture = 'file:server/tests/unit/migration-knock-on-parts.test.ts';
    await declare(
      id,
      [{ part: migration, change: 'change' }],
      [
        { key: migration, paths: ['server/src/db/migrations/0056_knock_on_parts.sql'] },
        { key: fixture, paths: ['server/tests/unit/migration-knock-on-parts.test.ts'] },
      ],
    );
    const shared = (
      (await context(id)).structured.context as {
        shared: { knock_on_check: { missing: { required: string }[]; unmapped: string[] } };
      }
    ).shared;
    expect(shared.knock_on_check.unmapped).not.toContain(migration);
    expect(shared.knock_on_check.missing.map((row) => row.required)).toContain(fixture);
  });
});

describe('DKT-309 global sequence and review files', () => {
  it('records a cross-epic internal merged wait after claim, without a ticket link; owner overrule clears it', async () => {
    const first = await item('First global file');
    const second = await item('Second global file');
    const new_parts = [
      { key: AGENT_KEY, paths: [AGENT_PATH] },
      { key: AGENT_BUDGET, paths: ['skills/docket-worker/SKILL.md'] },
    ];
    await declare(
      first,
      [
        { part: AGENT_KEY, change: 'change' },
        { part: AGENT_BUDGET, change: 'change' },
      ],
      new_parts,
    );
    expectOk(await h.call('declare_shared_changes', { id: second, none: true }));
    ownerReady(h.server.runtime, first);
    ownerReady(h.server.runtime, second);
    const run_id = expectOk(await h.call('claim_lead', { id: first }, h.a)).structured
      .run_id as string;
    h.server.clock.advance(1000);
    expectOk(await h.call('claim_lead', { id: second }, h.b));
    const epicB = expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: 'Epic B',
        status: 'planning',
      }),
    ).structured.item as { id: string };
    sql().prepare('UPDATE items SET epic_id = ? WHERE id = ?').run(epicB.id, second);
    expectOk(
      await h.call(
        'declare_shared_changes',
        { id: second, changes: [{ part: AGENT_KEY, change: 'change' }] },
        h.b,
      ),
    );
    const row = sql()
      .prepare(
        "SELECT * FROM part_overlaps WHERE (item_a = ? OR item_b = ?) AND state = 'sequenced'",
      )
      .get(first, first) as { id: string; link_id: string | null };
    expect(row).toBeDefined();
    expect(row.link_id).toBeNull();
    expect(new BlockIndex(h.server.runtime.db, second).state(second).blocked_by).toEqual([first]);
    expect(
      sql()
        .prepare(
          "SELECT count(*) AS n FROM links WHERE type = 'blocks' AND ((from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?))",
        )
        .get(first, second, second, first),
    ).toEqual({ n: 0 });
    expectOk(await h.call('release_lead', { id: first, run_id, reason: 'Handing over.' }, h.a));
    expectOk(await h.call('claim_lead', { id: first }, h.b));
    expect(
      sql().prepare('SELECT state, reason FROM part_overlaps WHERE id = ?').get(row.id),
    ).toMatchObject({ state: 'sequenced' });
    const overrule = await ownerPost(`/api/overlaps/${row.id}/overrule`, { decision: 'parallel' });
    expect(overrule.status).toBe(200);
    expect(new BlockIndex(h.server.runtime.db, second).state(second).blocked_by).toEqual([]);
  });

  it('sequences the same global budget across projects once with no cross-project link, then clears on cancel', async () => {
    insertProject(h.server.runtime.db, 'ALT');
    const first = await item('First budget');
    const second = await item('Second budget', 'ALT');
    const budget = 'budget:tool-list';
    await declare(
      first,
      [{ part: budget, change: 'change' }],
      [{ key: budget, paths: ['server/tests/contract/token-budget.test.ts'] }],
    );
    await declare(
      second,
      [{ part: budget, change: 'change' }],
      [{ key: budget, paths: ['server/tests/contract/token-budget.test.ts'] }],
    );
    ownerReady(h.server.runtime, first, second);
    expectOk(await h.call('claim_lead', { id: first }, h.a));
    h.server.clock.advance(1000);
    expect((await h.call('claim_lead', { id: second }, h.b)).isError).toBe(true);
    const row = sql()
      .prepare(
        "SELECT * FROM part_overlaps WHERE (item_a = ? OR item_b = ?) AND state = 'sequenced'",
      )
      .get(first, first) as { link_id: string | null };
    expect(row.link_id).toBeNull();
    expect(new BlockIndex(h.server.runtime.db, second).state(second).blocked_by).toEqual([first]);
    expect(
      sql()
        .prepare('SELECT count(*) AS n FROM links WHERE from_id = ? AND to_id = ?')
        .get(first, second),
    ).toEqual({ n: 0 });
    const ready = expectOk(
      await h.call('search_items', { project: 'ALT', filter: 'ready_to_start' }),
    ).structured.items as { id: string }[];
    expect(ready.map((item) => item.id)).not.toContain(second);
    expectOk(
      await h.call(
        'set_status',
        { id: first, status: 'canceled', reason: 'Canceled fixture work' },
        h.a,
      ),
    );
    expect(new BlockIndex(h.server.runtime.db, second).state(second).blocked_by).toEqual([]);
  });

  it('set_status done adds an undeclared registered file and respects a typed alias', async () => {
    const id = await item('Review file');
    await declare(
      id,
      [
        { part: AGENT_KEY, change: 'change' },
        { part: AGENT_BUDGET, change: 'change' },
      ],
      [
        { key: AGENT_KEY, paths: [AGENT_PATH] },
        { key: AGENT_BUDGET, paths: ['skills/docket-worker/SKILL.md'] },
      ],
    );
    ownerReady(h.server.runtime, id);
    expectOk(await h.call('claim_lead', { id }));
    expectOk(await h.call('set_status', { id, status: 'done', changed_files: [AGENT_PATH] }));
    const rows = sql()
      .prepare('SELECT part_key FROM item_shared_changes WHERE item_id = ?')
      .all(id) as { part_key: string }[];
    expect(rows.map((r) => r.part_key)).toEqual([
      AGENT_KEY,
      AGENT_BUDGET,
      'doc:global/docs/decisions/README.md#decision-records',
    ]);
  });

  it('a stored broad file key overlaps the typed target without changing the stored declaration', async () => {
    const broad = `file:${AGENT_PATH}`;
    const first = await item('Broad file');
    const second = await item('Typed agent file');
    await declare(
      first,
      [{ part: broad, change: 'change' }],
      [{ key: broad, paths: [AGENT_PATH] }],
    );
    await declare(
      second,
      [
        { part: AGENT_KEY, change: 'change' },
        { part: AGENT_BUDGET, change: 'change' },
      ],
      [
        { key: AGENT_KEY, paths: [AGENT_PATH] },
        { key: AGENT_BUDGET, paths: ['skills/docket-worker/SKILL.md'] },
      ],
    );
    ownerReady(h.server.runtime, first, second);
    expectOk(await h.call('claim_lead', { id: first }, h.a));
    h.server.clock.advance(1000);
    expect((await h.call('claim_lead', { id: second }, h.b)).isError).toBe(true);
    expect(
      sql().prepare('SELECT part_key FROM item_shared_changes WHERE item_id = ?').all(first),
    ).toEqual([{ part_key: broad }]);
    const row = sql()
      .prepare(
        "SELECT outcome FROM part_overlaps WHERE (item_a = ? OR item_b = ?) AND state = 'sequenced'",
      )
      .get(first, first) as { outcome: string };
    expect(row.outcome).toBe('sequence');
  });

  it('set_status done flags an omitted typed registered file', async () => {
    const registry = await item('Agent registry');
    await declare(
      registry,
      [{ part: AGENT_KEY, change: 'change' }],
      [{ key: AGENT_KEY, paths: [AGENT_PATH] }],
    );
    const id = await item('Omitted agent file');
    expectOk(await h.call('declare_shared_changes', { id, none: true }));
    ownerReady(h.server.runtime, id);
    expectOk(await h.call('claim_lead', { id }));
    expectOk(await h.call('set_status', { id, status: 'done', changed_files: [AGENT_PATH] }));
    expect(
      sql()
        .prepare('SELECT part_key, declared_by FROM item_shared_changes WHERE item_id = ?')
        .all(id),
    ).toEqual([{ part_key: AGENT_KEY, declared_by: 'docket' }]);
  });

  it('done handoff chooses exact registered files and preserves tied snapshot groups', async () => {
    const compact = 'shared/src/compact.ts';
    const ci = '.github/workflows/ci.yml';
    const snapshot = 'server/tests/contract/__snapshots__/tool-results.json';
    const parts = [
      { key: `file:${compact}`, paths: [compact] },
      { key: `file:${ci}`, paths: [ci] },
      { key: 'file:dkt292-s2-16', paths: [compact, snapshot, 'very/long/unrelated/path.ts'] },
      { key: 'file:dkt-owner-grants-contract-compat', paths: [snapshot] },
      { key: 'file:dkt-smoke-ci', paths: [ci] },
    ];
    const registry = await item('Registry for handoff');
    await declare(
      registry,
      parts.map((p) => ({ part: p.key, change: 'change' as const })),
      parts,
    );
    const id = await item('Handoff with registered paths');
    expectOk(await h.call('declare_shared_changes', { id, none: true }));
    ownerReady(h.server.runtime, id);
    expectOk(await h.call('claim_lead', { id }));
    expectOk(
      await h.call('set_status', { id, status: 'done', changed_files: [compact, ci, snapshot] }),
    );
    expect(
      (
        sql().prepare('SELECT part_key FROM item_shared_changes WHERE item_id = ?').all(id) as {
          part_key: string;
        }[]
      )
        .map((row) => row.part_key)
        .sort(),
    ).toEqual(
      [
        `file:${compact}`,
        `file:${ci}`,
        'file:dkt292-s2-16',
        'file:dkt-owner-grants-contract-compat',
      ].sort(),
    );
  });

  it('a global mapping cannot diverge across projects', async () => {
    insertProject(h.server.runtime.db, 'ALT');
    const first = await item('First global map');
    const second = await item('Second global map', 'ALT');
    const key = 'budget:tool-list';
    await declare(
      first,
      [{ part: key, change: 'change' }],
      [{ key, paths: ['server/tests/contract/token-budget.test.ts'] }],
    );
    const different = await h.call('declare_shared_changes', {
      id: second,
      changes: [{ part: key, change: 'change' }],
      new_parts: [{ key, paths: ['different-budget.ts'] }],
    });
    expect(different.isError).toBe(true);
    expect(JSON.stringify(different)).toContain('different global path mapping');
  });

  it('a new lead can re-claim the first cross-project sequenced ticket', async () => {
    insertProject(h.server.runtime.db, 'ALT');
    const first = await item('First global budget');
    const second = await item('Second global budget', 'ALT');
    const key = 'budget:tool-list';
    const paths = ['server/tests/contract/token-budget.test.ts'];
    await declare(first, [{ part: key, change: 'change' }], [{ key, paths }]);
    await declare(second, [{ part: key, change: 'change' }], [{ key, paths }]);
    ownerReady(h.server.runtime, first, second);
    const run_id = expectOk(await h.call('claim_lead', { id: first }, h.a)).structured
      .run_id as string;
    h.server.clock.advance(1000);
    expect((await h.call('claim_lead', { id: second }, h.b)).isError).toBe(true);
    expectOk(await h.call('release_lead', { id: first, run_id, reason: 'Handing over.' }, h.a));
    expectOk(await h.call('claim_lead', { id: first }, h.b));
    expect(
      sql().prepare("SELECT state, reason FROM part_overlaps WHERE state <> 'resolved'").get(),
    ).toMatchObject({ state: 'sequenced' });
  });

  it('a Docket cross-project internal sequence permits claim after its linked main merge', async () => {
    insertProject(h.server.runtime.db, 'ALT');
    const first = await item('First global merge');
    const second = await item('Second global merge', 'ALT');
    const key = 'budget:tool-list';
    const paths = ['server/tests/contract/token-budget.test.ts'];
    await declare(first, [{ part: key, change: 'change' }], [{ key, paths }]);
    await declare(second, [{ part: key, change: 'change' }], [{ key, paths }]);
    ownerReady(h.server.runtime, first, second);
    expectOk(await h.call('claim_lead', { id: first }, h.a));
    h.server.clock.advance(1000);
    expect((await h.call('claim_lead', { id: second }, h.b)).isError).toBe(true);
    const overlap = sql()
      .prepare(
        "SELECT state, decided_by, link_id, evidence FROM part_overlaps WHERE state = 'sequenced'",
      )
      .get() as { state: string; decided_by: string; link_id: string | null; evidence: string };
    expect(overlap).toMatchObject({ state: 'sequenced', decided_by: 'docket', link_id: null });
    expect(JSON.parse(overlap.evidence)).toMatchObject({ internal_wait: true });
    const now = h.server.runtime.clock().toISOString();
    seedFreshGithubSource(h.server.runtime.db, now);
    sql()
      .prepare(
        `INSERT INTO github_prs (id, repo, number, title, head_branch, state, draft, ci,
           merged_sha, base_branch, default_branch, merged_at, opened_at, remote_updated_at,
           created_at, updated_at)
         VALUES ('example/repo#409', 'example/repo', 409, 'Global merge', 'global', 'merged', 0,
           'passed', ?, 'main', 'main', ?, ?, ?, ?, ?)`,
      )
      .run('a'.repeat(40), now, now, now, now, now);
    sql()
      .prepare(
        `INSERT INTO github_pr_links (id, pr_id, item_id, kind, created_at, updated_at)
         VALUES ('global-merge-link', 'example/repo#409', ?, 'primary', ?, ?)`,
      )
      .run(first, now, now);
    expect(new BlockIndex(h.server.runtime.db, second, now).state(second, now).blocked).toBe(false);
    expectOk(await h.call('claim_lead', { id: second }, h.b));
  });

  it('unlinking a same-epic Docket sequence does not recreate a hidden wait', async () => {
    const first = await item('First linked sequence');
    const second = await item('Second linked sequence');
    const key = 'budget:tool-list';
    await declare(first, [{ part: key, change: 'change' }], [{ key, paths: ['budget.ts'] }]);
    await declare(second, [{ part: key, change: 'change' }]);
    ownerReady(h.server.runtime, first, second);
    expectOk(await h.call('claim_lead', { id: first }, h.a));
    h.server.clock.advance(1000);
    expect((await h.call('claim_lead', { id: second }, h.b)).isError).toBe(true);
    const row = sql()
      .prepare("SELECT link_id FROM part_overlaps WHERE state = 'sequenced'")
      .get() as { link_id: string };
    expect(row.link_id).toBeTruthy();
    expectOk(await h.call('unlink_items', { link_id: row.link_id }));
    expect(new BlockIndex(h.server.runtime.db, second).state(second).blocked_by).toEqual([]);
  });

  it('does not turn a legacy null-link sequence row into a hidden wait', async () => {
    const first = await item('First legacy sequence');
    const second = await item('Second legacy sequence');
    const key = 'budget:tool-list';
    await declare(first, [{ part: key, change: 'change' }], [{ key, paths: ['budget.ts'] }]);
    await declare(second, [{ part: key, change: 'change' }]);
    ownerReady(h.server.runtime, first, second);
    expectOk(await h.call('claim_lead', { id: first }, h.a));
    h.server.clock.advance(1000);
    expect((await h.call('claim_lead', { id: second }, h.b)).isError).toBe(true);
    const row = sql()
      .prepare("SELECT link_id FROM part_overlaps WHERE state = 'sequenced'")
      .get() as { link_id: string };
    sql().prepare('DELETE FROM links WHERE id = ?').run(row.link_id);
    expect(new BlockIndex(h.server.runtime.db, second).state(second).blocked_by).toEqual([]);
  });

  it('keeps a linkless sequence while the first item is done without merged PR proof', async () => {
    insertProject(h.server.runtime.db, 'ALT');
    const first = await item('First unmerged budget');
    const second = await item('Second unmerged budget', 'ALT');
    const key = 'budget:tool-list';
    const paths = ['budget.ts'];
    await declare(first, [{ part: key, change: 'change' }], [{ key, paths }]);
    await declare(second, [{ part: key, change: 'change' }], [{ key, paths }]);
    ownerReady(h.server.runtime, first, second);
    expectOk(await h.call('claim_lead', { id: first }, h.a));
    h.server.clock.advance(1000);
    expect((await h.call('claim_lead', { id: second }, h.b)).isError).toBe(true);
    sql().prepare("UPDATE items SET status = 'done' WHERE id = ?").run(first);
    await declare(second, [{ part: key, change: 'change' }]);
    expect(new BlockIndex(h.server.runtime.db, second).state(second).blocked_by).toEqual([first]);
  });

  it('owner sequence across epics creates an internal wait without a link', async () => {
    const first = await item('First owner sequence');
    const second = await item('Second owner sequence');
    const key = 'budget:tool-list';
    await declare(first, [{ part: key, change: 'change' }], [{ key, paths: ['budget.ts'] }]);
    expectOk(await h.call('declare_shared_changes', { id: second, none: true }));
    ownerReady(h.server.runtime, first, second);
    expectOk(await h.call('claim_lead', { id: first }, h.a));
    h.server.clock.advance(1000);
    expectOk(await h.call('claim_lead', { id: second }, h.b));
    const epicA = await item('Epic A');
    const epicB = await item('Epic B');
    sql().prepare('UPDATE items SET epic_id = ? WHERE id = ?').run(epicA, first);
    sql().prepare('UPDATE items SET epic_id = ? WHERE id = ?').run(epicB, second);
    expectOk(
      await h.call(
        'declare_shared_changes',
        {
          id: second,
          changes: [{ part: key, change: 'change', disputed: true }],
        },
        h.b,
      ),
    );
    const row = sql().prepare("SELECT id FROM part_overlaps WHERE state = 'open'").get() as {
      id: string;
    };
    expect(
      (await ownerPost(`/api/overlaps/${row.id}/decide`, { decision: 'sequence' })).status,
    ).toBe(200);
    expect(new BlockIndex(h.server.runtime.db, second).state(second).blocked_by).toEqual([first]);
    expect(sql().prepare('SELECT link_id FROM part_overlaps WHERE id = ?').get(row.id)).toEqual({
      link_id: null,
    });
  });

  it('submit_packet flags an undeclared registered file while a typed sibling declaration covers its file', async () => {
    const registry = await item('Registry owner');
    await declare(
      registry,
      [{ part: AGENT_KEY, change: 'change' }],
      [{ key: AGENT_KEY, paths: [AGENT_PATH] }],
    );
    const id = await item('Packet handoff');
    expectOk(await h.call('declare_shared_changes', { id, none: true }));
    ownerReady(h.server.runtime, id);
    const run_id = expectOk(await h.call('claim_lead', { id })).structured.run_id as string;
    expectOk(await h.call('declare_human_review', { id, items: ['Judge the work.'], run_id }));
    expectOk(await h.call('report_commit', { id, run_id, sha: 'abc1234', branch: 'test/packet' }));
    const packet = expectOk(
      await h.call('submit_packet', {
        id,
        run_id,
        built_from_commit: 'abc1234',
        estimate: '5 min',
        how: ['Verify target: http://127.0.0.1:7421.', 'Judge the work.'],
        checked: [],
        changed_files: [AGENT_PATH],
        branch: 'test/packet',
      }),
    );
    expect(packet.structured.item).toMatchObject({ status: 'review' });
    expect(
      sql()
        .prepare('SELECT part_key, declared_by FROM item_shared_changes WHERE item_id = ?')
        .all(id),
    ).toEqual([{ part_key: AGENT_KEY, declared_by: 'docket' }]);
    const after = (
      (await context(id)).structured.context as {
        shared: { knock_on_check: Record<string, unknown> };
      }
    ).shared;
    expect(after.knock_on_check).toMatchObject({ state: 'missing' }); // K2 needs its skill budget.
  });
});
