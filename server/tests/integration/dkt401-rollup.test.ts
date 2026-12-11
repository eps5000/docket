import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addProject, declareNone, forceStatus, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
beforeEach(() => {
  d = startDomain({ seed: false });
  addProject(d, 'TST');
});
afterEach(() => d.cleanup());

function item(title: string, type: 'Epic' | 'Task' = 'Task', epic?: string) {
  const actor = d.agent('codex', { label: 'fixture-producer' });
  const { id } = d.write(actor, (w, s) =>
    s.items.create(w, {
      project: 'TST',
      type,
      title,
      priority: 2,
      status: 'planning',
      acceptance: ['The fixture is complete'],
      ...(epic ? { epic } : {}),
    }),
  );
  declareNone(d, id);
  forceStatus(d, id, 'ready');
  return id;
}

describe('DKT-401 epic roll-up', () => {
  it('includes every open child owner ask and names its ticket', () => {
    const epic = item('Owner overview', 'Epic');
    const first = item('First child', 'Task', epic);
    const second = item('Second child', 'Task', epic);
    const now = d.clock.now().toISOString();
    const insert = d.sql.prepare(
      'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    );
    insert.run('q_rollup_1', first, 'Choose the first route?', 'codex', now, now);
    insert.run('q_rollup_2', second, 'Choose the second route?', 'codex', now, now);

    const detail = d.services.views.itemDetail(d.read(), { id: epic });
    expect(
      detail.rollup?.rows.filter((row) => row.kind === 'question').map((row) => row.item_id),
    ).toEqual([first, second]);
  });
});
