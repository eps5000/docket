/**
 * DKT-367 (FR-004, FR-005, FR-008, FR-012): the item read carries a ticket's
 * actuals, loaded from the rows Docket records (status events, lead claims,
 * pushed commits, PR facts and queue events, deploy artifacts, usage turns),
 * with no write.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { itemDetailResponse } from '@docket/shared';
import { OWNER_ACTOR, type Actor } from '../../src/domain/write.js';
import { addProject, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
let agent: Actor;
const HOUR = 3_600_000;

beforeEach(() => {
  d = startDomain({ seed: false, now: new Date('2026-12-09T00:00:00.000Z') });
  addProject(d, 'DKT');
  agent = d.agent('claude', { label: 'dkt-1-implementer' });
});
afterEach(() => d.cleanup());

const at = () => d.clock.now().toISOString();
const later = (hours: number) => d.clock.advance(hours * HOUR);
/** A historical status move: the row and its status event (a fixture, not the workflow writer). */
const move = (id: string, status: string) =>
  d.write(OWNER_ACTOR, (w) => {
    const old = d.row<{ status: string }>('SELECT status FROM items WHERE id = ?', id).status;
    d.sql.prepare('UPDATE items SET status = ? WHERE id = ?').run(status, id);
    w.event({
      type: 'item.status_changed',
      summary: `${id} moved to ${status}`,
      item_id: id,
      project_key: 'DKT',
      data: { status: { old, new: status } },
    });
  });
const create = (title: string, extra: Record<string, unknown> = {}) =>
  d.write(OWNER_ACTOR, (w, s) =>
    s.items.create(w, {
      project: 'DKT',
      type: 'Implementation',
      title,
      priority: 2,
      status: 'planning',
      estimate: { build: 1, review: 0.5, land: 0.25 },
      ...extra,
    } as never),
  ).id;

function insertPr(
  id: string,
  item: string,
  opened: string,
  merged: string | null,
  lines: [number, number] | null,
) {
  d.sql
    .prepare(
      `INSERT INTO github_prs (id,repo,number,title,head_branch,state,draft,head_sha,merged_at,ci,
         additions,deletions,opened_at,remote_updated_at,created_at,updated_at)
       VALUES (?,?,?,?,?,?,0,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      id,
      'eps5000/docket',
      Number(id.split('#')[1]),
      'PR',
      `eps5000/${item.toLowerCase()}`,
      merged ? 'merged' : 'open',
      'a'.repeat(40),
      merged,
      'passed',
      lines?.[0] ?? null,
      lines?.[1] ?? null,
      opened,
      at(),
      at(),
      at(),
    );
  d.sql
    .prepare(
      'INSERT INTO github_pr_links (id,pr_id,item_id,kind,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    )
    .run(`${id}|${item}`, id, item, 'primary', at(), at());
}
const queue = (pr: string, kind: 'entered' | 'left', when: string) =>
  d.sql
    .prepare(
      `INSERT INTO github_pr_queue_events (id,pr_id,kind,at,source,created_at,updated_at)
       VALUES (?,?,?,?,'mergify_label',?,?)`,
    )
    .run(`${pr}|${kind}|${when}`, pr, kind, when, when, when);
const turn = (key: string, item: string, output: number) =>
  d.sql
    .prepare(
      `INSERT INTO usage_turns (key,project_key,item_id,link,client,session_id,at,workspace,model,
         fresh_input,cached_input,cache_write,cache_write_1h,output,received_at)
       VALUES (?,?,?,'ticket','claude-code',?,?,'c:/work',?,0,0,0,0,?,?)`,
    )
    .run(key, 'DKT', item, `sess_${key}`, at(), 'claude-sonnet-4-5', output, at());

const actualsOf = (id: string) => {
  const detail = d.services.views.itemDetail(d.read(), { id });
  // The read stays inside the route's response contract.
  itemDetailResponse.parse(detail);
  return detail.actuals;
};

describe('DKT-367 item read actuals', () => {
  it('computes a closed ticket’s phases from its recorded history', () => {
    const id = create('Ticket');
    move(id, 'ready');
    const readyAt = at();
    later(1);
    const run_id = d.write(agent, (w, s) =>
      s.runs.claim(w, { id, agent_label: 'dkt-1-implementer' }),
    ).run_id;
    const lead = { ...agent, run_id };
    later(0.5);
    d.write(lead, (w, s) =>
      s.runs.park(w, { run_id, reason: 'Waiting.', waiting_on: { orchestrator: true } }),
    );
    later(0.25);
    d.write(lead, (w, s) => s.runs.resume(w, { run_id } as never));
    later(0.25);
    const opened = at();
    d.write(lead, (w, s) => s.evidence.reportCommit(w, { id, sha: 'a1a1a1a', pushed: true }));
    later(0.5);
    d.write(lead, (w, s) => s.evidence.reportCommit(w, { id, sha: 'b2b2b2b', pushed: true }));
    later(0.5);
    const entered = at();
    later(0.25);
    const merged = at();
    insertPr('eps5000/docket#1', id, opened, merged, [300, 50]);
    queue('eps5000/docket#1', 'entered', entered);
    queue('eps5000/docket#1', 'left', merged);
    later(0.25);
    d.write(OWNER_ACTOR, (w, s) =>
      s.evidence.linkArtifact(w, { id, kind: 'deploy', label: 'prod', state: 'verified' }),
    );
    // Cost: the usage source on, a turn on the ticket.
    d.write(OWNER_ACTOR, (w, s) =>
      s.usage.setSettings(w, { enabled: true, coordinator_folders: [] }),
    );
    turn('t1', id, 1_000_000);
    later(0.25);
    d.sql.prepare("UPDATE runs SET state = 'finished' WHERE id = ?").run(run_id);
    move(id, 'done');

    const before = d.row<{ n: number }>('SELECT count(*) AS n FROM events').n;
    const a = actualsOf(id)!;
    // Reading writes nothing (FR-012).
    expect(d.row<{ n: number }>('SELECT count(*) AS n FROM events').n).toBe(before);
    expect(a.ended).toBe('done');
    expect(a.phases.wait).toMatchObject({ state: 'done', start: readyAt, hours: 1 });
    expect(a.phases.build).toMatchObject({ state: 'done', end: opened, hours: 1, band: 'on' });
    expect(a.phases.review).toMatchObject({ state: 'done', end: entered, hours: 1, band: 'over' });
    expect(a.phases.land).toMatchObject({ state: 'done', end: merged, hours: 0.25, band: 'on' });
    expect(a.phases.release).toMatchObject({ state: 'done', hours: 0.25, reason: null });
    expect(a.phases.total).toMatchObject({ state: 'done', hours: 2.75 });
    expect(a.review_rounds).toEqual({ value: 2, reason: null });
    expect(a.dequeues).toEqual({ value: 0, reason: null });
    expect(a.changed_lines).toEqual({ value: 350, reason: null });
    expect(a.parked_hours).toBe(0.25);
    expect(a.cost.usd).toBeGreaterThan(0);
    expect(a.cost.reason).toBeNull();
  });

  it('shows an open ticket’s actuals so far, with the open phase running', () => {
    const id = create('Open ticket');
    move(id, 'ready');
    later(0.5);
    d.write(agent, (w, s) => s.runs.claim(w, { id, agent_label: 'dkt-1-implementer' }));
    later(2);
    const a = actualsOf(id)!;
    expect(a.ended).toBeNull();
    expect(a.phases.wait).toMatchObject({ state: 'done', hours: 0.5 });
    expect(a.phases.build).toMatchObject({ state: 'running', hours: 2, band: null });
    expect(a.phases.review.state).toBe('not_started');
    expect(a.phases.total).toMatchObject({ state: 'running', hours: 2 });
    expect(a.cost).toEqual({ usd: null, reason: 'usage collection is off', unpriced_tokens: 0 });
  });

  it('reads an older collector’s PR as queue facts unavailable and has no actuals on an epic', () => {
    const id = create('Old facts');
    move(id, 'ready');
    d.write(agent, (w, s) => s.runs.claim(w, { id, agent_label: 'dkt-1-implementer' }));
    const opened = at();
    later(1);
    insertPr('eps5000/docket#2', id, opened, at(), null);
    const a = actualsOf(id)!;
    expect(a.phases.review).toMatchObject({ state: 'unknown', reason: 'queue facts unavailable' });
    expect(a.changed_lines).toEqual({ value: null, reason: 'changed lines not collected' });

    const epic = d.write(OWNER_ACTOR, (w, s) =>
      s.items.create(w, { project: 'DKT', type: 'Epic', title: 'Epic', priority: 2 } as never),
    ).id;
    expect(actualsOf(epic)).toBeUndefined();
  });

  it('prices only the ticket’s own turns, which include its child runs’, as usage.item does', () => {
    const id = create('Parent');
    const other = create('Helper target');
    move(id, 'ready');
    const run_id = d.write(agent, (w, s) =>
      s.runs.claim(w, { id, agent_label: 'dkt-1-implementer' }),
    ).run_id;
    d.write(OWNER_ACTOR, (w, s) =>
      s.usage.setSettings(w, { enabled: true, coordinator_folders: [] }),
    );
    turn('own', id, 1_000_000);
    turn('unrelated', other, 1_000_000);
    const alone = actualsOf(id)!.cost.usd!;
    expect(alone).toBeGreaterThan(0);
    // A child run of the lead touched another item: that item's turns stay its own.
    d.sql
      .prepare(
        `INSERT INTO runs (id,item_id,parent_run_id,client,is_lead,state,last_signal_at,last_signal_kind,version,created_at,updated_at)
         SELECT 'run_child', ?, id, client, 0, 'finished', last_signal_at, last_signal_kind, 1, created_at, updated_at
         FROM runs WHERE id = ?`,
      )
      .run(other, run_id);
    expect(actualsOf(id)!.cost.usd).toBeCloseTo(alone, 6);
    // A child run on the ticket itself: its turns carry the ticket's id.
    turn('child', id, 1_000_000);
    expect(actualsOf(id)!.cost.usd).toBeCloseTo(alone * 2, 6);
  });
});
