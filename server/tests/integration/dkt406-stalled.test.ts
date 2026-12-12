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
      project: 'TST', type, title, priority: 2, status: 'planning',
      acceptance: ['The fixture is complete'], ...(epic ? { epic } : {}),
    }),
  );
  declareNone(d, id);
  forceStatus(d, id, 'ready');
  return id;
}

function blocks(from: string, to: string) {
  const now = d.clock.now().toISOString();
  d.sql.prepare(`INSERT INTO links (id,from_id,to_id,type,created_by,created_at,updated_at)
    VALUES (?,?,?,'blocks','fixture',?,?)`).run(`lnk_${from}_${to}`, from, to, now, now);
}

const stalled = (epic: string) => d.services.views.itemDetail(d.read(), { id: epic }).rollup?.stalled;

describe('DKT-406 stalled chains', () => {
  it('flags an unheld direct epic blocker and clears when its next step gets a run or an ask', () => {
    const first = item('First epic', 'Epic');
    const second = item('Second epic', 'Epic');
    blocks(first, second);
    expect(stalled(first)).toMatch(/^Stalled: holds up 1 epic; /);

    const worker = d.agent('codex', { label: 'fixture-worker' });
    d.write(worker, (w, s) => s.runs.claim(w, { id: first, agent_label: 'fixture-worker' }));
    expect(stalled(first)).toBeNull();
    d.sql.prepare("UPDATE runs SET state = 'finished' WHERE item_id = ?").run(first);
    const now = d.clock.now().toISOString();
    d.sql.prepare('INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)')
      .run('q_stalled', first, 'Which next step?', 'codex', now, now);
    expect(stalled(first)).toBeNull();
  });

  it('detects a derived ticket edge between open epics and ignores a cleared edge', () => {
    const first = item('First epic', 'Epic');
    const second = item('Second epic', 'Epic');
    const from = item('First ticket', 'Task', first);
    const to = item('Second ticket', 'Task', second);
    blocks(from, to);
    expect(stalled(first)).toMatch(/^Stalled: holds up 1 epic; /);
    forceStatus(d, from, 'done');
    expect(stalled(first)).toBeNull();
  });
});
