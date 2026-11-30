/**
 * DKT-67 through the MCP client (DKT-60 FR-109, FR-110; guardrails.md G2 test 11;
 * MCP_SPEC §5.17, §6): an `apply_batch` holding an `update_item` that drops a line
 * stored at Ready is refused as a whole with `acceptance_protected`, so the batch's
 * other operations aren't applied; a batch that only adds lines runs; and
 * `update_item move_acceptance` works through the tool.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const sql = () => h!.server.runtime.db.sqlite;
const version = (id: string) =>
  (sql().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }).version;
const lines = (id: string) =>
  (
    sql()
      .prepare('SELECT text FROM acceptance_criteria WHERE item_id = ? ORDER BY position, id')
      .all(id) as { text: string }[]
  ).map((r) => r.text);
const title = (id: string) =>
  (sql().prepare('SELECT title FROM items WHERE id = ?').get(id) as { title: string }).title;

/** Store an item's current lines as set at Ready (the snapshot itself is tested in integration). */
function readied(id: string, extra: string[] = []): string[] {
  const now = [...lines(id), ...extra];
  if (extra.length > 0) {
    const ins = sql().prepare(
      "INSERT INTO acceptance_criteria (id, item_id, position, text, created_at, updated_at) VALUES (?, ?, ?, ?, '2026-11-06T11:00:00.000Z', '2026-11-06T11:00:00.000Z')",
    );
    extra.forEach((text, i) =>
      ins.run(`ac_dkt67_${id}_${i}`, id, now.length - extra.length + i, text),
    );
  }
  sql()
    .prepare('UPDATE items SET ready_acceptance = ? WHERE id = ?')
    .run(JSON.stringify({ lines: now, by: 'owner', at: '2026-11-06T11:00:00.000Z' }), id);
  return now;
}

describe('apply_batch and lines set at Ready (guardrails G2 test 11)', () => {
  it('an update that drops a stored line refuses the whole batch', async () => {
    h = await startHarness();
    const kept = readied('RCP-17', ['First synthetic line', 'Second synthetic line']);
    const before = title('RCP-14');
    const err = expectToolError(
      await h.call('apply_batch', {
        operations: [
          {
            op: 'update_item',
            args: { id: 'RCP-14', expected_version: version('RCP-14'), title: 'Renamed in batch' },
          },
          {
            op: 'update_item',
            args: {
              id: 'RCP-17',
              expected_version: version('RCP-17'),
              acceptance: kept.filter((l) => l !== 'Second synthetic line'),
            },
          },
        ],
      }),
      'acceptance_protected',
    );
    expect(err.message).toContain('Nothing in this batch was applied. Operation 2: RCP-17');
    expect(err.message).toContain('"Second synthetic line" was set when it was readied');
    expect(err.details).toMatchObject({ missing: ['Second synthetic line'], operation: 2 });
    expect(title('RCP-14')).toBe(before);
    expect(lines('RCP-17')).toEqual(kept);
  });

  it('a batch that only adds or reorders lines runs', async () => {
    h = await startHarness();
    const kept = readied('RCP-17', ['First synthetic line']);
    const out = expectOk(
      await h.call('apply_batch', {
        operations: [
          {
            op: 'update_item',
            args: {
              id: 'RCP-17',
              expected_version: version('RCP-17'),
              acceptance: ['An added line', ...[...kept].reverse()],
            },
          },
        ],
      }),
    ).structured as { applied: number };
    expect(out.applied).toBe(1);
    expect(lines('RCP-17')).toHaveLength(kept.length + 1);
  });
});

describe('update_item move_acceptance through the tool (FR-110)', () => {
  it('moves the line and its snapshot', async () => {
    h = await startHarness();
    const kept = readied('RCP-17', ['A line for another ticket']);
    const n = kept.length;
    expectOk(
      await h.call('update_item', {
        id: 'RCP-17',
        expected_version: version('RCP-17'),
        move_acceptance: { lines: [n], to: 'RCP-16' },
      }),
    );
    expect(lines('RCP-17')).toEqual(kept.slice(0, -1));
    expect(lines('RCP-16').at(-1)).toBe('A line for another ticket');
    const stored = JSON.parse(
      (
        sql().prepare('SELECT ready_acceptance FROM items WHERE id = ?').get('RCP-16') as {
          ready_acceptance: string;
        }
      ).ready_acceptance,
    ) as { lines: string[] };
    expect(stored.lines).toContain('A line for another ticket');
  });
});
