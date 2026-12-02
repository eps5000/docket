/**
 * DKT-151 T2 (DKT-154): an epic without a Release ticket releases on itself.
 * The b84-release gate cases replayed on such an epic (FR-010, SC-003): each
 * gate refuses Review (`submit_packet`) and Done with `release_gates`, naming
 * what holds it; Done closes the epic; the owner's approval of its packet
 * closes it too. A legacy Release ticket still takes precedence (R5), and the
 * epic page's `epic_release` says which path an epic uses (FR-011).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RELEASE_GATES, type ItemType, type Status } from '@docket/shared';
import { releaseGates } from '../../src/domain/release.js';
import type { Actor } from '../../src/domain/write.js';
import { legacyRelease } from '../release-helpers.js';
import {
  addProject,
  declareNone,
  emptyPostmortem,
  forceStatus,
  startDomain,
  type Domain,
} from '../us1-helpers.js';
import { decide, packetArgs } from '../us3-helpers.js';

let d: Domain;
let planner: Actor;

beforeEach(() => {
  d = startDomain({ seed: false, now: new Date('2026-12-01T08:00:00.000Z') });
  addProject(d, 'TST');
  planner = d.agent('claude', { label: 'planner' });
});
afterEach(() => d.cleanup());

const create = (type: ItemType, opts: { epic?: string; status?: Status; title?: string } = {}) => {
  const { id } = d.write(planner, (w, s) =>
    s.items.create(w, {
      project: 'TST',
      type,
      title: opts.title ?? `Synthetic ${type.toLowerCase()}`,
      priority: 2,
      status: 'planning',
      ...(opts.epic ? { epic: opts.epic } : {}),
    }),
  );
  declareNone(d, id);
  if (opts.status && opts.status !== 'planning') forceStatus(d, id, opts.status);
  return id;
};
const status = (id: string) =>
  d.row<{ status: Status }>('SELECT status FROM items WHERE id = ?', id).status;
const gates = (epic: string) =>
  releaseGates(d.server.runtime.db, d.server.runtime.config, {
    id: epic,
    epic_id: null,
    type: 'Epic',
  });

/** An epic in progress, led by its producer, with two finished tickets. */
function startedEpic() {
  const epic = create('Epic', { status: 'ready', title: 'Synthetic checkout' });
  const a = create('Implementation', { epic, status: 'done' });
  const b = create('Implementation', { epic, status: 'done' });
  const run_id = d.write(planner, (w, s) =>
    s.runs.claim(w, { id: epic, agent_label: 'producer' }),
  ).run_id;
  const producer = d.agent('claude', { label: 'producer', run_id });
  d.write(producer, (w, s) => s.items.setStatus(w, { id: epic, status: 'progress' }));
  return { epic, a, b, producer };
}
const done = (epic: string, actor: Actor) =>
  d.write(actor, (w, s) => s.items.setStatus(w, { id: epic, status: 'done' }));
const epicPacket = (epic: string) =>
  packetArgs(epic, {
    how: ['Verify target: docket-dev http://127.0.0.1:7421 version abc1234.', 'Judge the release.'],
  });
const approveAll = (epic: string) =>
  (
    d.sql.prepare("SELECT id FROM hr_items WHERE item_id = ? AND state = 'ready'").all(epic) as {
      id: string;
    }[]
  ).map((h) => ({ hr_item_id: h.id, kind: 'approve' as const }));

function heldResource(ticket: string) {
  forceStatus(d, ticket, 'ready');
  const run = d.write(planner, (w, s) =>
    s.runs.claim(w, { id: ticket, agent_label: 'worker' }),
  ).run_id;
  forceStatus(d, ticket, 'done');
  d.sql
    .prepare("UPDATE runs SET state = 'finished', workspace = ?, orchestrator = ? WHERE id = ?")
    .run(
      JSON.stringify({ path: 'C:/synthetic/tree' }),
      JSON.stringify({ dispatch_id: 'ctx_epic' }),
      run,
    );
  d.sql
    .prepare(
      `INSERT INTO sync_sources (name, detail, created_at, updated_at)
     VALUES ('resource-cleanup', ?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET detail = excluded.detail`,
    )
    .run(
      JSON.stringify({
        rows: {
          [run]: {
            item_id: ticket,
            resources: [
              {
                kind: 'process',
                name: 'C:/synthetic/tree',
                state: 'unknown',
                pid: 314,
                next: 'prove parentage through DKT-175; triage unknown candidates without stopping them',
              },
            ],
          },
        },
      }),
      d.clock.now().toISOString(),
      d.clock.now().toISOString(),
    );
  return run;
}

describe('an epic without a Release ticket releases on itself (FR-008, R5)', () => {
  it('creating an epic creates no Release, for an agent and for the owner', () => {
    const epic = create('Epic');
    const owned = d.write(
      { kind: 'owner', client: null, label: null, session_id: null, run_id: null },
      (w, s) =>
        s.items.create(w, {
          project: 'TST',
          type: 'Epic',
          title: 'Owner epic',
          priority: 2,
          status: 'inbox',
        }),
    ).id;
    expect(d.rows("SELECT id FROM items WHERE type = 'Release'")).toEqual([]);
    expect(
      d.row<{ n: number }>('SELECT count(*) AS n FROM items WHERE epic_id IN (?, ?)', epic, owned)
        .n,
    ).toBe(0);
  });

  it('the epic page shows the epic path with every gate; a legacy Release takes precedence', () => {
    const { epic, producer } = startedEpic();
    const open = create('Implementation', { epic, status: 'ready' });
    const state = d.services.views.itemDetail(d.read(), { id: epic }).epic_release!;
    expect(state.on).toBe('epic');
    expect(state.release).toBeNull();
    expect(state.gates.map((g) => g.gate)).toEqual([...RELEASE_GATES]);
    expect(state.gates.find((g) => g.gate === 'open_tickets')).toMatchObject({
      passed: false,
      items: [open],
    });
    expect(state.gates.find((g) => g.gate === 'open_bugs')).toMatchObject({
      passed: true,
      items: [],
    });
    // R5: an epic with a Release ticket (not canceled or archived) releases through it.
    const release = legacyRelease(d.server.runtime.write, epic);
    const legacy = d.services.views.itemDetail(d.read(), { id: epic }).epic_release!;
    expect(legacy).toMatchObject({ on: 'ticket', release });
    expect(gates(epic)).toEqual([]);
    const err = d.fails(
      producer,
      (w, s) => s.items.setStatus(w, { id: epic, status: 'done' }),
      'validation',
    );
    expect(err.message).toContain(
      `The epic closes on its own when its Release, ${release}, is done.`,
    );
    // A closed epic has no Release tab state.
    forceStatus(d, epic, 'done');
    expect(d.services.views.itemDetail(d.read(), { id: epic }).epic_release).toBeUndefined();
  });
});

describe('the gates before Review and Done, on the epic (FR-010, b84 replay)', () => {
  it('holds an epic close on an unknown ticket process candidate', () => {
    const { epic, a, producer } = startedEpic();
    emptyPostmortem(d, epic);
    heldResource(a);
    const err = d.fails(
      producer,
      (w, s) => s.items.setStatus(w, { id: epic, status: 'done' }),
      'release_gates',
    );
    expect(err.message).toContain(
      'process PID 314 at C:/synthetic/tree (unknown): prove parentage through DKT-175',
    );
    expect(gates(epic)).toEqual(
      expect.arrayContaining([expect.objectContaining({ gate: 'resources_remaining' })]),
    );
    expect(status(epic)).toBe('progress');
  });
  it('open tickets and open bugs are refused with release_gates, listing each', () => {
    const { epic, producer } = startedEpic();
    emptyPostmortem(d, epic);
    const a = create('Implementation', { epic, status: 'ready' });
    const bug = create('Bug', { epic, status: 'progress' });
    const err = d.fails(
      producer,
      (w, s) => s.items.setStatus(w, { id: epic, status: 'done' }),
      'release_gates',
    );
    expect(err.message).toContain(`Epic ${epic} releases on itself, so it can't move to Done yet`);
    expect(err.message).toContain(`1 ticket still open: ${a}`);
    expect(err.message).toContain(`1 bug open: ${bug}`);
    expect(err.message).toContain('finish it (Done); or move it to another epic as a follow-up');
    expect(err.details).toMatchObject({
      epic,
      release: null,
      gates: [
        { gate: 'open_tickets', items: [a] },
        { gate: 'open_bugs', items: [bug] },
      ],
      ways_forward: ['finish', 'move', 'cancel'],
    });
    expect(status(epic)).toBe('progress');
  });

  it('unsettled known gaps on any ticket in the epic, or the epic itself, hold it', () => {
    const { epic, a } = startedEpic();
    emptyPostmortem(d, epic);
    const open = JSON.stringify({
      gaps: [{ gap: 'Synthetic retry count', settled: null }],
      approved: null,
    });
    d.sql.prepare('UPDATE items SET known_gaps = ? WHERE id IN (?, ?)').run(open, a, epic);
    expect(gates(epic)).toEqual([{ gate: 'unsettled', items: [epic, a].sort() }]);
    const settled = JSON.stringify({
      gaps: [{ gap: 'Synthetic retry count', settled: 'Three' }],
      approved: null,
    });
    d.sql.prepare('UPDATE items SET known_gaps = ? WHERE id IN (?, ?)').run(settled, a, epic);
    expect(gates(epic)).toEqual([]);
  });

  it('its own checklist must be done', () => {
    const { epic, producer } = startedEpic();
    emptyPostmortem(d, epic);
    d.write(producer, (w, s) =>
      s.checklist.setPlan(w, {
        id: epic,
        steps: [{ text: 'Run the synthetic smoke test' }],
      } as never),
    );
    const err = d.fails(
      producer,
      (w, s) => s.items.setStatus(w, { id: epic, status: 'done' }),
      'release_gates',
    );
    expect(err.message).toContain(
      "its own checklist isn't done: step: Run the synthetic smoke test",
    );
    d.sql.prepare("UPDATE work_steps SET state = 'done' WHERE item_id = ?").run(epic);
    done(epic, producer);
    expect(status(epic)).toBe('done');
  });

  it('the postmortem holds it (mid-flight reasons on the epic: dkt88-midflight-record)', () => {
    const { epic } = startedEpic();
    expect(gates(epic)).toEqual([{ gate: 'postmortem_incomplete', items: [] }]);
    emptyPostmortem(d, epic);
    expect(gates(epic)).toEqual([]);
  });

  it('submit_packet says which gates fail before anything else', () => {
    const { epic, producer } = startedEpic();
    d.write(producer, (w, s) =>
      s.humanReview.declare(w, { id: epic, items: ['Open the synthetic app'] }),
    );
    create('Bug', { epic, status: 'ready' });
    const err = d.fails(producer, (w, s) => s.packets.submit(w, epicPacket(epic)), 'release_gates');
    expect(err.message).toContain(
      `Epic ${epic} releases on itself, so it can't move to Review yet`,
    );
    expect(err.message).toContain(`epic ${epic} has no postmortem yet`);
  });
});

describe('Done closes the epic', () => {
  it('Done on the epic closes it and ends its lead run', () => {
    const { epic, producer } = startedEpic();
    emptyPostmortem(d, epic);
    done(epic, producer);
    expect(status(epic)).toBe('done');
    expect(d.row('SELECT state FROM runs WHERE id = ?', producer.run_id)).toEqual({
      state: 'finished',
    });
  });

  it("the owner's approval of the epic's review closes it", () => {
    const { epic, producer } = startedEpic();
    emptyPostmortem(d, epic);
    d.write(producer, (w, s) =>
      s.humanReview.declare(w, { id: epic, items: ['Open the synthetic app'] }),
    );
    d.write(producer, (w, s) => s.packets.submit(w, epicPacket(epic)));
    expect(status(epic)).toBe('review');
    decide(d, epic, 1, approveAll(epic));
    expect(status(epic)).toBe('done');
  });

  it('approval settles a single owner-review partial exit assigned back to the epic', () => {
    const { epic, producer } = startedEpic();
    emptyPostmortem(d, epic);
    d.write(producer, (w, s) =>
      s.humanReview.declare(w, { id: epic, items: ['Accept the walkthrough'] }),
    );
    d.write(producer, (w, s) => s.packets.submit(w, epicPacket(epic)));
    d.write(producer, (w, s) =>
      s.runs.finish(w, {
        run_id: producer.run_id!,
        result: 'finished',
        summary: 'Waiting for owner review',
        exit: {
          outcome: 'partial',
          left: [
            {
              text: 'Owner acceptance',
              why: 'The owner decides',
              needs: 'Owner approval',
              item: epic,
            },
          ],
        },
      }),
    );
    expect(gates(epic)).toEqual([{ gate: 'unsettled', items: [epic] }]);
    decide(d, epic, 1, approveAll(epic));
    expect(status(epic)).toBe('done');
  });

  it('approval does not settle a partial exit assigned to another ticket', () => {
    const { epic, a, producer } = startedEpic();
    emptyPostmortem(d, epic);
    d.write(producer, (w, s) =>
      s.humanReview.declare(w, { id: epic, items: ['Accept the walkthrough'] }),
    );
    d.write(producer, (w, s) => s.packets.submit(w, epicPacket(epic)));
    d.write(producer, (w, s) =>
      s.runs.finish(w, {
        run_id: producer.run_id!,
        result: 'finished',
        summary: 'Another ticket has work left',
        exit: {
          outcome: 'partial',
          left: [{ text: 'A repair', why: 'Still open', needs: a, item: a }],
        },
      }),
    );
    decide(d, epic, 1, approveAll(epic));
    expect(status(epic)).toBe('progress');
    const event = d.row<{ summary: string }>(
      "SELECT summary FROM events WHERE item_id = ? AND type = 'item.status_changed' ORDER BY seq DESC LIMIT 1",
      epic,
    );
    expect(event.summary).toContain('it releases on itself and');
  });
});
