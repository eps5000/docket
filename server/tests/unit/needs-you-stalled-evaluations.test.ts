import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startDomain, type Domain } from '../us1-helpers.js';
import * as pageStates from '../../src/domain/workflow/page-states.js';
import { producerWakeProblem } from '../../src/domain/needs-you-routing.js';

vi.mock('../../src/domain/workflow/page-states.js', async (importOriginal) => {
  const original = await importOriginal<typeof pageStates>();
  return { ...original, pageWorkflowStates: vi.fn(original.pageWorkflowStates) };
});

let d: Domain;
beforeEach(() => {
  d = startDomain({ seed: true });
});
afterEach(() => {
  vi.mocked(pageStates.pageWorkflowStates).mockClear();
  return d.cleanup();
});

const first = 'RCP-1';
const readStall = () =>
  d.services.views
    .needsYou(d.read(), { scope: 'RCP' })
    .handled_by_others?.find((row) => row.kind === 'stalled_chain' && row.item_id === first);
let eventNumber = 0;
function event(itemId: string, type: string, project = 'RCP') {
  d.sql
    .prepare(
      `INSERT INTO events (at,actor_kind,project_key,item_id,type,summary,data,mutation_id)
       VALUES (?,'system',?,?,?,?,'{}',?)`,
    )
    .run(d.clock.now().toISOString(), project, itemId, type, type, `fixture-${++eventNumber}`);
}

function seedStall() {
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
}

describe('DKT-478 Needs you stalled evaluations', () => {
  it('evaluates a blocking epic once per read and reuses the stalled set until an event', () => {
    seedStall();
    const readsOfFirst = () =>
      vi
        .mocked(pageStates.pageWorkflowStates)
        .mock.calls.flatMap(([, ids]) => ids)
        .filter((id) => id === first).length;
    expect(readStall()).toBeDefined();
    expect(readsOfFirst()).toBe(1);

    vi.mocked(pageStates.pageWorkflowStates).mockClear();
    expect(readStall()).toBeDefined();
    expect(readsOfFirst()).toBe(0);
  });

  it('reuses the scoped stalled result across Work and Needs you reads', () => {
    seedStall();
    d.services.views.work(d.read(), { scope: 'RCP', layout: 'board', level: 'epics' } as never);
    vi.mocked(pageStates.pageWorkflowStates).mockClear();
    expect(readStall()).toBeDefined();
    const evaluated = vi.mocked(pageStates.pageWorkflowStates).mock.calls.flatMap(([, ids]) => ids);
    expect(evaluated).not.toContain(first);
  });

  it('keeps the stalled set after an unrelated project note until a relevant event', () => {
    seedStall();
    expect(readStall()).toBeDefined();
    event('DKT-60', 'note.added', 'DKT');
    vi.mocked(pageStates.pageWorkflowStates).mockClear();
    expect(readStall()).toBeDefined();
    const evaluated = vi.mocked(pageStates.pageWorkflowStates).mock.calls.flatMap(([, ids]) => ids);
    expect(evaluated).not.toContain(first);
    d.sql.prepare("DELETE FROM links WHERE id = 'lnk_stalled_evaluation'").run();
    event(first, 'link.removed');
    expect(readStall()).toBeUndefined();
  });

  it('does not extend the clock expiry through repeated unrelated notes', () => {
    seedStall();
    expect(readStall()).toBeDefined();
    d.clock.advance(20_000);
    event('DKT-60', 'note.added', 'DKT');
    expect(readStall()).toBeDefined();
    d.clock.advance(20_000);
    event('DKT-60', 'note.added', 'DKT');
    vi.mocked(pageStates.pageWorkflowStates).mockClear();
    expect(readStall()).toBeDefined();
    const evaluated = vi.mocked(pageStates.pageWorkflowStates).mock.calls.flatMap(([, ids]) => ids);
    expect(evaluated).toContain(first);
  });

  it.each(['link', 'status', 'run', 'question', 'packet'] as const)(
    'clears a cached stall after a committed %s change',
    (change) => {
      seedStall();
      expect(readStall()).toBeDefined();
      const now = d.clock.now().toISOString();
      if (change === 'link') {
        d.sql.prepare("DELETE FROM links WHERE id = 'lnk_stalled_evaluation'").run();
        event(first, 'link.removed');
      } else if (change === 'status') {
        d.sql.prepare("UPDATE items SET status = 'done' WHERE id = 'DOC-10'").run();
        event('DOC-10', 'item.status_changed');
      } else if (change === 'run') {
        d.sql
          .prepare(
            `INSERT INTO runs (id,item_id,client,is_lead,state,last_signal_at,last_signal_kind,
               lease_expires_at,created_at,updated_at)
             VALUES ('run_stalled_cache',?,'fixture',1,'open',?,'report',?,?,?)`,
          )
          .run(first, now, new Date(d.clock.now().getTime() + 60_000).toISOString(), now, now);
        event(first, 'run.started');
      } else if (change === 'question') {
        d.sql
          .prepare(
            `INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at)
             VALUES ('q_stalled_cache',?,'Which step?','fixture',?,?)`,
          )
          .run(first, now, now);
        event(first, 'question.asked');
      } else {
        d.sql
          .prepare(
            `INSERT INTO packets (id,item_id,round,content_hash,created_by,state,created_at,updated_at)
             VALUES ('pkt_stalled_cache',?,1,'hash','fixture','open',?,?)`,
          )
          .run(first, now, now);
        event(first, 'packet.submitted');
      }
      expect(readStall()).toBeUndefined();
    },
  );

  it('shows the stall after a held run lease expires without an event', () => {
    seedStall();
    expect(readStall()).toBeDefined();
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        `INSERT INTO runs (id,item_id,client,is_lead,state,last_signal_at,last_signal_kind,
           lease_expires_at,created_at,updated_at)
         VALUES ('run_stalled_lease',?,'fixture',1,'open',?,'report',?,?,?)`,
      )
      .run(first, now, new Date(d.clock.now().getTime() + 60_000).toISOString(), now, now);
    event(first, 'run.started');
    expect(readStall()).toBeUndefined();
    expect(d.services.views.producerProblems(d.read(), 'RCP', [first]).nextDeadlineAt).toBe(
      d.clock.now().getTime() + 60_000,
    );
    d.clock.advance(60_000);
    expect(readStall()).toBeDefined();
    const full = d.services.views.needsYou(d.read(), { scope: 'RCP' });
    const focused = d.services.views.producerProblems(d.read(), 'RCP', [first]);
    expect(focused.problems.some((p) => p.kind === 'stalled_chain' && p.item_id === first)).toBe(
      true,
    );
    expect(
      full.handled_by_others?.some((p) => p.kind === 'stalled_chain' && p.item_id === first),
    ).toBe(true);
    expect(
      focused.problems
        .filter((p) => p.kind !== 'stalled_chain')
        .map((p) => p.id)
        .sort(),
    ).toEqual(
      [...full.problems, ...(full.agent_problems ?? [])]
        .filter((p) => producerWakeProblem(p) && p.item_id === first)
        .map((p) => p.id)
        .sort(),
    );
  });

  it('expires the cached no-stall result at a near run lease deadline', () => {
    seedStall();
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        `INSERT INTO runs (id,item_id,client,is_lead,state,last_signal_at,last_signal_kind,
           lease_expires_at,created_at,updated_at)
         VALUES ('run_stalled_near_lease',?,'fixture',1,'open',?,'report',?,?,?)`,
      )
      .run(first, now, new Date(d.clock.now().getTime() + 5_000).toISOString(), now, now);
    expect(readStall()).toBeUndefined();
    d.clock.advance(5_001);
    expect(readStall()).toBeDefined();
  });
});
