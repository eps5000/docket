import { afterEach, beforeEach, expect, it } from 'vitest';
import { applyTransitions } from '../../src/domain/workflow/transitions.js';
import { SYSTEM_ACTOR } from '../../src/domain/write.js';
import { sweepOnce } from '../../src/jobs/sweeper.js';
import { seedFreshGithubSource } from '../contract/fresh-github-source.js';
import { addProject, forceStatus, startDomain, type Domain } from '../us1-helpers.js';

const left = [{ text: 'Verify the export', why: 'Waiting for staging', needs: 'Stage the build' }];
let d: Domain;
let id: string;
let run_id: string;
const producer = () => d.agent('codex', { label: 'producer' });
const worker = () => d.agent('codex', { label: 'worker', session_id: 'worker-session', run_id });
const create = () =>
  d.write(producer(), (w, s) =>
    s.items.create(w, {
      project: 'RCP',
      type: 'Implementation',
      title: 'Export',
      status: 'planning',
      priority: 2,
      acceptance: [left[0]!.text],
    }),
  ).id;
beforeEach(() => {
  d = startDomain({ seed: false });
  addProject(d, 'RCP');
  seedFreshGithubSource(d.server.runtime.db, d.clock.now().toISOString());
  id = create();
  forceStatus(d, id, 'ready');
  d.sql
    .prepare('UPDATE items SET ready_acceptance = ? WHERE id = ?')
    .run(
      JSON.stringify({ lines: [left[0]!.text], by: 'producer', at: d.clock.now().toISOString() }),
      id,
    );
  run_id = d.write({ ...worker(), run_id: null }, (w, s) =>
    s.runs.claim(w, { id, agent_label: 'worker', producer: 'producer' }),
  ).run_id;
  d.write(worker(), (w, s) =>
    s.checklist.setChecks(w, {
      id,
      run_id,
      mode: 'patch',
      checks: [
        { provenance: 'agent', text: left[0]!.text, state: 'pass', evidence: 'Build passed' },
      ],
    }),
  );
});
afterEach(() => d.cleanup());
const park = (outcome: 'complete' | 'partial') =>
  d.write(worker(), (w, s) =>
    s.runs.park(w, {
      run_id,
      reason: 'Waiting for merge',
      waiting_on: {},
      exit: outcome === 'partial' ? { outcome, left } : { outcome },
    }),
  );
const merge = () =>
  d.write(worker(), (w, s) =>
    s.evidence.linkArtifact(w, { id, run_id, kind: 'pr', label: 'PR #1: build', state: 'merged' }),
  );
const status = () => d.row<{ status: string }>('SELECT status FROM items WHERE id = ?', id).status;
const run = () =>
  d.row<{ state: string; summary: string; exit_report: string }>(
    'SELECT state, summary, exit_report FROM runs WHERE id = ?',
    run_id,
  );
const reconcile = () =>
  d.server.runtime.write.run({ actor: SYSTEM_ACTOR, operation: 'test.reconcile', args: {} }, (w) =>
    applyTransitions(w, [id], { reconcile_reason: 'periodic' }, w.now, d.server.runtime.config),
  );
const notices = () =>
  d
    .rows<{ seq: number; data: string }>(
      "SELECT seq,data FROM events WHERE item_id = ? AND type = 'run.finished_partly'",
      id,
    )
    .map((e) => ({ seq: e.seq, data: JSON.parse(e.data) as unknown }));

it('holds automatic Done across a note and repeated reconciliation, with one producer notice per exit', () => {
  park('partial');
  d.write(producer(), (w, s) => s.evidence.addNote(w, { id, text: 'I saw the export check.' }));
  merge();
  reconcile();
  expect(status()).not.toBe('done');
  expect(run().state).toBe('parked');
  const { seq } = JSON.parse(run().exit_report) as { seq: number };
  const expected = [
    {
      seq,
      data: expect.objectContaining({
        run_id,
        producer: 'producer',
        left: [{ ...left[0], item: null }],
      }),
    },
  ];
  expect(notices()).toEqual(expected);
  reconcile();
  expect(status()).not.toBe('done');
  expect(notices()).toEqual(expected);
});
it('closes after a link settles the outstanding exit', () => {
  park('partial');
  merge();
  expect(status()).not.toBe('done');
  const to = create();
  d.write(producer(), (w, s) =>
    s.links.link(w, { from: id, to, type: 'relates', reason: 'Verify export here' }),
  );
  reconcile();
  expect(status()).toBe('done');
  expect(run().state).toBe('finished');
  expect(notices()).toHaveLength(1);
});
it('closes normally after a complete exit', () => {
  park('complete');
  merge();
  expect(status()).toBe('done');
  expect(run().state).toBe('finished');
  expect(notices()).toEqual([]);
});
it.each(['merge', 'sweep'])(
  'ends the claim on %s and identifies the missing worker report',
  (path) => {
    if (path === 'merge') merge();
    else {
      forceStatus(d, id, 'done');
      sweepOnce(d.server.runtime);
    }
    expect(status()).toBe('done');
    expect(run()).toMatchObject({
      state: 'finished',
      summary: `Docket ended the run because ${id} is done. Worker must call finish_run.`,
    });
  },
);
it('accepts a late worker report for a run ended under the old wording', () => {
  merge();
  d.sql
    .prepare('UPDATE runs SET summary = ? WHERE id = ?')
    .run(`Ended: ${id} is done; Docket ended its run`, run_id);
  d.write(worker(), (w, s) =>
    s.runs.finish(w, {
      run_id,
      result: 'finished',
      summary: 'Export verified',
      exit: { outcome: 'complete' },
    }),
  );
  expect(run().summary).toBe('Export verified');
});
