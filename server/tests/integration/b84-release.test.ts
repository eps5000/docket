/**
 * B84, an epic's legacy Release ticket (owner decision 67), with synthetic text
 * only. DKT-151 stopped creating them (dkt151-epic-release covers epics that
 * release on themselves), so each epic here gets one inserted as Docket
 * generated it: kept while the epic is open, waiting for every other ticket in
 * the epic with no links (tickets added mid-epic included), the gates before
 * Review and Done, the epic closing with it, links refused, the finish-wait
 * wording, and what the views and agents read.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renderResult, type ItemType, type Status } from '@docket/shared';
import { releaseGates } from '../../src/domain/release.js';
import { BlockIndex } from '../../src/domain/model.js';
import { OWNER_ACTOR, type Actor } from '../../src/domain/write.js';
import {
  addProject,
  declareNone,
  emptyPostmortem,
  forceStatus,
  startDomain,
  type Domain,
} from '../us1-helpers.js';
import { legacyRelease } from '../release-helpers.js';
import { decide, hrOf, owner, packetArgs } from '../us3-helpers.js';

let d: Domain;
let planner: Actor;
let worker: Actor;

beforeEach(() => {
  d = startDomain({ seed: false, now: new Date('2026-11-24T08:00:00.000Z') });
  addProject(d, 'TST');
  planner = d.agent('claude', { label: 'planner' });
  worker = d.agent('codex', { label: 'worker' });
});
afterEach(() => d.cleanup());

const create = (
  type: ItemType | 'Story' | 'Task',
  opts: { epic?: string; status?: Status; title?: string } = {},
) => {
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
  // DKT-151: an epic gets no Release now; these tests cover the legacy ones.
  if (type === 'Epic') legacyRelease(d.server.runtime.write, id);
  if (opts.status && opts.status !== 'planning') forceStatus(d, id, opts.status);
  return id;
};
const version = (id: string) =>
  d.row<{ version: number }>('SELECT version FROM items WHERE id = ?', id).version;
const status = (id: string) =>
  d.row<{ status: Status }>('SELECT status FROM items WHERE id = ?', id).status;
const releaseOf = (epic: string) =>
  d.row<{ id: string } | undefined>(
    "SELECT id FROM items WHERE epic_id = ? AND type = 'Release' AND archived_at IS NULL",
    epic,
  )?.id;
const claim = (id: string) => {
  const actor = d.agent('codex', {
    label: 'worker',
    run_id: d.write(worker, (w, s) => s.runs.claim(w, { id, agent_label: 'worker' })).run_id,
  });
  if (d.row<{ type: string }>('SELECT type FROM items WHERE id = ?', id).type === 'Release')
    d.write(actor, (w, s) => s.items.setStatus(w, { id, status: 'progress' }));
  return actor;
};
const close = (id: string, actor: Actor) =>
  d.write(actor, (w, s) => s.items.setStatus(w, { id, status: 'done' }));
const blockers = (id: string) => new BlockIndex(d.server.runtime.db).state(id).blocked_by;
/** Releases without declared review have no accept item to remove. */
const dropAccept = (release: string) => {
  expect(hrOf(d, release)).toEqual([]);
};
const releasePacket = (release: string) =>
  packetArgs(release, {
    how: ['Verify target: docket-dev http://127.0.0.1:7421 version abc1234.', 'Judge the release.'],
  });
/** Approve every item in the Release's open packet (its own and the accept item). */
const approveAll = (release: string) =>
  (
    d.sql.prepare("SELECT id FROM hr_items WHERE item_id = ? AND state = 'ready'").all(release) as {
      id: string;
    }[]
  ).map((h) => ({ hr_item_id: h.id, kind: 'approve' as const }));

/** An epic in progress with two finished tickets and its Release, Ready. */
function epicWithRelease() {
  const epic = create('Epic', { status: 'progress', title: 'Synthetic checkout' });
  const release = releaseOf(epic)!;
  declareNone(d, release);
  forceStatus(d, release, 'ready');
  const a = create('Implementation', { epic, status: 'done' });
  const b = create('Implementation', { epic, status: 'done' });
  // DKT-60 FR-404: nothing to report, so the postmortem gate passes.
  emptyPostmortem(d, epic);
  return { epic, release, a, b };
}

describe('a legacy Release, kept with its epic', () => {
  it('can be renamed, but not canceled, archived, moved out or retyped while the epic is open', () => {
    const { epic, release } = epicWithRelease();
    d.write(planner, (w, s) =>
      s.items.update(w, {
        id: release,
        expected_version: version(release),
        title: 'Ship the synthetic checkout',
      }),
    );
    const other = create('Epic', { status: 'ready' });
    const refusals: [string, RegExp][] = [];
    refusals.push([
      d.fails(
        planner,
        (w, s) => s.items.setStatus(w, { id: release, status: 'canceled', reason: 'Not needed' }),
        'validation',
      ).message,
      /can't be canceled while the epic is open/,
    ]);
    refusals.push([
      d.fails(
        planner,
        (w, s) =>
          s.items.update(w, { id: release, expected_version: version(release), epic: other }),
        'validation',
      ).message,
      /can't be moved out of its epic/,
    ]);
    refusals.push([
      d.fails(
        planner,
        (w, s) =>
          s.items.update(w, {
            id: release,
            expected_version: version(release),
            type: 'Implementation',
          }),
        'validation',
      ).message,
      /can't be given another type/,
    ]);
    for (const [message, want] of refusals) {
      expect(message).toMatch(want);
      expect(message).toContain(`is the Release of epic ${epic}`);
    }
    let caught: unknown;
    try {
      owner(d, (w, s) => s.archive.cancel(w, { id: release, expected_version: version(release) }));
    } catch (e) {
      caught = e;
    }
    expect((caught as { code: string }).code).toBe('validation');
    expect(status(release)).toBe('ready');
  });

  it('canceling the epic cancels its Release with it, for an agent and for the owner', () => {
    const one = create('Epic', { status: 'ready' });
    const r1 = releaseOf(one)!;
    d.write(planner, (w, s) =>
      s.items.setStatus(w, { id: one, status: 'canceled', reason: 'Dropped the synthetic idea' }),
    );
    expect(status(r1)).toBe('canceled');
    const two = create('Epic', { status: 'ready' });
    const r2 = releaseOf(two)!;
    owner(d, (w, s) => s.archive.cancel(w, { id: two, expected_version: version(two) }));
    expect(status(r2)).toBe('canceled');
  });
});

describe('it depends on everything else in the epic, automatically', () => {
  it('every other open ticket, bugs included, holds it; Done and canceled ones do not', () => {
    const epic = create('Epic', { status: 'progress' });
    const release = releaseOf(epic)!;
    const a = create('Implementation', { epic, status: 'ready' });
    const bug = create('Bug', { epic, status: 'inbox' });
    create('Design', { epic, status: 'done' });
    create('Exploration', { epic, status: 'canceled' });
    create('Implementation', { status: 'ready' }); // Not in the epic.
    expect(blockers(release).sort()).toEqual([a, bug].sort());
    expect(d.rows('SELECT id FROM links WHERE to_id = ? OR from_id = ?', release, release)).toEqual(
      [],
    );
  });

  it('a ticket added mid-epic holds it the moment it lands; one moved out stops', () => {
    const { epic, release } = epicWithRelease();
    expect(blockers(release)).toEqual([]);
    const late = create('Bug', { epic, status: 'inbox' });
    expect(blockers(release)).toEqual([late]);
    const other = create('Epic', { status: 'ready' });
    d.write(planner, (w, s) =>
      s.items.update(w, { id: late, expected_version: version(late), epic: other }),
    );
    expect(blockers(release)).toEqual([]);
  });

  it("can't be claimed until everything else is Done; the wait says it waits to finish", () => {
    const { epic, release } = epicWithRelease();
    const a = create('Implementation', { epic, status: 'progress' });
    const b = create('Implementation', { epic, status: 'ready' });
    const err = d.fails(
      worker,
      (w, s) => s.runs.claim(w, { id: release, agent_label: 'worker' }),
      'validation',
    );
    expect(err.message).toContain('is blocked by');
    const detail = d.services.views.itemDetail(d.read(), { id: release });
    expect(detail.item_wait).toMatchObject({ kind: 'queued', after: a, more: 1 });
    expect(detail.item_wait?.text).toBe(`Waits for ${a} and 1 more to finish`);
    expect(detail.release_hold).toEqual({ epic, left: 2, waiting_on: [a, b], open_bugs: [] });
  });

  it('links between a Release and its own epic are refused both ways; another epic waits on the epic', () => {
    const { epic, release } = epicWithRelease();
    const a = create('Implementation', { epic, status: 'ready' });
    const into = d.fails(
      planner,
      (w, s) => s.links.link(w, { from: a, to: release, type: 'blocks' }),
      'validation',
    );
    expect(into.message).toContain('already waits for');
    const out = d.fails(
      planner,
      (w, s) => s.links.link(w, { from: release, to: a, type: 'blocks' }),
      'validation',
    );
    expect(out.message).toContain('nothing inside the epic depends on it');
    const next = create('Epic', { status: 'ready' });
    d.write(planner, (w, s) => s.links.link(w, { from: epic, to: next, type: 'blocks' }));
    expect(blockers(next)).toEqual([epic]);
  });
});

describe('the gates before Review and Done', () => {
  it('open tickets and open bugs are refused with release_gates, listing each', () => {
    const { epic, release } = epicWithRelease();
    const lead = claim(release);
    const a = create('Implementation', { epic, status: 'ready' });
    const bug = create('Bug', { epic, status: 'progress' });
    const err = d.fails(
      lead,
      (w, s) => s.items.setStatus(w, { id: release, status: 'done' }),
      'release_gates',
    );
    expect(err.message).toContain(
      `${release} is the Release of epic ${epic}, so it can't move to Done yet`,
    );
    expect(err.message).toContain(`1 ticket still open: ${a}`);
    expect(err.message).toContain(`1 bug open: ${bug}`);
    expect(err.message).toContain('finish it (Done); or move it to another epic as a follow-up');
    expect(err.details).toMatchObject({
      epic,
      release,
      gates: [
        { gate: 'open_tickets', items: [a] },
        { gate: 'open_bugs', items: [bug] },
      ],
      ways_forward: ['finish', 'move', 'cancel'],
    });
  });

  it('unsettled known gaps on any ticket in the epic hold it', () => {
    const { epic, release, a } = epicWithRelease();
    d.sql
      .prepare('UPDATE items SET known_gaps = ? WHERE id = ?')
      .run(
        JSON.stringify({ gaps: [{ gap: 'Synthetic retry count', settled: null }], approved: null }),
        a,
      );
    expect(
      releaseGates(d.server.runtime.db, d.server.runtime.config, {
        id: release,
        epic_id: epic,
        type: 'Release',
      }),
    ).toEqual([{ gate: 'unsettled', items: [a] }]);
    d.sql.prepare('UPDATE items SET known_gaps = ? WHERE id = ?').run(
      JSON.stringify({
        gaps: [{ gap: 'Synthetic retry count', settled: 'Three' }],
        approved: null,
      }),
      a,
    );
    expect(
      releaseGates(d.server.runtime.db, d.server.runtime.config, {
        id: release,
        epic_id: epic,
        type: 'Release',
      }),
    ).toEqual([]);
  });

  it('does not probe every ticket for a partial exit when the epic has none', () => {
    const { epic, release } = epicWithRelease();
    const db = d.server.runtime.db;
    const prepare = db.sqlite.prepare.bind(db.sqlite);
    let perItemProbes = 0;
    const sqlite = new Proxy(db.sqlite, {
      get(target, property) {
        if (property !== 'prepare') return Reflect.get(target, property);
        return (query: string) => {
          if (
            /SELECT \* FROM runs WHERE item_id = \? AND is_lead = 1 AND exit_report IS NOT NULL/.test(
              query,
            )
          )
            perItemProbes++;
          return prepare(query);
        };
      },
    });
    expect(
      releaseGates({ ...db, sqlite }, d.server.runtime.config, {
        id: release,
        epic_id: epic,
        type: 'Release',
      }),
    ).toEqual([]);
    expect(perItemProbes).toBe(0);
  });

  it('its own checklist must be done', () => {
    const { release } = epicWithRelease();
    dropAccept(release);
    const lead = claim(release);
    d.write(lead, (w, s) =>
      s.checklist.setPlan(w, {
        id: release,
        steps: [{ text: 'Run the synthetic smoke test' }],
      } as never),
    );
    const err = d.fails(
      lead,
      (w, s) => s.items.setStatus(w, { id: release, status: 'done' }),
      'release_gates',
    );
    expect(err.message).toContain(
      "its own checklist isn't done: step: Run the synthetic smoke test",
    );
    d.sql.prepare("UPDATE work_steps SET state = 'done' WHERE item_id = ?").run(release);
    close(release, lead);
    expect(status(release)).toBe('done');
  });

  it('submit_packet says which gates fail before anything else', () => {
    const { epic, release } = epicWithRelease();
    const lead = claim(release);
    d.write(lead, (w, s) =>
      s.humanReview.declare(w, { id: release, items: ['Open the synthetic app'] }),
    );
    create('Bug', { epic, status: 'ready' });
    const err = d.fails(
      lead,
      (w, s) => s.packets.submit(w, releasePacket(release)),
      'release_gates',
    );
    expect(err.message).toContain("can't move to Review yet");
  });
});

describe('the epic closes when its Release is done', () => {
  it('Done on the Release closes the epic and ends its lead run', () => {
    const { epic, release } = epicWithRelease();
    forceStatus(d, epic, 'ready');
    const producer = d.agent('claude', {
      label: 'producer',
      run_id: d.write(planner, (w, s) => s.runs.claim(w, { id: epic, agent_label: 'producer' }))
        .run_id,
    });
    owner(d, (w, s) => s.items.setStatus(w, { id: epic, status: 'progress' }));
    expect(status(epic)).toBe('progress');
    dropAccept(release);
    close(release, claim(release));
    expect(status(epic)).toBe('done');
    expect(d.row('SELECT state, summary FROM runs WHERE id = ?', producer.run_id)).toEqual({
      state: 'finished',
      summary: `Closed ${epic} as Done with its Release ${release}`,
    });
    const event = d.row<{ summary: string }>(
      "SELECT summary FROM events WHERE item_id = ? AND type = 'item.status_changed' ORDER BY seq DESC LIMIT 1",
      epic,
    );
    expect(event.summary).toBe(`${epic} closed: its Release ${release} is done`);
  });

  it("the owner's approval of the Release's review closes the epic", () => {
    const { epic, release } = epicWithRelease();
    const lead = claim(release);
    d.write(lead, (w, s) =>
      s.humanReview.declare(w, { id: release, items: ['Open the synthetic app'] }),
    );
    d.write(lead, (w, s) => s.packets.submit(w, releasePacket(release)));
    decide(d, release, 1, approveAll(release));
    expect(status(release)).toBe('done');
    expect(status(epic)).toBe('done');
  });

  it('approval settles a single owner-review partial exit and closes the Release and epic', () => {
    const { epic, release } = epicWithRelease();
    const lead = claim(release);
    d.write(lead, (w, s) =>
      s.humanReview.declare(w, { id: release, items: ['Accept the synthetic walkthrough'] }),
    );
    d.write(lead, (w, s) => s.packets.submit(w, releasePacket(release)));
    d.write(lead, (w, s) =>
      s.runs.finish(w, {
        run_id: lead.run_id!,
        result: 'finished',
        summary: 'Waiting for owner review',
        exit: {
          outcome: 'partial',
          left: [
            {
              text: 'Owner acceptance of the walkthrough',
              why: 'The owner must decide the packet',
              needs: 'Owner approval',
              item: release,
            },
          ],
        },
      }),
    );
    expect(
      releaseGates(d.server.runtime.db, d.server.runtime.config, {
        id: release,
        epic_id: epic,
        type: 'Release',
      }),
    ).toEqual([{ gate: 'unsettled', items: [release] }]);

    decide(d, release, 1, approveAll(release));
    expect(status(release)).toBe('done');
    expect(status(epic)).toBe('done');
    const exit = d.services.views
      .itemDetail(d.read(), { id: release })
      .item.runs.find((r) => r.run_id === lead.run_id)?.exit;
    expect(exit?.settled).toMatchObject({ how: 'reviewed', by: 'owner' });
  });

  it('approval does not settle a partial exit assigned to another ticket', () => {
    const { epic, release, a } = epicWithRelease();
    const lead = claim(release);
    d.write(lead, (w, s) =>
      s.humanReview.declare(w, { id: release, items: ['Accept the synthetic walkthrough'] }),
    );
    d.write(lead, (w, s) => s.packets.submit(w, releasePacket(release)));
    d.write(lead, (w, s) =>
      s.runs.finish(w, {
        run_id: lead.run_id!,
        result: 'finished',
        summary: 'Another ticket has work left',
        exit: {
          outcome: 'partial',
          left: [{ text: 'A separate repair', why: 'Still open', needs: a, item: a }],
        },
      }),
    );
    decide(d, release, 1, approveAll(release));
    expect(status(release)).toBe('progress');
    expect(status(epic)).toBe('progress');
  });

  it('closing the epic by hand points at its Release', () => {
    const { epic, release } = epicWithRelease();
    const err = d.fails(
      OWNER_ACTOR,
      (w, s) => s.items.setStatus(w, { id: epic, status: 'done' }),
      'validation',
    );
    expect(err.message).toContain(
      `The epic closes on its own when its Release, ${release}, is done.`,
    );
  });
});

describe('what the views and agents read', () => {
  it('the epic page has its Release; cards and Pick next epic count what it waits for', () => {
    const { epic, release } = epicWithRelease();
    const a = create('Implementation', { epic, status: 'ready' });
    const bug = create('Bug', { epic, status: 'ready' });
    const page = d.services.views.itemDetail(d.read(), { id: epic });
    expect(page.release).toMatchObject({ id: release, status: 'ready', left: [a, bug].sort() });
    expect(page.release?.open_bugs.map((b) => b.id)).toEqual([bug]);
    const work = d.services.views.work(d.read(), { scope: 'TST', layout: 'board' } as never);
    expect(work.epics.find((e) => e.id === epic)?.release).toEqual({
      id: release,
      left: 2,
      open_bugs: 1,
    });
    const pick = d.services.subgraph.pickEpic(d.read(), { key: 'TST' });
    expect(pick.epics.find((p) => p.id === epic)?.release).toEqual({
      id: release,
      left: 2,
      open_bugs: 1,
    });
  });

  it("get_context gives the Release's implementer what holds it, never cut", () => {
    const { epic, release } = epicWithRelease();
    const bug = create('Bug', { epic, status: 'ready', title: 'Synthetic crash on save' });
    const ctx = d.services.context.getContext(d.read(), { id: release, budget: 'small' });
    expect(ctx.release_hold).toEqual({
      epic,
      left: 1,
      waiting_on: [bug],
      open_bugs: [{ id: bug, title: 'Synthetic crash on save', status: 'ready' }],
    });
    const text = renderResult(
      'get_context',
      { context: ctx },
      { args: { id: release }, now: d.clock.now() },
    );
    expect(text).toContain(
      `release held: the Release of ${epic} waits for 1 ticket to finish: ${bug}`,
    );
    expect(text).toContain(`- ${bug} ready · Synthetic crash on save`);
  });

  it("get_digest lists the bugs holding each epic's Release, and leaves waiting Releases out of blocked", () => {
    const { epic, release } = epicWithRelease();
    const bug = create('Bug', { epic, status: 'ready' });
    const digest = d.services.digest.get(d.read(worker), { project: 'TST' });
    expect(digest.release_bugs).toEqual({ total: 1, rows: [{ epic, release, bugs: [bug] }] });
    expect(digest.blocked.rows.map((r) => r.id)).not.toContain(release);
    const text = renderResult('get_digest', digest, { now: d.clock.now() });
    expect(text).toContain(`- ${epic} Release ${release} waits on 1 bug: ${bug}`);
  });
});
