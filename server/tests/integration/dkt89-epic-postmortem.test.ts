/**
 * DKT-89 (DKT-60 FR-403–FR-405; feedback-loop.md v3 tests 5-9), with
 * synthetic text only: an epic's postmortem is stored as rows with the
 * mid-flight summary and signals filled in from the record; lessons are
 * validated against the fixed lists; the Release refuses Review or Done with
 * `postmortem_incomplete` until it is set and every planning miss is named or
 * answered; after the epic closes only the owner edits it; get_context and the
 * epic page show the counts and each lesson with its proposal state and
 * recurring mark.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LESSONS_MAX_MESSAGE, renderResult, type Status } from '@docket/shared';
import { releaseGates } from '../../src/domain/release.js';
import { undoMutation } from '../../src/domain/undo.js';
import type { Actor } from '../../src/domain/write.js';
import {
  addProject,
  declareNone,
  forceStatus,
  readyRelease,
  startDomain,
  type Domain,
} from '../us1-helpers.js';

const OWNER: Actor = { kind: 'owner', client: null, label: null, session_id: null, run_id: null };

let d: Domain;
let producer: Actor;
let worker: Actor;

beforeEach(() => {
  d = startDomain({ seed: false, now: new Date('2026-11-24T08:00:00.000Z') });
  addProject(d, 'TST');
  addProject(d, 'OTH');
  producer = d.agent('claude', { label: 'tst-producer' });
  worker = d.agent('codex', { label: 'worker' });
});
afterEach(() => d.cleanup());

type Kind = 'Epic' | 'Story' | 'Task' | 'Bug';
const create = (
  type: Kind,
  opts: { epic?: string; status?: Status; labels?: string[]; project?: string } = {},
) => {
  const { id } = d.write(producer, (w, s) =>
    s.items.create(w, {
      project: opts.project ?? 'TST',
      type,
      title: `Synthetic ${type.toLowerCase()}`,
      priority: 2,
      status: 'inbox',
      ...(opts.labels ? { labels: opts.labels } : {}),
      ...(opts.epic ? { epic: opts.epic } : {}),
    }),
  );
  declareNone(d, id);
  if (opts.status && opts.status !== 'inbox') forceStatus(d, id, opts.status);
  if (type === 'Epic') readyRelease(d, id);
  return id;
};
const version = (id: string) =>
  d.row<{ version: number }>('SELECT version FROM items WHERE id = ?', id).version;
const claim = (id: string, actor = worker, label = 'worker') =>
  d.write(actor, (w, s) => s.runs.claim(w, { id, agent_label: label })).run_id;
const lastMutation = () =>
  d.row<{ mutation_id: string }>('SELECT mutation_id FROM events ORDER BY seq DESC LIMIT 1')
    .mutation_id;
const setReason = (id: string, reason: string, note: string) =>
  d.write(producer, (w, s) =>
    s.items.update(w, {
      id,
      expected_version: version(id),
      midflight_reason: reason as never,
      midflight_note: note,
    }),
  );
const write = (epic: string, postmortem: unknown, by: Actor = producer) =>
  by.kind === 'owner'
    ? d.write(by, (w, s) =>
        s.items.ownerPatch(w, {
          id: epic,
          expected_version: version(epic),
          postmortem: postmortem as never,
        }),
      )
    : d.write(by, (w, s) =>
        s.items.update(w, {
          id: epic,
          expected_version: version(epic),
          postmortem: postmortem as never,
        }),
      );
const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e as { code: string; message: string; details?: Record<string, unknown> };
  }
  throw new Error('expected a refusal');
};
const detail = (epic: string) => d.services.views.itemDetail(d.read(), { id: epic });
const ctx = (id: string) =>
  renderResult(
    'get_context',
    { context: d.services.context.getContext(d.read(producer), { id, budget: 'medium' }) },
    { now: d.clock.now() },
  );

/** An epic with one started ticket; then a minute passes. */
function startedEpic() {
  const epic = create('Epic', { status: 'ready' });
  const first = create('Task', { epic, status: 'ready' });
  claim(epic, producer, 'tst-producer');
  d.write(OWNER, (w, s) => s.items.setStatus(w, { id: epic, status: 'progress' }));
  d.clock.advance(60_000);
  claim(first);
  d.clock.advance(60_000);
  return { epic, first };
}
const proposal = (project = 'TST') =>
  d.write(producer, (w, s) =>
    s.agentProposals.propose(w, {
      project,
      file: 'workflow',
      content: '# Workflow\n\nSynthetic notes with one more rule.\n',
      reason: 'Synthetic lesson: size slices before planning.',
      based_on_version_id: null,
    }),
  ).proposal_id;

const lesson = (over: Record<string, unknown> = {}) => ({
  text: 'Synthetic: the plan missed the units seam, so two tickets edited one file.',
  cause_step: 'plan',
  tags: ['seams'],
  route: 'note',
  ...over,
});

describe('the postmortem rows (FR-403, feedback-loop test 6)', () => {
  it('counts mid-flight additions when the first postmortem is written after Done', () => {
    const { epic } = startedEpic();
    create('Task', { epic });
    forceStatus(d, epic, 'done');
    write(epic, {}, OWNER);
    const row = d.row<{ signals: string }>(
      'SELECT signals FROM epic_postmortems WHERE epic_id = ?',
      epic,
    );
    expect(JSON.parse(row.signals).midflight_additions).toBe(1);
  });

  it('counts work-plan revisions and ticket corrections after verifier gaps', () => {
    const epic = create('Epic', { status: 'planning' });
    const ticket = create('Task', { epic });
    for (const content_text of ['# Work plan\nFirst cut', '# Work plan\nCorrected cut'])
      d.write(producer, (w, s) =>
        s.documents.put(w, {
          item_id: epic,
          name: 'workplan.md',
          kind: 'planning',
          content_text,
        }),
      );
    const gapSeq = d.write(producer, (w) =>
      w.event({
        type: 'note.added',
        summary: 'Readiness check: gaps',
        item_id: epic,
        project_key: 'TST',
      }),
    );
    d.sql
      .prepare(
        `INSERT INTO readiness_results
      (id, item_id, result, label, client, run_id, item_version, note_item_id, note_event_seq, created_at, updated_at)
      VALUES (?, ?, 'gaps', 'verifier', 'codex', NULL, ?, ?, ?, ?, ?)`,
      )
      .run(
        'rdy_dkt290fixture',
        ticket,
        version(ticket),
        epic,
        gapSeq,
        d.clock.now().toISOString(),
        d.clock.now().toISOString(),
      );
    create('Task', { epic });
    d.write(producer, (w, s) =>
      s.items.update(w, {
        id: ticket,
        expected_version: version(ticket),
        outcome_md: 'Corrected ticket scope from approved design.',
      }),
    );
    d.write(producer, (w) =>
      w.event({
        type: 'item.split',
        summary: `Split ${ticket} after verifier gaps`,
        item_id: ticket,
        project_key: 'TST',
        data: { split_into: 'TST-999' },
      }),
    );
    forceStatus(d, epic, 'progress');
    write(epic, {}, OWNER);
    const signals = JSON.parse(
      d.row<{ signals: string }>('SELECT signals FROM epic_postmortems WHERE epic_id = ?', epic)
        .signals,
    ) as Record<string, number>;
    expect(signals).toMatchObject({
      workplan_revisions: 1,
      breakdown_added: 1,
      breakdown_rescoped: 1,
      breakdown_split: 1,
    });
  });

  it('stores the rows with the mid-flight summary, coverage gaps and signals filled in from the record', () => {
    const { epic, first } = startedEpic();
    const miss = create('Task', { epic });
    setReason(miss, 'planning_miss', 'The plan missed the units seam.');
    const gap = create('Bug', { epic, labels: ['coverage-gap'] });
    const known = create('Task', { epic });
    setReason(known, 'known_gap', `${first} named this as a later ticket.`);
    const afp = proposal();

    write(epic, {
      lessons: [
        lesson({ evidence: [miss] }),
        lesson({
          text: 'Synthetic: readiness passed a ticket whose acceptance had no error state.',
          cause_step: 'readiness_check',
          tags: ['evidence'],
          route: 'project',
          proposal_id: afp,
        }),
      ],
      answers: [{ item: gap, reason: 'A one-off upstream quirk, not a planning pattern.' }],
    });

    const row = d.row<{ midflight_summary: string; coverage_gap_count: number; set_by: string }>(
      'SELECT * FROM epic_postmortems WHERE epic_id = ?',
      epic,
    );
    expect(JSON.parse(row.midflight_summary).counts).toEqual({ planning_miss: 2, known_gap: 1 });
    expect(row.coverage_gap_count).toBe(1);
    expect(row.set_by).toContain('tst-producer');
    expect(
      JSON.parse(
        d.row<{ signals: string }>('SELECT signals FROM epic_postmortems WHERE epic_id = ?', epic)
          .signals,
      ).midflight_additions,
    ).toBe(3);
    const lessons = d.sql
      .prepare(
        'SELECT position, cause_step, tags, evidence, route, proposal_id FROM epic_lessons WHERE epic_id = ? ORDER BY position',
      )
      .all(epic) as { position: number; route: string; proposal_id: string | null; tags: string }[];
    expect(lessons.map((l) => [l.position, l.route, l.proposal_id])).toEqual([
      [1, 'note', null],
      [2, 'project', afp],
    ]);
    const ev = d.row<{ summary: string }>(
      "SELECT summary FROM events WHERE item_id = ? AND type = 'item.postmortem_set'",
      epic,
    );
    expect(ev.summary).toContain('2 lessons, 1 planning miss answered');

    // A second set (here the owner's) replaces it; Undo brings the first back.
    write(epic, {}, OWNER);
    expect(d.row<{ n: number }>('SELECT count(*) AS n FROM epic_lessons').n).toBe(0);
    undoMutation(d.server.runtime.write, lastMutation());
    expect(d.row<{ n: number }>('SELECT count(*) AS n FROM epic_lessons').n).toBe(2);
  });

  it('refuses 6 lessons, lists outside the fixed lists, other without a reason and a project lesson without its own proposal', () => {
    const { epic } = startedEpic();
    const six = refusal(() => write(epic, { lessons: Array.from({ length: 6 }, () => lesson()) }));
    expect(six.code).toBe('validation');
    expect(six.message).toBe(LESSONS_MAX_MESSAGE);

    const step = refusal(() => write(epic, { lessons: [lesson({ cause_step: 'testing' })] }));
    expect(step.code).toBe('validation');
    expect(step.message).toContain('must be one of spec, clarify, plan');
    const tag = refusal(() => write(epic, { lessons: [lesson({ tags: ['luck'] })] }));
    expect(tag.code).toBe('validation');
    expect(tag.message).toContain('tags come from scope, seams');
    expect(
      refusal(() => write(epic, { lessons: [lesson({ tags: ['a', 'b', 'c', 'd'] })] })).code,
    ).toBe('validation');

    const other = refusal(() =>
      write(epic, {
        lessons: [lesson({ cause_step: 'other', text: 'Synthetic: it went wrong.' })],
      }),
    );
    expect(other.code).toBe('validation');
    expect(other.message).toContain('without saying why no listed step fits');
    write(epic, {
      lessons: [
        lesson({
          cause_step: 'other',
          text: 'Synthetic: the host clock jumped, because none of the steps covers host time.',
        }),
      ],
    });

    const noProposal = refusal(() => write(epic, { lessons: [lesson({ route: 'project' })] }));
    expect(noProposal.code).toBe('validation');
    expect(noProposal.message).toContain('needs proposal_id');
    const elsewhere = proposal('OTH');
    const foreign = refusal(() =>
      write(epic, { lessons: [lesson({ route: 'project', proposal_id: elsewhere })] }),
    );
    expect(foreign.code).toBe('validation');
    expect(foreign.message).toContain(`isn't an agent-file proposal or ticket in TST`);
    expect(
      refusal(() => write(epic, { lessons: [lesson({ proposal_id: proposal() })] })).message,
    ).toContain('is a note');
    expect(refusal(() => write(epic, { lessons: [lesson({ evidence: ['TST-999'] })] })).code).toBe(
      'validation',
    );

    // Epics only; answers name only planning misses.
    const task = create('Task', { epic });
    expect(refusal(() => write(task, {})).message).toContain('belongs to an Epic');
    expect(
      refusal(() => write(epic, { answers: [{ item: task, reason: 'x' }] })).message,
    ).toContain("isn't a planning_miss ticket");
  });
});

describe('DKT-265 postmortem follow-up after Done', () => {
  it('does not gate Review or Done while a postmortem is pending', () => {
    const { epic } = startedEpic();
    const gates = () =>
      releaseGates(d.server.runtime.db, d.server.runtime.config, {
        id: epic,
        epic_id: null,
        type: 'Epic',
      });
    expect(gates().map((gate) => gate.gate)).not.toContain('postmortem_incomplete');
    write(epic, {});
    const miss = create('Task', { epic });
    setReason(miss, 'planning_miss', 'The plan missed the units seam.');
    expect(gates().map((gate) => gate.gate)).not.toContain('postmortem_incomplete');
    write(epic, { answers: [{ item: miss, reason: 'A one-off upstream quirk.' }] });
    expect(detail(epic).epic_postmortem?.planning_misses).toBeDefined();
  });
});

describe('after the epic closes (FR-403, feedback-loop test 8)', () => {
  it("refuses an agent's edit with forbidden and allows the owner's", () => {
    const { epic } = startedEpic();
    write(epic, {});
    forceStatus(d, epic, 'done');
    const err = refusal(() => write(epic, { lessons: [lesson()] }));
    expect(err.code).toBe('forbidden');
    write(epic, { lessons: [lesson()] }, OWNER);
    expect(detail(epic).epic_postmortem!.lessons).toHaveLength(1);
    expect(
      d.row<{ summary: string }>(
        "SELECT summary FROM events WHERE item_id = ? AND type = 'item.postmortem_set' ORDER BY seq DESC LIMIT 1",
        epic,
      ).summary,
    ).toContain(`You updated ${epic}'s postmortem: 1 lesson`);
  });
});

describe('get_context and the epic page (FR-405, feedback-loop tests 7 and 9)', () => {
  it('show the counts, each lesson with its proposal state, and the recurring mark', () => {
    // An earlier epic that kept a lesson.
    const old = startedEpic();
    write(old.epic, { lessons: [lesson()] });
    forceStatus(d, old.epic, 'done');

    const { epic } = startedEpic();
    expect(detail(epic).epic_postmortem).toBeNull();
    expect(ctx(epic)).toContain('postmortem: not written yet; the Release waits for it');

    const miss = create('Task', { epic });
    setReason(miss, 'planning_miss', 'The plan missed the units seam.');
    const afp = proposal();
    write(epic, {
      lessons: [
        lesson({ evidence: [miss, old.epic] }),
        lesson({ route: 'project', proposal_id: afp, cause_step: 'breakdown', tags: [] }),
      ],
    });
    const pm = detail(epic).epic_postmortem!;
    expect(pm.midflight).toEqual({ planning_miss: 1 });
    expect(pm.planning_misses).toEqual([{ item: miss, note: 'The plan missed the units seam.' }]);
    expect(pm.unanswered).toEqual([]);
    expect(pm.lessons.map((l) => [l.recurring, l.recurring_in, l.proposal_state])).toEqual([
      [true, [old.epic], null],
      [false, undefined, 'pending'],
    ]);
    expect(pm.lessons[1]!.proposal_target).toBe('workflow');

    d.write(OWNER, (w, s) => s.agentProposals.approve(w, { id: afp }));
    expect(detail(epic).epic_postmortem!.lessons[1]!.proposal_state).toBe('approved');

    const text = ctx(epic);
    expect(text).toContain('postmortem by');
    expect(text).toContain('mid-flight: 1 planning miss');
    expect(text).toContain(`- lesson 1 [plan; seams] note:`);
    expect(text).toContain(`recurring, also in ${old.epic}`);
    expect(text).toContain(`- lesson 2 [breakdown] project ${afp} approved:`);
  });
});
