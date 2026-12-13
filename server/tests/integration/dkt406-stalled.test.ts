import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
  d.services.views.itemDetail(d.read(), { id: epic }).rollup?.stalled ?? null;

async function seededStall(edge: 'direct' | 'derived') {
  await d.cleanup();
  d = startDomain({ seed: true });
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
  const members = "item_id IN (SELECT id FROM items WHERE id = 'RCP-1' OR epic_id = 'RCP-1')";
  d.sql.prepare(`UPDATE runs SET state = 'finished' WHERE ${members}`).run();
  d.sql.prepare(`UPDATE packets SET state = 'withdrawn' WHERE ${members}`).run();
  d.sql
    .prepare(`UPDATE questions SET withdrawn_at = ? WHERE ${members} AND answered_at IS NULL`)
    .run(d.clock.now().toISOString());
  if (edge === 'direct') blocks(first, 'DOC-10');
  else blocks('RCP-14', 'DOC-4');
  return first;
}

async function handledStall(epic: string) {
  const response = await d.server.request('/api/needs-you?scope=RCP');
  expect(response.status).toBe(200);
  const needs = (await response.json()) as NeedsYouResponse;
  return needs.handled_by_others?.find(
    (row) => row.kind === 'stalled_chain' && row.item_id === epic,
  );
}

function transitionEvent(id: string, type: string, data: Record<string, unknown> = {}) {
  const item = d.sql.prepare('SELECT project_key FROM items WHERE id = ?').get(id) as {
    project_key: string;
  };
  d.sql
    .prepare(
      `INSERT INTO events (at,actor_kind,project_key,item_id,type,summary,data,mutation_id)
       VALUES (?,'system',?,?,?,?,?,?)`,
    )
    .run(
      d.clock.now().toISOString(),
      item.project_key,
      id,
      type,
      `${type} on ${id}`,
      JSON.stringify(data),
      `fixture-${type}-${id}-${d.clock.now().getTime()}`,
    );
}

function statusTransition(id: string, oldStatus: string, newStatus: string) {
  forceStatus(d, id, newStatus);
  transitionEvent(id, 'item.status_changed', { status: { old: oldStatus, new: newStatus } });
}

describe('DKT-406 stalled chains', () => {
  it('does not stall an unheld blocker with a current owner step or a child owner question (DKT-473)', () => {
    const first = item('Owner-held blocker', 'Epic');
    const child = item('Child ticket', 'Task', first);
    blocks(first, item('Waiting epic', 'Epic'));
    const now = d.clock.now().toISOString();
    const ownerStep = {
      kind: 'release_review',
      target: 'production_smoke',
      text: 'Accept the production release.',
      source: 'declared',
    };
    d.sql
      .prepare('UPDATE items SET owner_steps = ? WHERE id = ?')
      .run(JSON.stringify([ownerStep]), first);
    const flags = (currentOwnerStep?: typeof ownerStep) =>
      stalledEpics(
        d.server.runtime.db,
        d.server.runtime.config,
        now,
        [first],
        undefined,
        new Map([
          [
            first,
            {
              phase: 'release',
              next_owner: 'producer',
              next_action: 'Production smoke',
              owner_step: currentOwnerStep,
            } as never,
          ],
        ]),
      ).get(first) ?? null;

    expect(flags(ownerStep)).toBeNull();
    d.sql
      .prepare(
        'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      )
      .run('q_child_owner_step', child, 'Release now?', 'fixture', now, now);
    expect(flags()).toBeNull();
    d.sql
      .prepare('UPDATE questions SET withdrawn_at = ? WHERE id = ?')
      .run(now, 'q_child_owner_step');
    expect(flags()).toMatch(/^Stalled: holds up 1 epic; /);
  });

  it.each(['direct', 'derived'] as const)(
    'flags only the unblocked end of a %s three-epic chain',
    (edge) => {
      const first = item('First epic', 'Epic');
      const middle = item('Middle epic', 'Epic');
      const last = item('Last epic', 'Epic');
      let firstTicket: string | undefined;
      if (edge === 'direct') {
        blocks(first, middle);
        blocks(middle, last);
      } else {
        const sourceTicket = item('Chain ticket 1', 'Task', first);
        const middleTicket = item('Chain ticket 2', 'Task', middle);
        const lastTicket = item('Chain ticket 3', 'Task', last);
        firstTicket = sourceTicket;
        blocks(sourceTicket, middleTicket);
        blocks(middleTicket, lastTicket);
      }
      const states = new Map(
        [first, middle, last].map((id) => [
          id,
          { phase: 'build', next_owner: 'implementer', next_action: 'Resume work' } as never,
        ]),
      );
      const flags = (ids = [first, middle, last]) =>
        stalledEpics(
          d.server.runtime.db,
          d.server.runtime.config,
          d.clock.now().toISOString(),
          ids,
          undefined,
          states,
        );
      expect([...flags().keys()]).toEqual([first]);
      expect([...flags([middle]).keys()]).toEqual([]); // Roadmap can request only B.

      const now = d.clock.now().toISOString();
      d.sql
        .prepare(
          `INSERT INTO runs (id,item_id,client,is_lead,state,last_signal_at,last_signal_kind,
             lease_expires_at,created_at,updated_at)
           VALUES (?,?, 'fixture',1,'open',?,'report',?,?,?)`,
        )
        .run(
          'run_chain_holder',
          first,
          now,
          new Date(d.clock.now().getTime() + 60_000).toISOString(),
          now,
          now,
        );
      expect([...flags().keys()]).toEqual([]);

      d.sql.prepare("UPDATE runs SET state = 'finished' WHERE id = 'run_chain_holder'").run();
      forceStatus(d, first, 'done');
      if (firstTicket) forceStatus(d, firstTicket, 'done');
      expect([...flags().keys()]).toEqual([middle]);
    },
  );

  it('flags an unheld direct epic blocker and clears when its next step gets a run or an ask', async () => {
    const first = await seededStall('direct');
    expect(stalled(first)).toMatch(/^Stalled: holds up 1 epic; /);
    d.write({ kind: 'owner', client: null, label: null, session_id: null, run_id: null }, (w, s) =>
      s.projects.pause(w, { key: 'RCP', reason: 'Fixture pause' }),
    );
    expect(stalled(first)).toBe('Stalled: holds up 1 epic; project paused');
    d.write({ kind: 'owner', client: null, label: null, session_id: null, run_id: null }, (w, s) =>
      s.projects.resume(w, { key: 'RCP' }),
    );

    d.clock.advance(HANDLING_LIMIT_MS.stalled_chain - 1_000);
    expect(await handledStall(first)).toMatchObject({ resolver: 'producer', escalated: false });
    d.clock.advance(1_000);
    expect(await handledStall(first)).toMatchObject({ resolver: 'coordinator', escalated: true });

    d.sql
      .prepare("UPDATE runs SET state = 'open', lease_expires_at = NULL WHERE item_id = 'RCP-14'")
      .run();
    expect(stalled(first)).toBeNull(); // Live child runs have no lease.
    d.sql
      .prepare("UPDATE runs SET lease_expires_at = ? WHERE item_id = 'RCP-14'")
      .run(new Date(d.clock.now().getTime() + 60_000).toISOString());
    expect(stalled(first)).toBeNull();
    d.clock.advance(60_000);
    expect(stalled(first)).toMatch(/^Stalled: holds up 1 epic; /);
    d.clock.advance(HANDLING_LIMIT_MS.stalled_chain - 1_000);
    expect(await handledStall(first)).toMatchObject({ resolver: 'producer', escalated: false });
    d.clock.advance(1_000);
    expect(await handledStall(first)).toMatchObject({ resolver: 'coordinator', escalated: true });
    d.sql
      .prepare("UPDATE runs SET state = 'finished', updated_at = ? WHERE item_id = 'RCP-14'")
      .run(d.clock.now().toISOString());
    transitionEvent('RCP-14', 'run.ended');
    expect(await handledStall(first)).toMatchObject({ resolver: 'producer', escalated: false });
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      )
      .run('q_stalled', first, 'Which next step?', 'codex', now, now);
    expect(stalled(first)).toBeNull();
    d.clock.advance(60_000);
    d.sql
      .prepare("UPDATE questions SET withdrawn_at = ? WHERE id = 'q_stalled'")
      .run(d.clock.now().toISOString());
    expect(stalled(first)).toMatch(/^Stalled: holds up 1 epic; /);
    d.clock.advance(HANDLING_LIMIT_MS.stalled_chain - 1_000);
    expect(await handledStall(first)).toMatchObject({ resolver: 'producer', escalated: false });
    d.clock.advance(1_000);
    expect(await handledStall(first)).toMatchObject({ resolver: 'coordinator', escalated: true });
  });

  it('detects a derived ticket edge between open epics and ignores a cleared edge', async () => {
    const first = await seededStall('derived');
    expect(stalled(first)).toMatch(/^Stalled: holds up 1 epic; /);
    d.clock.advance(HANDLING_LIMIT_MS.stalled_chain - 1_000);
    expect(await handledStall(first)).toMatchObject({ resolver: 'producer', escalated: false });
    d.clock.advance(1_000);
    expect(await handledStall(first)).toMatchObject({ resolver: 'coordinator', escalated: true });
    forceStatus(d, 'RCP-14', 'done');
    expect(stalled(first)).toBeNull();
  });

  it('does not restart a direct stall clock for a title edit', async () => {
    const first = await seededStall('direct');
    d.clock.advance(HANDLING_LIMIT_MS.stalled_chain / 2);
    d.sql
      .prepare('UPDATE items SET title = ?, updated_at = ? WHERE id = ?')
      .run('Renamed epic', d.clock.now().toISOString(), first);
    d.clock.advance(HANDLING_LIMIT_MS.stalled_chain / 2 - 1_000);
    expect(await handledStall(first)).toMatchObject({ resolver: 'producer', escalated: false });
    d.clock.advance(1_000);
    expect(await handledStall(first)).toMatchObject({ resolver: 'coordinator', escalated: true });
  });

  it('restarts a direct stall clock when its source epic reopens', async () => {
    const first = await seededStall('direct');
    statusTransition(first, 'ready', 'done');
    expect(stalled(first)).toBeNull();
    d.clock.advance(HANDLING_LIMIT_MS.stalled_chain + 60_000);
    statusTransition(first, 'done', 'progress');
    expect(stalled(first)).toMatch(/^Stalled:/);
    expect(await handledStall(first)).toMatchObject({ resolver: 'producer', escalated: false });
    d.clock.advance(HANDLING_LIMIT_MS.stalled_chain - 1_000);
    expect(await handledStall(first)).toMatchObject({ resolver: 'producer', escalated: false });
    d.clock.advance(1_000);
    expect(await handledStall(first)).toMatchObject({ resolver: 'coordinator', escalated: true });
  });

  it('restarts a derived stall clock when the containing downstream epic reopens', async () => {
    const first = await seededStall('derived');
    statusTransition('DOC-10', 'ready', 'done');
    expect(stalled(first)).toBeNull();
    d.clock.advance(HANDLING_LIMIT_MS.stalled_chain + 60_000);
    statusTransition('DOC-10', 'done', 'ready');
    expect(stalled(first)).toMatch(/^Stalled:/);
    expect(await handledStall(first)).toMatchObject({ resolver: 'producer', escalated: false });
    d.clock.advance(HANDLING_LIMIT_MS.stalled_chain - 1_000);
    expect(await handledStall(first)).toMatchObject({ resolver: 'producer', escalated: false });
    d.clock.advance(1_000);
    expect(await handledStall(first)).toMatchObject({ resolver: 'coordinator', escalated: true });
  });

  it('restarts the clock when a child packet closes', async () => {
    const first = await seededStall('direct');
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        `INSERT INTO packets (id,item_id,round,content_hash,created_by,state,created_at,updated_at)
         VALUES ('pkt_stall_child','RCP-14',99,'hash','fixture','open',?,?)`,
      )
      .run(now, now);
    expect(stalled(first)).toBeNull();
    d.clock.advance(HANDLING_LIMIT_MS.stalled_chain + 60_000);
    d.sql.prepare("UPDATE packets SET state = 'withdrawn' WHERE id = 'pkt_stall_child'").run();
    transitionEvent('RCP-14', 'packet.withdrawn', { packet_id: 'pkt_stall_child' });
    expect(await handledStall(first)).toMatchObject({ resolver: 'producer', escalated: false });
    d.clock.advance(HANDLING_LIMIT_MS.stalled_chain);
    expect(await handledStall(first)).toMatchObject({ resolver: 'coordinator', escalated: true });
  });

  it('keeps onset reads bounded as stalled epics grow and avoids grouping the event history', () => {
    const sources = Array.from({ length: 8 }, (_, n) => {
      const source = item(`Source epic ${n}`, 'Epic');
      blocks(source, item(`Target epic ${n}`, 'Epic'));
      return source;
    });
    const state = new Map(
      sources.map((id) => [
        id,
        { phase: 'build', next_owner: 'implementer', next_action: 'Resume work' } as never,
      ]),
    );
    const measure = (ids: string[]) => {
      const spy = vi.spyOn(d.sql, 'prepare');
      try {
        const onsets = new Map<string, string>();
        const result = stalledEpics(
          d.server.runtime.db,
          d.server.runtime.config,
          d.clock.now().toISOString(),
          ids,
          undefined,
          state,
          onsets,
        );
        const eventReads = spy.mock.calls
          .map(([sql]) => sql)
          .filter((sql) => sql.includes('FROM events'));
        return {
          result,
          onsets,
          eventReads,
          queries: spy.mock.calls.map(([sql]) => sql),
          reads: spy.mock.calls.length,
        };
      } finally {
        spy.mockRestore();
      }
    };
    const one = measure(sources.slice(0, 1));
    const eight = measure(sources);
    expect(one.result.size).toBe(1);
    expect(eight.result.size).toBe(8);
    expect(eight.onsets.size).toBe(8);
    expect(eight.eventReads.length).toBe(one.eventReads.length);
    expect(eight.reads).toBeLessThanOrEqual(one.reads + 1);
    const closedSql = eight.eventReads.find((sql) => sql.includes('run.ended'));
    expect(closedSql).toBeDefined();
    const plan = d.sql
      .prepare(`EXPLAIN QUERY PLAN ${closedSql}`)
      .all(...Array.from({ length: closedSql!.split('?').length - 1 }, () => sources[0])) as {
      detail: string;
    }[];
    expect(plan.some((row) => row.detail.includes('USE TEMP B-TREE FOR GROUP BY'))).toBe(false);
    expect(plan.some((row) => row.detail.includes('CORRELATED SCALAR SUBQUERY'))).toBe(false);
    expect(plan.some((row) => row.detail.includes('events_item_type_seq'))).toBe(true);
    const runSql = eight.queries.find((sql) => sql.includes('JOIN runs r INDEXED BY runs_item'));
    expect(runSql).toBeDefined();
    const runPlan = d.sql
      .prepare(`EXPLAIN QUERY PLAN ${runSql}`)
      .all(...Array.from({ length: runSql!.split('?').length - 1 }, () => sources[0])) as {
      detail: string;
    }[];
    expect(runPlan.some((row) => row.detail.includes('SEARCH r USING INDEX runs_item'))).toBe(true);
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      )
      .run('q_held_onset', sources[0], 'Which step?', 'fixture', now, now);
    const held = measure(sources.slice(0, 1));
    expect(held.result.size).toBe(0);
    expect(held.eventReads).toEqual([]);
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
    const first = await seededStall('direct');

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
