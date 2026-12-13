import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startDomain, type Domain } from '../us1-helpers.js';
import { pageWorkflowStates } from '../../src/domain/workflow/page-states.js';

vi.mock('../../src/domain/workflow/page-states.js', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('../../src/domain/workflow/page-states.js')>();
  return { ...original, pageWorkflowStates: vi.fn(original.pageWorkflowStates) };
});

let d: Domain;
beforeEach(() => {
  d = startDomain({ seed: true });
});
afterEach(() => {
  vi.mocked(pageWorkflowStates).mockClear();
  return d.cleanup();
});

describe('DKT-478 Needs you stalled evaluations', () => {
  it('evaluates a blocking epic once per read and reuses the stalled set until an event', () => {
    const first = 'RCP-1';
    d.sql.prepare('UPDATE items SET producer = ? WHERE id = ?').run('fixture-producer', first);
    d.sql
      .prepare(
        "DELETE FROM links WHERE type = 'blocks' AND from_id IN (SELECT id FROM items WHERE id = 'RCP-1' OR epic_id = 'RCP-1')",
      )
      .run();
    d.sql
      .prepare(
        "DELETE FROM links WHERE type = 'blocks' AND to_id IN (SELECT id FROM items WHERE id = 'RCP-1' OR epic_id = 'RCP-1')",
      )
      .run();
    d.sql
      .prepare(
        "UPDATE runs SET state = 'finished' WHERE item_id IN (SELECT id FROM items WHERE id = 'RCP-1' OR epic_id = 'RCP-1')",
      )
      .run();
    d.sql
      .prepare(
        "UPDATE packets SET state = 'withdrawn' WHERE item_id IN (SELECT id FROM items WHERE id = 'RCP-1' OR epic_id = 'RCP-1')",
      )
      .run();
    d.sql
      .prepare(
        "UPDATE questions SET withdrawn_at = ? WHERE item_id IN (SELECT id FROM items WHERE id = 'RCP-1' OR epic_id = 'RCP-1') AND answered_at IS NULL",
      )
      .run(d.clock.now().toISOString());
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        `INSERT INTO links (id,from_id,to_id,type,created_by,created_at,updated_at)
         VALUES (?,?,?,'blocks','fixture',?,?)`,
      )
      .run('lnk_stalled_evaluation', first, 'DOC-10', now, now);

    const readsOfFirst = () =>
      vi
        .mocked(pageWorkflowStates)
        .mock.calls.flatMap(([, ids]) => ids)
        .filter((id) => id === first).length;
    const read = () => d.services.views.needsYou(d.read(), { scope: 'RCP' });

    const firstRead = read();
    expect(firstRead.handled_by_others).toContainEqual(
      expect.objectContaining({ kind: 'stalled_chain', item_id: first }),
    );
    expect(readsOfFirst()).toBe(1);

    vi.mocked(pageWorkflowStates).mockClear();
    const secondRead = read();
    expect(secondRead.handled_by_others).toContainEqual(
      expect.objectContaining({ kind: 'stalled_chain', item_id: first }),
    );
    expect(readsOfFirst()).toBe(0);
  });
});
