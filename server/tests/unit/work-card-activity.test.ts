/**
 * DKT-135 (UI_SPEC §5 "Activity lines"; BUILD_SPEC §5.51): one activity
 * reading for Work, Map and item detail. Each scenario goes through the real
 * write path and asserts the Work card, the item page and the epic map's
 * child card carry the identical reading (FR-010), that only fresh observed
 * agent evidence earns the live mark (FR-002), and that no card says only
 * "reported" (FR-003).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DOCKET_DEFAULT,
  type CardActivity,
  type CardGithub,
  type FactExpr,
  type NextActionRule,
} from '@docket/shared';
import type { Actor } from '../../src/domain/write.js';
import { activityFactsOf, cardActivityOf } from '../../src/domain/work-card-activity.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { minutes, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
let worker: Actor;
let runId: string;

beforeEach(() => {
  d = startDomain();
  worker = d.agent('claude', { label: 'worker-1' });
  runId = d.write(worker, (w, s) =>
    s.runs.claim(w, { id: 'RCP-17', agent_label: 'worker-1' }),
  ).run_id;
  worker = { ...worker, run_id: runId };
});
afterEach(() => d.cleanup());

/** A fresh same-session MCP signal: what the MCP layer records on the run's own call. */
const observe = (kind: 'session' | 'orca' = 'session') =>
  kind === 'session'
    ? d.sql
        .prepare("UPDATE runs SET last_signal_at = ?, last_signal_kind = 'session' WHERE id = ?")
        .run(d.clock.now().toISOString(), runId)
    : d.sql
        .prepare('UPDATE runs SET orca_presence_at = ? WHERE id = ?')
        .run(d.clock.now().toISOString(), runId);
const declare = (phase: string, check_in_minutes?: number) =>
  d.write(worker, (w, s) =>
    s.runs.declareActivity(w, {
      run_id: runId,
      phase,
      ...(check_in_minutes ? { check_in_minutes } : {}),
    } as never),
  );

/** The reading on Work, on the item page and on its epic's map; they must be identical. */
function reading(id: string, epic: string | null = 'RCP-1'): CardActivity | null {
  // Put each state-matrix subject on a real label page, including DOC cases.
  const project = id.split('-')[0]!;
  const label = project === 'DOC' ? 'api-docs' : 'ui-refresh';
  const now = d.clock.now().toISOString();
  d.sql
    .prepare(
      `INSERT OR IGNORE INTO item_labels (id, item_id, label_id, created_at, updated_at)
       SELECT ?, ?, id, ?, ? FROM labels WHERE project_key = ? AND name = ?`,
    )
    .run(`il_dkt182_${id}`, id, now, now, project, label);
  const work = d.services.views.work(d.read(), { scope: 'all', layout: 'board' } as never);
  const workItem = work.items.find((i) => i.id === id);
  const onWork = workItem?.activity ?? null;
  const onDetail = d.services.views.itemDetail(d.read(), { id }).card_activity ?? null;
  expect(onDetail).toEqual(onWork);
  const onLabel = d.services.views
    .labelPage(d.read(), { project, name: label })
    .by_epic.flatMap((group) => group.items)
    .find((item) => item.id === id);
  expect(onLabel, `${id} appears on its label page`).toBeDefined();
  expect(onLabel?.activity, `${id} label activity`).toEqual(onWork);
  expect(onLabel?.wait, `${id} label dependency wait`).toEqual(workItem?.wait);
  if (epic) {
    const onMap = d.services.views
      .itemDetail(d.read(), { id: epic })
      .children.find((c) => c.id === id)?.activity;
    expect(onMap).toEqual(onWork);
  }
  return onWork;
}

const lines = (a: CardActivity | null) => ({
  kind: a?.kind,
  live: a?.live,
  line1: a?.line1.text,
  line2: a?.line2.map((p) => p.text),
});

describe('the state matrix on Work, Map and item detail', () => {
  it('live implementation: the live mark, its observed source and age', () => {
    declare('implementing');
    observe();
    const a = reading('RCP-17');
    expect(lines(a)).toEqual({
      kind: 'live',
      live: true,
      line1: 'Live · Implementing',
      line2: ['Session'],
    });
    expect(a!.line2[0]!.age).toBe(d.clock.now().toISOString());
    expect(a!.details.map((r) => r.label)).toEqual(
      expect.arrayContaining(['Status', 'Observed', 'Declared', 'Docket checked']),
    );
  });

  it('live checks with a check-in: Orca presence is observed too, and the next check-in shows', () => {
    declare('checks', 10);
    observe('orca');
    const a = reading('RCP-17');
    expect(lines(a)).toEqual({
      kind: 'live',
      live: true,
      line1: 'Live · Running checks',
      line2: ['Orca', 'next'],
    });
    expect(a!.line2[1]!.clock).toBe(new Date(d.clock.now().getTime() + minutes(10)).toISOString());
  });

  it('a quiet declared CI wait is named with its source and check-in, without the live mark', () => {
    declare('ci', 20);
    d.clock.advance(minutes(5));
    const a = reading('RCP-17');
    expect(lines(a)).toEqual({
      kind: 'waiting',
      live: false,
      line1: 'Waiting for PR CI',
      line2: ['Agent claim', 'check-in'],
    });
    expect(a!.line1.age).toBeDefined();
  });

  it('quiet work is unknown: the claim stays attributed, never Live and never "reported" alone', () => {
    declare('implementing');
    d.clock.advance(minutes(5));
    const a = reading('RCP-17');
    expect(lines(a)).toMatchObject({
      kind: 'unknown',
      live: false,
      line1: 'Current activity unknown',
    });
    expect(a!.line2[0]!.text).toBe('Agent claim');
    expect(JSON.stringify([a!.line1, a!.line2])).not.toMatch(/reported/i);
  });

  it('a handoff names the producer and its pickup; past it, the pickup is late', () => {
    declare('handoff', 10);
    d.clock.advance(minutes(3));
    expect(lines(reading('RCP-17'))).toEqual({
      kind: 'waiting',
      live: false,
      line1: 'Waiting on producer',
      line2: ['Agent claim', 'pickup'],
    });
    // DKT-136: nobody picked it up by its check-in, so it is a confirmed missed pickup: Blocked,
    // with its triage owner from the producer-first route.
    d.clock.advance(minutes(12));
    const late = reading('RCP-17');
    expect(lines(late)).toMatchObject({
      kind: 'blocked',
      live: false,
      line1: 'Blocked · pickup missed',
    });
    expect(late!.line2[0]).toMatchObject({ text: 'Docket' });
    expect(late!.line2[1]!.text).toMatch(/^(producer checking|coordinator checking|owner next)$/);
    expect(late!.details.find((r) => r.label === 'Problem')?.text).toBe(
      'Handoff not picked up since its check-in',
    );
    // Any work on the ticket by someone else is the pickup: it is no longer Blocked.
    d.write(d.agent('codex', { label: 'producer' }), (w, s) =>
      s.evidence.addNote(w, { id: 'RCP-17', text: 'Picked up the merge.' }),
    );
    // DKT-136 sees it picked up; the card says so instead of "Waiting on producer".
    expect(lines(reading('RCP-17'))).toEqual({
      kind: 'waiting',
      live: false,
      line1: 'Handoff picked up',
      line2: ['Agent claim'],
    });
  });

  it('quiet work inside its check-in shows the check-in time, never "late" (review finding 1a)', () => {
    declare('implementing', 30);
    d.clock.advance(minutes(5));
    const a = reading('RCP-17');
    expect(lines(a)).toEqual({
      kind: 'unknown',
      live: false,
      line1: 'Current activity unknown',
      line2: ['Agent claim', 'check-in'],
    });
    expect(a!.line2[1]!.clock).toBe(new Date(d.clock.now().getTime() + minutes(25)).toISOString());
  });

  it('a check-in met by a later signal is not late (review finding 1b)', () => {
    declare('implementing', 10);
    d.clock.advance(minutes(12));
    observe();
    d.clock.advance(minutes(5));
    const a = reading('RCP-17');
    expect(lines(a)).toEqual({
      kind: 'unknown',
      live: false,
      line1: 'Current activity unknown',
      line2: ['Agent claim'],
    });
    expect(JSON.stringify(a!.line2)).not.toContain('late');
  });

  it('a park whose wait has cleared reads the same on Work, the item page and the map (finding 2)', () => {
    const until = new Date(d.clock.now().getTime() + minutes(2)).toISOString();
    d.write(worker, (w, s) =>
      s.runs.park(w, { run_id: runId, reason: 'Wait a moment', waiting_on: { until } } as never),
    );
    d.clock.advance(minutes(5));
    expect(lines(reading('RCP-17'))).toEqual({
      kind: 'on_hold',
      live: false,
      line1: 'On hold · can resume',
      line2: ['Docket', 'worker next'],
    });
  });

  it('a story between workers reads the same on Work, the item page and the map (finding 3)', () => {
    d.write(worker, (w, s) => s.runs.release(w, { id: 'RCP-17', run_id: runId, reason: 'x' }));
    const producer = d.agent('codex', { label: 'p-claim' });
    const id = d.write(producer, (w, s) =>
      s.runs.claim(w, { id: 'RCP-17', agent_label: 'w2', producer: 'p1' }),
    ).run_id;
    d.write({ ...producer, run_id: id }, (w, s) =>
      s.runs.release(w, { id: 'RCP-17', run_id: id, reason: 'Slice done' }),
    );
    expect(lines(reading('RCP-17'))).toEqual({
      kind: 'waiting',
      live: false,
      line1: 'Waiting on producer',
      line2: ['Docket', 'producer next'],
    });
  });

  it('a claimed parent epic has its own reading alongside its tickets', () => {
    const work = d.services.views.work(d.read(), { scope: 'all', layout: 'board' } as never);
    const epic = work.epics.find((e) => e.id === 'RCP-1')!;
    expect(epic.lead).not.toBeNull();
    expect(epic.activity).not.toBeNull();
    expect(d.services.views.itemDetail(d.read(), { id: 'RCP-1' }).card_activity).not.toBeNull();
  });

  it('Work Epic card carries the same engine workflow state at the release boundary', () => {
    d.sql
      .prepare(
        "UPDATE items SET status = 'done' WHERE epic_id = 'RCP-1' AND type NOT IN ('Epic', 'Release')",
      )
      .run();
    const work = d.services.views.work(d.read(), { scope: 'all', layout: 'board' } as never);
    const epic = work.epics.find((e) => e.id === 'RCP-1')!;
    const expected = evaluate(d.server.runtime.db, 'RCP-1', d.clock.now().toISOString(), {
      config: d.server.runtime.config,
    });
    expect(expected.substatus).toBe('release_checks');
    expect(expected.pending_steps).toContainEqual(
      expect.objectContaining({ kind: 'production_smoke' }),
    );
    expect(epic.workflow_state).toEqual(expected);
  });

  it('projects a release wait even when the stored Epic status disagrees with the engine', () => {
    d.sql.prepare("UPDATE items SET status = 'ready' WHERE id = 'RCP-1'").run();
    d.sql
      .prepare(
        "UPDATE items SET status = 'done' WHERE epic_id = 'RCP-1' AND type NOT IN ('Epic', 'Release')",
      )
      .run();
    const epic = d.services.views
      .work(d.read(), { scope: 'all', layout: 'board' } as never)
      .epics.find((e) => e.id === 'RCP-1')!;
    const expected = evaluate(d.server.runtime.db, 'RCP-1', d.clock.now().toISOString(), {
      config: d.server.runtime.config,
    });
    expect(expected.pending_steps).toContainEqual(
      expect.objectContaining({ kind: 'production_smoke' }),
    );
    expect(epic.workflow_state).toEqual(expected);
  });

  it('projects the engine state when the only non-archived build children are canceled', () => {
    d.sql
      .prepare(
        "UPDATE items SET status = 'canceled' WHERE epic_id = 'RCP-1' AND type NOT IN ('Epic', 'Release')",
      )
      .run();
    const epic = d.services.views
      .work(d.read(), { scope: 'all', layout: 'board' } as never)
      .epics.find((e) => e.id === 'RCP-1')!;
    const expected = evaluate(d.server.runtime.db, 'RCP-1', d.clock.now().toISOString(), {
      config: d.server.runtime.config,
    });
    expect(expected.pending_steps).toContainEqual(
      expect.objectContaining({ kind: 'production_smoke' }),
    );
    expect(epic.workflow_state).toEqual(expected);
  });

  it('clears the Work Epic pending step after evidenced Production smoke', () => {
    d.sql
      .prepare(
        "UPDATE items SET status = 'done' WHERE epic_id = 'RCP-1' AND type NOT IN ('Epic', 'Release')",
      )
      .run();
    const ticket = d.sql
      .prepare(
        "SELECT id FROM items WHERE epic_id = 'RCP-1' AND type NOT IN ('Epic', 'Release') LIMIT 1",
      )
      .get() as { id: string };
    const at = d.clock.now().toISOString();
    const head = 'a'.repeat(40);
    d.sql
      .prepare(
        "INSERT INTO github_prs (id, repo, number, title, head_branch, state, head_sha, merged_sha, ci, opened_at, remote_updated_at, merged_at, created_at, updated_at) VALUES ('test/work-smoke#1', 'test/work-smoke', 1, 'Build', 'build', 'merged', ?, ?, 'passed', ?, ?, ?, ?, ?)",
      )
      .run(head, 'b'.repeat(40), at, at, at, at, at);
    d.sql
      .prepare(
        "INSERT INTO github_pr_links (id, pr_id, item_id, kind, created_at, updated_at) VALUES ('test/work-smoke#1|ticket', 'test/work-smoke#1', ?, 'primary', ?, ?)",
      )
      .run(ticket.id, at, at);
    d.sql
      .prepare(
        "INSERT INTO agent_checks (id, item_id, position, text, state, evidence, added_by, created_at, updated_at) VALUES ('test/work-smoke-check', 'RCP-1', 0, 'Production smoke on the deployed release', 'pass', ?, 'test', ?, ?)",
      )
      .run(`Commit ${head}; deployed version 0.4.1-dev.626; smoke passed`, at, at);
    const epic = d.services.views
      .work(d.read(), { scope: 'all', layout: 'board' } as never)
      .epics.find((e) => e.id === 'RCP-1')!;
    const expected = evaluate(d.server.runtime.db, 'RCP-1', d.clock.now().toISOString(), {
      config: d.server.runtime.config,
    });
    expect(expected.pending_steps).toEqual([]);
    expect(epic.workflow_state).toEqual(expected);
  });

  it('every default Epic action with pending steps requires the batched release boundary fact', () => {
    const hasPending = (action: NextActionRule): boolean =>
      action !== null &&
      typeof action !== 'string' &&
      ('if' in action
        ? hasPending(action.then) || hasPending(action.else)
        : action.pending_steps.length > 0);
    const guarantees = (expr: FactExpr): boolean =>
      typeof expr === 'string'
        ? expr === 'all_build_tickets_done'
        : 'all' in expr
          ? expr.all.some(guarantees)
          : 'any' in expr
            ? expr.any.every(guarantees)
            : false;
    const pendingSteps = DOCKET_DEFAULT.epic.filter((step) => hasPending(step.next_action));
    expect(pendingSteps.length).toBeGreaterThan(0);
    expect(pendingSteps.map((step) => [step.substatus, guarantees(step.when)])).toEqual(
      pendingSteps.map((step) => [step.substatus, true]),
    );
    for (const substatus of ['postmortem_pending', 'owner_review', 'building', 'approved']) {
      const floor = DOCKET_DEFAULT.epic.find((step) => step.substatus === substatus);
      expect(floor, `${substatus} floor exists`).toBeDefined();
      expect(hasPending(floor!.next_action), `${substatus} floor has no pending step`).toBe(false);
    }
    expect(
      hasPending(DOCKET_DEFAULT.epic.at(-1)!.next_action),
      'fallback has no pending step',
    ).toBe(false);
  });

  it('an epic with no lead of its own has no reading; its tickets speak for it (LOW 5)', () => {
    d.sql
      .prepare(
        "UPDATE runs SET state = 'interrupted', end_reason = 'released' WHERE item_id = 'RCP-1' AND is_lead = 1",
      )
      .run();
    const work = d.services.views.work(d.read(), { scope: 'all', layout: 'board' } as never);
    const epic = work.epics.find((e) => e.id === 'RCP-1')!;
    expect(epic.lead).toBeNull();
    expect(epic.activity).toBeNull();
    expect(d.services.views.itemDetail(d.read(), { id: 'RCP-1' }).card_activity).toBeNull();
  });

  it('an overdue check-in reads unknown and late, without the live mark', () => {
    declare('ci', 10);
    d.clock.advance(minutes(15));
    expect(lines(reading('RCP-17'))).toEqual({
      kind: 'overdue',
      live: false,
      line1: 'Current activity unknown',
      line2: ['Agent claim', 'check-in late'],
    });
  });

  it('a failed run nobody picked up is Blocked with its triage owner', () => {
    const a = reading('RCP-18');
    expect(lines(a)).toMatchObject({ kind: 'blocked', live: false, line1: 'Blocked · run failed' });
    expect(a!.line2[1]!.text).toMatch(/^(producer checking|coordinator checking|owner next)$/);
  });

  it('a deliberate hold names who moves it and has no live mark, even right after a signal', () => {
    observe();
    d.write(worker, (w, s) =>
      s.runs.park(w, {
        run_id: runId,
        reason: 'C:\\Users\\private ghp_secret123 waiting',
        waiting_on: { orchestrator: true },
      } as never),
    );
    const a = reading('RCP-17');
    expect(lines(a)).toEqual({
      kind: 'on_hold',
      live: false,
      line1: 'On hold · coordinator',
      line2: ['Docket', 'coordinator next'],
    });
    expect(JSON.stringify(a)).not.toMatch(/private|ghp_secret|worker-1/);
  });

  it('a question for the owner is a hold', () => {
    expect(lines(reading('DOC-4', null))).toEqual({
      kind: 'on_hold',
      live: false,
      line1: 'On hold · your answer',
      line2: ['Docket', 'owner next'],
    });
  });

  it('an ordinary dependency is Queued and names what moves next', () => {
    expect(lines(reading('RCP-16'))).toEqual({
      kind: 'queued',
      live: false,
      line1: 'Queued · after RCP-19 +1',
      line2: ['Docket', 'RCP-19 next'],
    });
  });

  it('an actionable dependency problem is Blocked with who triages it', () => {
    expect(lines(reading('DOC-7', null))).toEqual({
      kind: 'blocked',
      live: false,
      line1: 'Blocked · blocker loop',
      line2: ['Docket', 'producer next'],
    });
  });

  it('a claim with no evidence since is unknown, and an ended run leaves no live mark', () => {
    d.clock.advance(minutes(40));
    expect(lines(reading('RCP-17'))).toMatchObject({
      kind: 'unknown',
      live: false,
      line1: 'Current activity unknown',
      line2: ['No fresh source'],
    });
    d.write(worker, (w, s) =>
      s.runs.finish(w, { run_id: runId, result: 'finished', summary: 'done' } as never),
    );
    const after = reading('RCP-17');
    expect(after?.live ?? false).toBe(false);
  });

  it('a review with no lead waits on the owner', () => {
    expect(lines(reading('RCP-12'))).toEqual({
      kind: 'waiting',
      live: false,
      line1: 'Waiting on owner review',
      line2: ['Docket', 'owner next'],
    });
  });

  it('a pending CI run alone never makes the card live', () => {
    declare('ci', 20);
    d.clock.advance(minutes(5));
    // The GitHub source may report a pending run; only an agent observation earns live.
    const a = reading('RCP-17');
    expect(a?.live).toBe(false);
    expect(a?.kind).toBe('waiting');
  });

  it('projects one exact CI reading onto Work, Map and detail without another line or a live mark', () => {
    declare('ci', 20);
    d.clock.advance(minutes(5));
    const read = d.read();
    const work = d.services.views.work(read, { scope: 'all', layout: 'board' } as never);
    const item = work.items.find((i) => i.id === 'RCP-17')!;
    const detail = d.services.views.itemDetail(read, { id: 'RCP-17' });
    const map = d.services.views
      .itemDetail(read, { id: 'RCP-1' })
      .children.find((i) => i.id === 'RCP-17')!;
    const facts = activityFactsOf(read.db, d.server.runtime.config, read.now, [item]);
    const started = new Date(d.clock.now().getTime() - minutes(4)).toISOString();
    const jobsObserved = new Date(d.clock.now().getTime() - minutes(3)).toISOString();
    const github: CardGithub = {
      item_id: 'RCP-17',
      repo: 'acme/web',
      number: 7,
      state: 'open',
      checks_status: 'pending',
      stale: false,
      workflow_runs: [
        {
          phase: 'pr_head',
          run_id: 90,
          attempt: 2,
          head_sha: 'a'.repeat(40),
          status: 'pending',
          started_at: started,
          observed_at: read.now,
          jobs: {
            total: 12,
            completed: 3,
            running: 2,
            partial: false,
            names: ['build', 'test'],
            observed_at: jobsObserved,
          },
        },
      ],
    };
    const project = (subject: typeof item | typeof detail.item | typeof map, source: CardGithub) =>
      cardActivityOf(subject, facts, source, read.now);
    const expected = project(item, github);
    expect(project(detail.item, github)).toEqual(expected);
    expect(project(map, github)).toEqual(expected);
    expect(expected).toMatchObject({
      kind: 'waiting',
      live: false,
      line1: {
        text: 'PR CI pending · 3/12 jobs',
        age: started,
        segments: ['PR CI pending', '3/12 jobs'],
      },
      line2: expect.arrayContaining([{ text: 'jobs checked', age: jobsObserved }]),
    });
    expect(expected!.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Exact CI',
          url: 'https://github.com/acme/web/actions/runs/90/attempts/2',
        }),
        expect.objectContaining({
          label: 'CI jobs',
          text: expect.stringContaining('running: build, test'),
          at: jobsObserved,
        }),
      ]),
    );
    expect(project(item, { ...github, stale: true })!.line1.text).toBe('CI out of date');
    expect(project(item, { ...github, workflow_runs: [] })!.line1.text).toBe(
      'Exact CI run unknown',
    );
    expect(
      project(item, {
        ...github,
        workflow_runs: [{ ...github.workflow_runs[0]!, status: 'failed' }],
      })!.line1.text,
    ).toBe('PR CI failed · 3/12 jobs');
  });
});
