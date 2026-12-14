import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addProject, declareNone, forceStatus, startDomain, type Domain } from '../us1-helpers.js';
import { epicEdges } from '../../src/domain/epic-edges.js';
import { ownerStepAction } from '../../src/domain/epic-rollup.js';
import { BlockIndex } from '../../src/domain/model.js';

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
  it.each(['Stone', 'Moss'] as const)(
    '%s open points belong to the owner only in Planning',
    (name) => {
      const parent = item(`${name} epic`, 'Epic');
      const child = item(`${name} child`, 'Task', parent);
      const loose = item(`${name} loose`, 'Task');
      const raw = JSON.stringify({
        gaps: [{ gap: `${name} point`, settled: null, approved: null }],
        approved: null,
      });
      for (const id of [child, loose])
        d.sql.prepare('UPDATE items SET known_gaps = ? WHERE id = ?').run(raw, id);
      const needsBefore = d.services.views.needsYou(d.read(), { scope: 'TST' });
      for (const status of ['planning', 'ready', 'progress', 'review', 'done'] as const) {
        for (const id of [child, loose]) forceStatus(d, id, status);
        const expected = status === 'planning' ? 1 : 0;
        expect(d.services.views.itemDetail(d.read(), { id: parent }).rollup?.counts.known_gap).toBe(
          expected,
        );
        expect(d.services.views.noEpic(d.read(), { key: 'TST' }).rollup.counts.known_gap).toBe(
          expected,
        );
        expect(d.services.views.needsYou(d.read(), { scope: 'TST' }).for_you_now).toEqual(
          needsBefore.for_you_now,
        );
      }
    },
  );
  it('uses the ticket action for each owner step, without inventing a Checklist action', () => {
    expect(ownerStepAction('TST-1', 'release_review', true)).toEqual({
      label: 'Open packet',
      href: '/review/TST-1',
    });
    expect(ownerStepAction('TST-1', 'release_review', false)).toEqual({
      label: 'View ticket',
      href: '/items/TST-1',
    });
    expect(ownerStepAction('TST-1', 'owner_decision', false)).toEqual({
      label: 'View ticket',
      href: '/items/TST-1',
    });
    expect(ownerStepAction('TST-1', 'host_install', false)).toEqual({
      label: 'View ticket',
      href: '/items/TST-1',
    });
    expect(ownerStepAction('TST-1', 'epic_ready', false)).toEqual({
      label: 'Move to Ready',
      href: '/items/TST-1',
    });
  });

  it('includes every open child owner ask and names its ticket', () => {
    const epic = item('Owner overview', 'Epic');
    const first = item('First child', 'Task', epic);
    const second = item('Second child', 'Task', epic);
    const loose = item('Loose ticket');
    const now = d.clock.now().toISOString();
    const insert = d.sql.prepare(
      'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    );
    insert.run('q_rollup_1', first, 'Choose the first route?', 'codex', now, now);
    insert.run('q_rollup_2', second, 'Choose the second route?', 'codex', now, now);
    insert.run('q_rollup_loose', loose, 'Choose the loose route?', 'codex', now, now);

    const detail = d.services.views.itemDetail(d.read(), { id: epic });
    expect(
      detail.rollup?.rows.filter((row) => row.kind === 'question').map((row) => row.item_id),
    ).toEqual([first, second]);
    expect(d.services.views.itemDetail(d.read(), { id: first }).item.epic).toBe(epic);
    expect(d.services.views.itemDetail(d.read(), { id: first }).rollup).toBeUndefined();
    const noEpic = d.services.views.noEpic(d.read(), { key: 'TST' });
    expect(
      noEpic.rollup.rows.filter((row) => row.kind === 'question').map((row) => row.item_id),
    ).toEqual([loose]);
  });

  it('folds all seven ticket signals and one cross-epic pair without stored epic data', () => {
    const epic = item('Overview', 'Epic');
    const otherEpic = item('Other work', 'Epic');
    const ask = item('Question ticket', 'Task', epic);
    const packet = item('Packet ticket', 'Task', epic);
    const gap = item('Gap ticket', 'Task', epic);
    forceStatus(d, gap, 'planning');
    const step = item('Coming step ticket', 'Task', epic);
    const stale = item('Stale lead ticket', 'Task', epic);
    const blocked = item('Blocked ticket', 'Task', epic);
    const partial = item('Partial exit ticket', 'Task', epic);
    const outside = item('Outside ticket', 'Task', otherEpic);
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      )
      .run('q_rollup_all', ask, 'Which route?', 'codex', now, now);
    d.sql
      .prepare(
        `INSERT INTO packets (id,item_id,round,content_hash,created_by,state,created_at,updated_at)
      VALUES (?,?,?,?,?,'open',?,?)`,
      )
      .run('pkt_rollup', packet, 1, 'hash', 'codex', now, now);
    d.sql.prepare('UPDATE items SET known_gaps = ? WHERE id = ?').run(
      JSON.stringify({
        gaps: [{ gap: 'Needs owner approval', settled: null, approved: null }],
        approved: null,
      }),
      gap,
    );
    d.sql.prepare('UPDATE items SET owner_steps = ? WHERE id = ?').run(
      JSON.stringify([
        {
          kind: 'owner_decision',
          target: 'future-choice',
          text: 'Choose the later route.',
          source: 'declared',
        },
      ]),
      step,
    );
    d.sql
      .prepare(
        `INSERT INTO links (id,from_id,to_id,type,created_by,created_at,updated_at)
      VALUES (?,?,?,'blocks','fixture',?,?)`,
      )
      .run('lnk_rollup', outside, blocked, now, now);
    d.sql
      .prepare(
        `INSERT INTO links (id,from_id,to_id,type,created_by,created_at,updated_at)
      VALUES (?,?,?,'blocks','fixture',?,?)`,
      )
      .run('lnk_epic_direct', epic, otherEpic, now, now);
    const worker = d.agent('codex', { label: 'fixture-worker' });
    const staleRun = d.write(worker, (w, s) =>
      s.runs.claim(w, { id: stale, agent_label: 'fixture-worker' }),
    ).run_id;
    d.sql
      .prepare('UPDATE runs SET last_signal_at = ?, lease_expires_at = ? WHERE id = ?')
      .run('2020-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z', staleRun);
    const partialRun = d.write(worker, (w, s) =>
      s.runs.claim(w, { id: partial, agent_label: 'fixture-worker' }),
    ).run_id;
    d.write({ ...worker, run_id: partialRun }, (w, s) =>
      s.runs.finish(w, {
        run_id: partialRun,
        result: 'finished',
        summary: 'Stopped with one item left',
        exit: {
          outcome: 'partial',
          left: [{ text: 'Confirm export', why: 'Needs live data', needs: 'Producer action' }],
        },
      }),
    );
    d.clock.advance(2 * 60 * 60 * 1000);

    const detail = d.services.views.itemDetail(d.read(), { id: epic });
    expect(new Set(detail.rollup?.rows.map((row) => row.kind))).toEqual(
      new Set([
        'question',
        'packet',
        'known_gap',
        'owner_step',
        'problem',
        'outside_blocker',
        'partial_exit',
      ]),
    );
    expect(
      detail.rollup?.rows.every((row) => row.item_id && row.item_title && row.action_href),
    ).toBe(true);
    expect(detail.rollup?.rows.find((row) => row.kind === 'problem')).toMatchObject({
      item_id: stale,
      resolver: 'producer',
    });
    expect(detail.rollup?.rows.find((row) => row.kind === 'owner_step')).toMatchObject({
      item_id: step,
      when: 'coming',
      action_label: 'View ticket',
      action_href: `/items/${step}`,
    });
    expect(epicEdges(d.server.runtime.db, { epic })).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          from: epic,
          to: otherEpic,
          derived: false,
          cleared: false,
          ticket_pairs: [],
        }),
        expect.objectContaining({
          from: otherEpic,
          to: epic,
          derived: true,
          cleared: false,
          ticket_pairs: [expect.objectContaining({ from: outside, to: blocked })],
        }),
      ]),
    );
    const scoped = epicEdges(
      d.server.runtime.db,
      {},
      {
        targetEpics: [epic],
        index: new BlockIndex(d.server.runtime.db),
      },
    );
    expect(scoped).toEqual([
      expect.objectContaining({
        from: otherEpic,
        to: epic,
        derived: true,
        ticket_pairs: [expect.objectContaining({ from: outside, to: blocked })],
      }),
    ]);
    d.write(d.agent('codex', { label: 'fixture-producer' }), (w, s) =>
      s.evidence.addNote(w, { id: partial, text: 'Handled the remaining export.' }),
    );
    const settled = d.services.views.itemDetail(d.read(), { id: epic });
    expect(settled.rollup?.rows.some((row) => row.kind === 'partial_exit')).toBe(false);
  });
});
