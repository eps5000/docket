/**
 * DKT-783: a Done or Canceled ticket never holds one of its epic's run slots, and its
 * leftover lead runs end on their own: when the ticket closes, or at the next sweep for
 * tickets that closed before. Found when DKT-779's claim was refused at the epic cap
 * because Done DKT-758's lead run (worker gone without finish_run) was still stored open.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { dispatchState } from '../../src/domain/dispatcher.js';
import { runAdmission } from '../../src/domain/run-admission.js';
import { workflowProblems } from '../../src/domain/problems.js';
import { OWNER_STOPPED } from '../../src/domain/owner-stop.js';
import { NO_EXIT_WARNING } from '../../src/domain/runs.js';
import { onItemClosed } from '../../src/domain/shared-changes.js';
import { SYSTEM_ACTOR } from '../../src/domain/write.js';
import { sweepOnce } from '../../src/jobs/sweeper.js';
import { seedFreshGithubSource } from '../contract/fresh-github-source.js';
import { addProject, forceStatus, minutes, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain | undefined;
const dom = () => d!;
function start(cap = 20) {
  d = startDomain({
    seed: false,
    env: { DOCKET_EPIC_RUN_CAP: String(cap), DOCKET_RUN_ADMISSION: String(cap) },
  });
  addProject(d, 'RCP');
}
afterEach(async () => {
  await d?.cleanup();
  d = undefined;
});

const now = () => dom().clock.now().toISOString();
const ago = (m: number) => new Date(dom().clock.now().getTime() - minutes(m)).toISOString();
const worker = (label: string, run_id: string | null = null) =>
  dom().agent('codex', { label, session_id: `sess-${label}`, run_id });
const create = (type: 'Epic' | 'Implementation', epic?: string) =>
  dom().write(worker('maker'), (w, s) =>
    s.items.create(w, {
      project: 'RCP',
      type,
      title: `Synthetic ${type}`,
      priority: 2,
      status: 'planning',
      ...(epic ? { epic } : {}),
    }),
  ).id;
const epic = () => {
  const id = create('Epic');
  forceStatus(dom(), id, 'progress');
  return id;
};
const ticket = (e?: string) => {
  const id = create('Implementation', e);
  forceStatus(dom(), id, 'ready');
  return id;
};
const claim = (id: string, label: string, dispatched = false) =>
  dom().write(worker(label), (w, s) =>
    s.runs.claim(w, {
      id,
      agent_label: label,
      ...(dispatched ? { orchestrator: { name: 'orca', dispatch_id: `ctx_${id}` } } : {}),
    }),
  ).run_id;
const run = (id: string) =>
  dom().row<{ state: string; end_reason: string | null; summary: string | null }>(
    'SELECT state, end_reason, summary FROM runs WHERE id = ?',
    id,
  );
const leadOf = (item: string) =>
  dom().row<{ id: string } | undefined>(
    "SELECT id FROM runs WHERE item_id = ? AND is_lead = 1 AND state IN ('open','needs_input','parked')",
    item,
  )?.id;
const endedEvents = (runId: string) =>
  dom()
    .rows<{ summary: string; data: string }>(
      "SELECT summary, data FROM events WHERE type = 'run.ended' ORDER BY seq",
    )
    .map((e) => ({ ...e, data: JSON.parse(e.data) as Record<string, unknown> }))
    .filter((e) => e.data.run_id === runId);
const park = (runId: string, label: string) =>
  dom().write(worker(label, runId), (w, s) =>
    s.runs.park(w, { run_id: runId, reason: 'Waiting on the coordinator', waiting_on: {} }),
  );
/** A ticket closed before DKT-783: its status written, its lead left as it was. */
const closeOldWay = (id: string, status: 'done' | 'canceled' = 'done') =>
  forceStatus(dom(), id, status);
/** What the engine's Done, a scope drop and a review decision do: write the status, then onItemClosed. */
const closeLikeTheEngine = (id: string, status: 'done' | 'canceled' = 'done') => {
  forceStatus(dom(), id, status);
  dom().server.runtime.write.run(
    { actor: SYSTEM_ACTOR, operation: 'test.close', args: { id } },
    (w) => onItemClosed(w, dom().server.runtime.config, id, status),
  );
};
const exitOf = (runId: string) =>
  JSON.parse(
    dom().row<{ exit_report: string | null }>('SELECT exit_report FROM runs WHERE id = ?', runId)
      .exit_report ?? 'null',
  ) as Record<string, unknown> | null;
const LEFT = {
  text: 'Confirm the export on docket-dev.',
  why: 'docket-dev is staged later.',
  needs: 'The producer stages docket-dev.',
};
const admission = (e: string) =>
  runAdmission(dom().server.runtime.db, dom().server.runtime.config, 'RCP', e);
const finish = (lead: string, label: string) =>
  dom().write(worker(label, lead), (w, s) =>
    s.runs.finish(w, {
      run_id: lead,
      result: 'finished',
      summary: 'Merged and closed',
      exit: { outcome: 'complete' },
    }),
  ) as { run_state: string; ended_by?: string; warnings?: string[] };

describe('DKT-783 regression', () => {
  it("a Done ticket's open lead run with an expired lease doesn't take an epic slot", () => {
    start(2);
    const e = epic();
    const [done, other, next] = [ticket(e), ticket(e), ticket(e)];
    const stale = claim(done, 'rcp-done-implementer');
    claim(other, 'rcp-other-implementer');
    closeOldWay(done);
    dom()
      .sql.prepare('UPDATE runs SET lease_expires_at = ?, last_signal_at = ? WHERE id = ?')
      .run(ago(60), ago(120), stale);
    expect(claim(next, 'rcp-next-implementer')).toMatch(/^run_/);
  });
});

describe('admission skips closed tickets, whatever the run stored', () => {
  for (const status of ['done', 'canceled'] as const)
    for (const state of ['open', 'needs_input'] as const)
      it(`a lead stored ${state} on a ${status} ticket counts toward neither cap`, () => {
        start(2);
        const e = epic();
        const closed = ticket(e);
        const r = claim(closed, 'rcp-closed-implementer', true);
        dom().sql.prepare('UPDATE runs SET state = ? WHERE id = ?').run(state, r);
        expect(admission(e)).toMatchObject({ active_epic: 1, active_global: 1 });
        closeOldWay(closed, status);
        expect(admission(e)).toMatchObject({ active_epic: 0, active_global: 0 });
      });

  it("Docket's own pass and the digest don't count it either", () => {
    start(2);
    const e = epic();
    const closed = ticket(e);
    claim(closed, 'rcp-closed-implementer');
    const active = () =>
      dispatchState(dom().server.runtime.db, dom().server.runtime.config, now()).active.filter(
        (row) => row.item_id === closed,
      );
    const digestLine = () => dom().services.digest.get(dom().read(), { project: 'RCP' }).admission;
    expect(active()).toHaveLength(1);
    expect(digestLine()).toContain(`${e} 1 active`);
    closeOldWay(closed);
    expect(active()).toHaveLength(0);
    expect(digestLine()).toContain(`${e} 0 active`);
  });
});

describe('a ticket that closes ends its leftover lead runs', () => {
  it("the engine's Done after a merged PR ends the lead in the same write; its own finish_run is then recorded once", () => {
    start();
    seedFreshGithubSource(dom().server.runtime.db, now());
    const t = ticket();
    const label = 'rcp-t-implementer';
    const lead = claim(t, label);
    const child = dom().write(worker(label, lead), (w, s) =>
      s.runs.startRun(w, { id: t, parent_run_id: lead, agent_label: 'rcp-t-verifier' }),
    ).run_id;
    dom().write(worker(label, lead), (w, s) =>
      s.checklist.setChecks(w, {
        id: t,
        mode: 'patch',
        checks: [
          { provenance: 'agent', text: 'Merged build', state: 'pass', evidence: 'Build verified' },
        ],
        run_id: lead,
      }),
    );
    dom().write(worker(label, lead), (w, s) =>
      s.evidence.linkArtifact(w, {
        id: t,
        kind: 'pr',
        label: 'PR #1: build',
        state: 'merged',
        run_id: lead,
      }),
    );
    expect(dom().row<{ status: string }>('SELECT status FROM items WHERE id = ?', t).status).toBe(
      'done',
    );
    expect(run(lead)).toMatchObject({ state: 'finished', end_reason: 'finished' });
    // DKT-559 replaces the rule where a run Docket ended on close read as
    // finished even though its worker never finished.
    expect(run(lead).summary).toBe(
      `Docket ended the run because ${t} is done. Worker must call finish_run.`,
    );
    expect(endedEvents(lead)).toEqual([
      {
        summary: `Lead run of codex · ${label} ended: ${t} is done`,
        data: expect.objectContaining({
          run_id: lead,
          end_reason: 'finished',
          reason: 'ticket_closed',
          item_status: 'done',
          is_lead: true,
          from: 'open',
        }),
      },
    ]);
    expect(run(child).state).toBe('interrupted');

    // The usual order for a ticket the engine closes: its own finish comes after.
    expect(finish(lead, label)).toEqual({ run_state: 'finished', ended_by: 'ticket_closed' });
    expect(run(lead)).toMatchObject({ state: 'finished', summary: 'Merged and closed' });
    expect(exitOf(lead)).toMatchObject({ outcome: 'complete', via: 'finish' });
    // Recorded once: a repeat answers the same and writes nothing.
    const events = () => dom().row<{ n: number }>('SELECT count(*) AS n FROM events').n;
    const before = events();
    const again = dom().write(worker(label, lead), (w, s) =>
      s.runs.finish(w, {
        run_id: lead,
        result: 'finished',
        summary: 'Second try',
        exit: { outcome: 'partial', left: [LEFT] },
      }),
    );
    expect(again).toEqual({ run_state: 'finished', ended_by: 'ticket_closed' });
    expect(events()).toBe(before);
    expect(run(lead).summary).toBe('Merged and closed');
    expect(exitOf(lead)).toMatchObject({ outcome: 'complete' });
  });

  it('a parked lead and a lead whose lease ran out end too', () => {
    start();
    const e = epic();
    const [a, b] = [ticket(e), ticket(e)];
    const parked = claim(a, 'rcp-a-implementer');
    park(parked, 'rcp-a-implementer');
    const stale = claim(b, 'rcp-b-implementer');
    dom().sql.prepare('UPDATE runs SET lease_expires_at = ? WHERE id = ?').run(ago(5), stale);
    closeLikeTheEngine(a);
    closeLikeTheEngine(b);
    expect(run(parked)).toMatchObject({ state: 'finished', end_reason: 'finished' });
    expect(run(stale)).toMatchObject({ state: 'finished', end_reason: 'finished' });
    expect(endedEvents(parked)[0]?.data).toMatchObject({ reason: 'ticket_closed', from: 'parked' });
  });

  it('Canceled: the lead ends interrupted as canceled', () => {
    start();
    const t = ticket(epic());
    const lead = claim(t, 'rcp-t-implementer');
    closeLikeTheEngine(t, 'canceled');
    expect(run(lead)).toMatchObject({
      state: 'interrupted',
      end_reason: 'canceled',
      summary: `Ended: ${t} was canceled; Docket ended its run`,
    });
    expect(endedEvents(lead)[0]?.data).toMatchObject({
      reason: 'ticket_closed',
      item_status: 'canceled',
    });
  });

  it("an epic's own lead is left alone when the epic closes", () => {
    start();
    const e = epic();
    const own = leadOf(e) ?? claim(e, 'rcp-producer');
    closeLikeTheEngine(e);
    expect(run(own).state).toBe('open');
  });
});

describe('the sweep ends lead runs left on tickets closed before', () => {
  it('ends open, waiting and parked leads on closed tickets, ahead of the lease sweep', () => {
    start();
    const e = epic();
    const [a, b, c, open] = [ticket(e), ticket(e), ticket(e), ticket(e)];
    const expired = claim(a, 'rcp-a-implementer');
    const waiting = claim(b, 'rcp-b-implementer');
    dom().sql.prepare("UPDATE runs SET state = 'needs_input' WHERE id = ?").run(waiting);
    const parked = claim(c, 'rcp-c-implementer');
    park(parked, 'rcp-c-implementer');
    const working = claim(open, 'rcp-open-implementer');
    closeOldWay(a);
    closeOldWay(b, 'canceled');
    closeOldWay(c);
    dom().sql.prepare('UPDATE runs SET lease_expires_at = ? WHERE id = ?').run(ago(5), expired);
    const swept = sweepOnce(dom().server.runtime);
    expect([...swept.closed].sort()).toEqual([expired, waiting, parked].sort());
    expect(swept.interrupted).toEqual([]);
    expect(run(expired)).toMatchObject({ state: 'finished', end_reason: 'finished' });
    expect(run(waiting)).toMatchObject({ state: 'interrupted', end_reason: 'canceled' });
    expect(run(parked)).toMatchObject({ state: 'finished', end_reason: 'finished' });
    expect(run(working)).toMatchObject({ state: 'open', end_reason: null });
    for (const r of [expired, waiting, parked])
      expect(endedEvents(r)[0]?.data).toMatchObject({ reason: 'ticket_closed' });
    expect(sweepOnce(dom().server.runtime).closed).toEqual([]);
  });
});

describe("the run's own finish_run after the close ended it", () => {
  it('before the sweep reached it: the call ends it as closed first, then records the finish', () => {
    start();
    const t = ticket(epic());
    const lead = claim(t, 'rcp-t-implementer');
    closeOldWay(t);
    dom().clock.advance(dom().server.runtime.config.leaseMs + minutes(1));
    const out = dom().write(worker('rcp-t-implementer', lead), (w, s) =>
      s.runs.finish(w, { run_id: lead, result: 'finished', summary: 'Done' }),
    ) as { run_state: string; ended_by?: string; warnings?: string[] };
    expect(out).toEqual({
      run_state: 'finished',
      ended_by: 'ticket_closed',
      warnings: [NO_EXIT_WARNING],
    });
    expect(endedEvents(lead).map((e) => e.data.reason)).toEqual(['ticket_closed']);
    expect(run(lead).summary).toBe('Done');
  });

  it("a partial exit is recorded and reaches the producer's digest", () => {
    start();
    const t = ticket(epic());
    const lead = claim(t, 'rcp-t-implementer');
    closeLikeTheEngine(t);
    const out = dom().write(worker('rcp-t-implementer', lead), (w, s) =>
      s.runs.finish(w, {
        run_id: lead,
        result: 'finished',
        summary: 'Merged; dev check left',
        exit: { outcome: 'partial', left: [LEFT] },
      }),
    );
    expect(out).toEqual({ run_state: 'finished', ended_by: 'ticket_closed' });
    expect(exitOf(lead)).toMatchObject({ outcome: 'partial', via: 'finish' });
    expect(
      dom().rows("SELECT 1 FROM events WHERE item_id = ? AND type = 'run.finished_partly'", t),
    ).toHaveLength(1);
    expect(
      dom().services.digest.get(dom().read(), { project: 'RCP' }).finished_partly,
    ).toMatchObject({ total: 1, rows: [{ item_id: t, run_id: lead, via: 'finish' }] });
  });

  it('a resource still declared is warned about, as any finish is', () => {
    start();
    const t = ticket(epic());
    const lead = claim(t, 'rcp-t-implementer');
    dom().write(worker('rcp-t-implementer', lead), (w, s) =>
      s.runs.updateResources(w, {
        run_id: lead,
        resources_started: [{ kind: 'dev_server', label: 'dev server :5173', locator: ':5173' }],
      } as never),
    );
    closeLikeTheEngine(t);
    expect(finish(lead, 'rcp-t-implementer')).toEqual({
      run_state: 'finished',
      ended_by: 'ticket_closed',
      warnings: ['1 resource still declared: dev server :5173'],
    });
  });

  it('a run that ended for another reason keeps the run-ended conflict, also once its ticket closed', () => {
    start();
    const t = ticket(epic());
    const lead = claim(t, 'rcp-t-implementer');
    dom().clock.advance(dom().server.runtime.config.leaseMs + minutes(1));
    sweepOnce(dom().server.runtime);
    expect(run(lead).end_reason).toBe('lease_expired');
    const refused = () =>
      dom().fails(
        worker('rcp-t-implementer', lead),
        (w, s) => s.runs.finish(w, { run_id: lead, result: 'finished', summary: 'Done' }),
        'conflict',
      );
    refused();
    closeLikeTheEngine(t);
    expect(refused().message).toMatch(/has ended \(lease expired\)/);
  });

  it('a run that finished itself before the close keeps the run-ended conflict', () => {
    start();
    const t = ticket(epic());
    const lead = claim(t, 'rcp-t-implementer');
    finish(lead, 'rcp-t-implementer');
    closeLikeTheEngine(t);
    const again = dom().fails(
      worker('rcp-t-implementer', lead),
      (w, s) => s.runs.finish(w, { run_id: lead, result: 'finished', summary: 'Again' }),
      'conflict',
    );
    expect(again.message).toMatch(/has ended \(finished\)/);
    expect(run(lead).summary).not.toMatch(/Again/);
  });

  describe("and the owner's stop", () => {
    const stoppedDispatch = (item: string, runId: string) => {
      dom()
        .sql.prepare(
          "INSERT INTO worker_machines (id,name,kind,state,slots,sort) VALUES ('wm_local','This PC','local','ready',2,0)",
        )
        .run();
      dom()
        .sql.prepare(
          `INSERT INTO dispatches (id,project_key,item_id,role,run_id,machine_id,agent,state,reason,requested_by,created_at,stopped_by_owner_at)
           VALUES ('dp_stopped','RCP',?,'implementer',?,'wm_local','codex','working','Working','docket',?,?)`,
        )
        .run(item, runId, now(), now());
    };

    it('a run the close ended is finished as its own, ahead of the stop', () => {
      start();
      const t = ticket(epic());
      const lead = claim(t, 'rcp-t-implementer');
      stoppedDispatch(t, lead);
      closeLikeTheEngine(t);
      expect(finish(lead, 'rcp-t-implementer')).toEqual({
        run_state: 'finished',
        ended_by: 'ticket_closed',
      });
    });

    it('a parked lead the stop holds, on a ticket closed before the sweep reached it, still gets the stop', () => {
      start();
      const t = ticket(epic());
      const lead = claim(t, 'rcp-t-implementer');
      park(lead, 'rcp-t-implementer');
      stoppedDispatch(t, lead);
      closeOldWay(t);
      expect(
        dom().fails(
          worker('rcp-t-implementer', lead),
          (w, s) => s.runs.finish(w, { run_id: lead, result: 'finished', summary: 'Done' }),
          'conflict',
        ).message,
      ).toContain(OWNER_STOPPED);
    });
  });
});

describe('existing rows, on a copy: DKT-758, DKT-450 and DKT-634', () => {
  it('the first sweep ends exactly those three; nothing else changes', () => {
    start();
    const e = epic();
    const [t758, t450, t634, inProgress, parkedOpen, readyParked, finishedDone] = Array.from(
      { length: 7 },
      () => ticket(e),
    ) as [string, string, string, string, string, string, string];
    // DKT-758: open, no orchestrator; its last signal an hour before its lease ran out.
    const run758 = claim(t758, 'dkt-758-implementer');
    // DKT-450: parked, waiting on the coordinator, with a partial exit report.
    const run450 = claim(t450, 'dkt-450-implementer', true);
    dom().write(worker('dkt-450-implementer', run450), (w, s) =>
      s.runs.park(w, {
        run_id: run450,
        reason: 'PR merged; producer owns docket-dev staging and ticket closeout.',
        waiting_on: { coordinator: true },
        exit: {
          outcome: 'partial',
          left: [
            {
              text: 'Confirm GET /api/workers read-only on docket-dev.',
              why: 'The producer stages docket-dev later.',
              needs: 'Producer stages docket-dev.',
            },
          ],
        },
      } as never),
    );
    // DKT-634: parked with no wait.
    const run634 = claim(t634, 'dkt-634-implementer', true);
    park(run634, 'dkt-634-implementer');
    // Controls that must not change.
    const working = claim(inProgress, 'rcp-working-implementer');
    const parkedOnOpen = claim(parkedOpen, 'rcp-parked-implementer');
    park(parkedOnOpen, 'rcp-parked-implementer');
    const parkedOnReady = claim(readyParked, 'rcp-ready-implementer');
    park(parkedOnReady, 'rcp-ready-implementer');
    forceStatus(dom(), readyParked, 'ready');
    const finished = claim(finishedDone, 'rcp-finished-implementer');
    dom().write(worker('rcp-finished-implementer', finished), (w, s) =>
      s.runs.finish(w, { run_id: finished, result: 'finished', summary: 'Done' }),
    );
    for (const id of [t758, t450, t634, finishedDone]) closeOldWay(id);
    const doneEpic = epic();
    const doneEpicLead = leadOf(doneEpic) ?? claim(doneEpic, 'rcp-producer-2');
    forceStatus(dom(), doneEpic, 'done');
    dom().clock.advance(minutes(30));
    dom()
      .sql.prepare('UPDATE runs SET lease_expires_at = ?, last_signal_at = ? WHERE id = ?')
      .run(ago(5), ago(65), run758);
    // Keep the controls' own leases current, so only the rule under test can end anything.
    dom()
      .sql.prepare(
        "UPDATE runs SET lease_expires_at = ? WHERE state IN ('open','needs_input') AND id != ?",
      )
      .run(new Date(dom().clock.now().getTime() + minutes(60)).toISOString(), run758);

    const snapshot = () =>
      new Map(
        dom()
          .rows<Record<string, unknown> & { id: string }>('SELECT * FROM runs ORDER BY id')
          .map((row) => [row.id, JSON.stringify(row)]),
      );
    const before = snapshot();
    const swept = sweepOnce(dom().server.runtime);
    expect([...swept.closed].sort()).toEqual([run758, run450, run634].sort());
    const after = snapshot();
    for (const [id, row] of before)
      if (![run758, run450, run634].includes(id)) expect(after.get(id), id).toBe(row);
    for (const r of [run758, run450, run634])
      expect(run(r)).toMatchObject({ state: 'finished', end_reason: 'finished' });
    expect(
      dom().row<{ exit_report: string | null }>('SELECT exit_report FROM runs WHERE id = ?', run450)
        .exit_report,
    ).toContain('Confirm GET /api/workers');
    expect(run(working).state).toBe('open');
    expect(run(parkedOnOpen).state).toBe('parked');
    expect(run(parkedOnReady).state).toBe('parked');
    expect(run(doneEpicLead).state).toBe('open');
  });
});

describe('limits of the rule', () => {
  it('a live lead on a ticket closed the old way still finishes as itself', () => {
    start();
    const t = ticket(epic());
    const lead = claim(t, 'rcp-t-implementer');
    closeOldWay(t);
    const out = finish(lead, 'rcp-t-implementer');
    expect(out).toEqual({ run_state: 'finished' });
    expect(run(lead).summary).toContain('Merged and closed');
    expect(endedEvents(lead).map((e) => e.data.reason)).toEqual([undefined]);
  });

  it("a closed ticket's run that can't be ended is a cleanup Problem, cleared when it no longer applies", () => {
    start();
    const e = epic();
    const [good, bad] = [ticket(e), ticket(e)];
    const goodRun = claim(good, 'rcp-good-implementer');
    const badRun = claim(bad, 'rcp-bad-implementer');
    closeOldWay(good);
    closeOldWay(bad);
    dom()
      .sql.prepare(
        `CREATE TRIGGER block_bad BEFORE UPDATE ON runs WHEN OLD.id = '${badRun}'
         BEGIN SELECT RAISE(ABORT, 'controlled failure'); END`,
      )
      .run();
    const problems = () =>
      workflowProblems(dom().server.runtime.db, () => true).filter(
        (p) => p.kind === 'cleanup_failed',
      );
    expect(sweepOnce(dom().server.runtime).closed).toEqual([goodRun]);
    sweepOnce(dom().server.runtime);
    expect(problems()).toHaveLength(1);
    expect(problems()[0]).toMatchObject({ item_id: bad, run_id: badRun });
    expect(problems()[0]!.reason).toContain("could not end its closed ticket's leftover lead run");
    // The owner reopens the ticket: the run is no longer the sweep's, so the Problem goes.
    forceStatus(dom(), bad, 'progress');
    sweepOnce(dom().server.runtime);
    expect(problems()).toEqual([]);
    expect(run(badRun).state).toBe('open');
  });
});
