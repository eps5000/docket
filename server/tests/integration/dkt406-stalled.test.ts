import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addProject, declareNone, forceStatus, startDomain, type Domain } from '../us1-helpers.js';
import { stalledEpics } from '../../src/domain/epic-rollup.js';
import {
  HANDLING_LIMIT_MS,
  PROBLEM_RESOLVERS,
  routeNeedsYou,
} from '../../src/domain/needs-you-routing.js';
import type { NeedsYouResponse } from '@docket/shared';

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

function blocks(from: string, to: string) {
  const now = d.clock.now().toISOString();
  d.sql
    .prepare(
      `INSERT INTO links (id,from_id,to_id,type,created_by,created_at,updated_at)
    VALUES (?,?,?,'blocks','fixture',?,?)`,
    )
    .run(`lnk_${from}_${to}`, from, to, now, now);
}

const stalled = (epic: string) =>
  stalledEpics(
    d.server.runtime.db,
    d.server.runtime.config,
    d.clock.now().toISOString(),
    [epic],
    undefined,
    new Map([[epic, { next_owner: 'producer', next_action: 'Finish the next step' } as never]]),
  ).get(epic) ?? null;

describe('DKT-406 stalled chains', () => {
  it('flags an unheld direct epic blocker and clears when its next step gets a run or an ask', () => {
    const first = item('First epic', 'Epic');
    const second = item('Second epic', 'Epic');
    blocks(first, second);
    expect(stalled(first)).toMatch(/^Stalled: holds up 1 epic; /);
    d.write({ kind: 'owner', client: null, label: null, session_id: null, run_id: null }, (w, s) =>
      s.projects.pause(w, { key: 'TST', reason: 'Fixture pause' }),
    );
    expect(stalled(first)).toBe('Stalled: holds up 1 epic; project paused');
    d.write({ kind: 'owner', client: null, label: null, session_id: null, run_id: null }, (w, s) =>
      s.projects.resume(w, { key: 'TST' }),
    );

    const worker = d.agent('codex', { label: 'fixture-worker' });
    d.write(worker, (w, s) => s.runs.claim(w, { id: first, agent_label: 'fixture-worker' }));
    expect(stalled(first)).toBeNull();
    d.sql.prepare("UPDATE runs SET state = 'finished' WHERE item_id = ?").run(first);
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      )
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

  it('treats an owner-held release step as stalled only until its ask exists', () => {
    const first = item('First epic', 'Epic');
    const second = item('Second epic', 'Epic');
    blocks(first, second);
    const flags = (owner_step?: unknown) =>
      stalledEpics(
        d.server.runtime.db,
        d.server.runtime.config,
        d.clock.now().toISOString(),
        [first],
        undefined,
        new Map([
          [
            first,
            {
              phase: 'release',
              next_owner: 'owner',
              next_action: 'Production smoke',
              owner_step,
            } as never,
          ],
        ]),
      ).get(first) ?? null;
    expect(flags()).toContain('nobody has asked you');
    expect(flags({ kind: 'release_review' })).toBeNull();
  });

  it('routes the problem to the producer or coordinator without an owner action or badge', () => {
    const epic = item('First epic', 'Epic');
    const now = d.clock.now().toISOString();
    const view: NeedsYouResponse = {
      for_you_now: [],
      deferred: [],
      planning_queue: [],
      agent_counts: {},
      problems: [
        {
          kind: 'stalled_chain',
          id: `stalled_chain:${epic}`,
          item_id: epic,
          title: 'First epic',
          reason: 'Stalled: holds up 1 epic; waiting on work',
          related: [],
          link_id: null,
          run_id: null,
          resource_ids: [],
          observed_at: now,
        },
      ],
    };
    expect(PROBLEM_RESOLVERS.stalled_chain[0]).toBe('producer');
    expect(HANDLING_LIMIT_MS.stalled_chain).toBe(4 * 60 * 60_000);
    const none = routeNeedsYou(view, d.server.runtime.db, 'TST', now);
    expect(none.owner_actions).toEqual([]);
    expect(none.handled_by_others).toEqual([
      expect.objectContaining({ kind: 'stalled_chain', resolver: 'coordinator' }),
    ]);
    d.sql.prepare('UPDATE items SET producer = ? WHERE id = ?').run('fixture-producer', epic);
    const assigned = routeNeedsYou(view, d.server.runtime.db, 'TST', now);
    expect(assigned.owner_actions).toEqual([]);
    expect(assigned.handled_by_others).toEqual([
      expect.objectContaining({ kind: 'stalled_chain', resolver: 'producer' }),
    ]);
  });

  it('keeps a stalled chain out of legacy problem arrays while retaining the handled signal', async () => {
    await d.cleanup();
    d = startDomain({ seed: true });
    const first = 'RCP-1';
    const second = 'DOC-10';
    blocks(first, second);
    d.sql.prepare('UPDATE items SET producer = ? WHERE id = ?').run('fixture-producer', first);
    const members = "item_id IN (SELECT id FROM items WHERE id = 'RCP-1' OR epic_id = 'RCP-1')";
    d.sql.prepare(`UPDATE runs SET state = 'finished' WHERE ${members}`).run();
    d.sql.prepare(`UPDATE packets SET state = 'withdrawn' WHERE ${members}`).run();
    d.sql
      .prepare(`UPDATE questions SET withdrawn_at = ? WHERE ${members} AND answered_at IS NULL`)
      .run(d.clock.now().toISOString());

    const workResponse = await d.server.request('/api/work?scope=RCP&level=epics');
    expect(workResponse.status).toBe(200);
    const work = (await workResponse.json()) as {
      epics: { id: string; rollup?: { stalled?: string | null } }[];
    };
    expect(work.epics.find((epic) => epic.id === first)?.rollup?.stalled).toMatch(/^Stalled:/);

    const needsResponse = await d.server.request('/api/needs-you?scope=RCP');
    expect(needsResponse.status).toBe(200);
    const needs = (await needsResponse.json()) as NeedsYouResponse;
    expect(needs.handled_by_others).toContainEqual(
      expect.objectContaining({ kind: 'stalled_chain', resolver: 'producer' }),
    );
    expect(needs.owner_actions).not.toContainEqual(
      expect.objectContaining({ kind: 'stalled_chain' }),
    );
    for (const rows of [needs.problems, needs.agent_problems ?? [], needs.acknowledged ?? []]) {
      expect(rows.some((problem) => problem.kind === 'stalled_chain')).toBe(false);
    }

    d.clock.advance(HANDLING_LIMIT_MS.stalled_chain + 60_000);
    const agedResponse = await d.server.request('/api/needs-you?scope=RCP');
    expect(agedResponse.status).toBe(200);
    const aged = (await agedResponse.json()) as NeedsYouResponse;
    expect(aged.handled_by_others).toContainEqual(
      expect.objectContaining({ kind: 'stalled_chain', resolver: 'coordinator', escalated: true }),
    );
    expect(aged.problems.some((problem) => problem.kind === 'stalled_chain')).toBe(false);
    expect(aged.agent_problems?.some((problem) => problem.kind === 'stalled_chain')).toBe(false);

    const detailResponse = await d.server.request(`/api/items/${first}`);
    expect(detailResponse.status).toBe(200);
    const detail = (await detailResponse.json()) as {
      rollup?: { stalled?: string | null };
      problems?: { kind: string }[];
    };
    expect(detail.rollup?.stalled).toMatch(/^Stalled:/);
    expect(detail.problems?.some((problem) => problem.kind === 'stalled_chain')).toBe(false);
  });
});
