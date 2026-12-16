/**
 * DKT-83, the readiness gate before Ready and mid-flight creates in Inbox
 * (DKT-60 FR-303, FR-304, FR-305, FR-307; DKT-57 guardrails.md G3 tests 1-7,
 * 9 and 10; BUILD_SPEC §5.49). Synthetic text only.
 *
 * - With Ready authority owner, or no Workflow notes, an agent's move to
 *   Ready is `ready_owner_only`; the owner's move is allowed.
 * - With producer or planners, an agent's move needs the newest readiness
 *   result to be a pass recorded after the ticket's last change to outcome,
 *   acceptance, type, known gaps or shared declaration, by a label other than
 *   the creator's and the mover's; otherwise `readiness_unchecked` with `why`.
 * - `add_note` with a readiness result needs a label; on an epic it stores one
 *   result per named ticket at its current version.
 * - An agent's create or split with status planning into a started epic is
 *   stored in Inbox, counts as untriaged and says so.
 */
import { GAP_KEEP_OPTION, type ToolError, type ErrorCode } from '@docket/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Services } from '../../src/domain/contracts.js';
import { gapsQuestion } from '../../src/domain/epic-readiness.js';
import { SHAPE_CHANGE_SQL } from '../../src/domain/readiness.js';
import type { Actor, WriteContext } from '../../src/domain/write.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import {
  addProject,
  allowAgentReady,
  declareNone,
  forceStatus,
  readinessPass,
  readyRelease,
  startDomain,
  type Domain,
} from '../us1-helpers.js';
import { asRead } from './harness.js';

let d: Domain;
let producer: Actor;
let verifier: Actor;

beforeEach(() => {
  d = startDomain({
    seed: false,
    env: { DOCKET_ENGINE_WRITES: '' },
    now: new Date('2026-11-30T08:00:00.000Z'),
  });
  addProject(d, 'TST');
  producer = d.agent('claude', { label: 'dkt-3-producer' });
  verifier = d.agent('claude', { label: 'dkt-3-verifier', session_id: 'sess-verifier' });
});
afterEach(() => d.cleanup());

const create = (
  opts: {
    by?: Actor;
    epic?: string;
    status?: 'inbox' | 'planning';
    type?: string;
    acceptance?: string[];
  } = {},
) => {
  const { id } = d.write(opts.by ?? producer, (w, s) =>
    s.items.create(w, {
      project: 'TST',
      type: (opts.type ?? 'Task') as 'Task',
      title: 'Synthetic export ticket',
      outcome_md: 'Exports work.',
      acceptance: opts.acceptance ?? ['One file per synthetic project'],
      priority: 2,
      status: opts.status ?? 'planning',
      ...(opts.epic ? { epic: opts.epic } : {}),
    }),
  );
  declareNone(d, id);
  return id;
};
const status = (id: string) =>
  d.row<{ status: string }>('SELECT status FROM items WHERE id = ?', id).status;
const version = (id: string) =>
  d.row<{ version: number }>('SELECT version FROM items WHERE id = ?', id).version;
const toReady = (id: string, by: Actor = producer) =>
  d.write(by, (w, s) => s.items.setStatus(w, { id, status: 'ready' }));
const refused = (id: string, code: ErrorCode, by: Actor = producer): ToolError =>
  d.fails(by, (w, s) => s.items.setStatus(w, { id, status: 'ready' }), code);
const note = (by: Actor, input: { id: string; readiness?: 'pass' | 'gaps'; tickets?: string[] }) =>
  d.write(by, (w, s) => s.evidence.addNote(w, { text: 'Readiness check.', ...input } as never));
const ask = (by: Actor, id: string) =>
  d.write(by, (w, s) =>
    s.messages.askOwner(w, {
      id,
      question: 'Which export format is required?',
      context: 'The ticket leaves the format open.',
      why_it_matters: 'The acceptance check depends on it.',
      options: [
        {
          label: 'CSV',
          description: 'Use CSV.',
          consequences: 'A tabular export.',
          recommended: true,
        },
        { label: 'JSON', description: 'Use JSON.', consequences: 'A structured export.' },
      ],
      recommendation_reason: 'The current consumers use CSV.',
      gap: {
        kind: 'non_action',
        category: 'product_behavior',
        choice: 'Export format',
        boundary: 'Ticket acceptance',
      },
    }),
  ).question_id!;
/** One write, with its warnings. */
const run = <T>(actor: Actor, fn: (w: WriteContext, s: Services) => T) =>
  d.server.runtime.write.run({ actor, operation: 'test', args: {} }, (w) =>
    fn(w, d.server.runtime.services),
  );

describe('G3a: owner-only Ready (FR-303)', () => {
  it('test 1: with no notes, an agent move is ready_owner_only; the owner moves it', () => {
    const id = create();
    const err = refused(id, 'ready_owner_only');
    expect(err.message).toBe(
      `Only the owner moves tickets to Ready in TST. Leave ${id} in Planning and add a note that it's ready for review; it shows in the owner's Planning queue.`,
    );
    expect(err.details).toEqual({
      authority: 'owner',
      source: 'no_notes',
      ways_forward: ['add_note', 'ask_owner'],
    });
    // A readiness pass doesn't open it: the switch decides who readies.
    readinessPass(d, id, 'dkt-3-verifier');
    refused(id, 'ready_owner_only');
    expect(status(id)).toBe('planning');
    d.write(OWNER_ACTOR, (w, s) => s.items.setStatus(w, { id, status: 'ready' }));
    expect(status(id)).toBe('ready');
  });

  it('Ready authority owner in the notes refuses the same way, from the notes', () => {
    allowAgentReady(d, 'TST', 'owner');
    const id = create();
    readinessPass(d, id, 'dkt-3-verifier');
    expect(refused(id, 'ready_owner_only').details).toMatchObject({
      authority: 'owner',
      source: 'notes',
    });
    d.write(OWNER_ACTOR, (w, s) =>
      s.items.ownerPatch(w, { id, expected_version: version(id), status: 'ready' }),
    );
    expect(status(id)).toBe('ready');
  });

  it('the owner is never checked, with any switch', () => {
    allowAgentReady(d, 'TST', 'producer');
    const id = create();
    d.write(OWNER_ACTOR, (w, s) => s.items.setStatus(w, { id, status: 'ready' }));
    expect(status(id)).toBe('ready');
  });
});

describe('G3b: a current pass by someone else (FR-304)', () => {
  beforeEach(() => allowAgentReady(d, 'TST', 'producer'));

  it('test 2: no readiness result is readiness_unchecked, why missing', () => {
    const id = create();
    const err = refused(id, 'readiness_unchecked');
    expect(err.message).toBe(
      `${id} has no passing readiness check by someone other than its creator since it last changed. Have a read-only verifier check it and record add_note with readiness: pass, then move it.`,
    );
    expect(err.details).toEqual({ latest: null, why: 'missing', authority: 'producer' });
    expect(status(id)).toBe('planning');
  });

  it("test 3: a verifier's pass lets the creator move it", () => {
    const id = create();
    note(verifier, { id, readiness: 'pass' });
    expect(toReady(id).status).toBe('ready');
  });

  it('requires a fresh session-bound check when an older result has no session provenance', () => {
    const id = create();
    note({ ...verifier, session_id: null }, { id, readiness: 'pass' });
    expect(refused(id, 'readiness_unchecked').details).toMatchObject({ why: 'missing' });
    note(verifier, { id, readiness: 'pass' });
    expect(toReady(id).status).toBe('ready');
  });

  it("test 4: a pass by the creator's label, or by the mover's, is same_actor", () => {
    const id = create();
    note(producer, { id, readiness: 'pass' });
    expect(refused(id, 'readiness_unchecked').details).toMatchObject({
      why: 'same_actor',
      latest: { by: 'dkt-3-producer', result: 'pass' },
    });
    // Labels match without regard to case, hyphens or underscores.
    note(d.agent('codex', { label: 'DKT_3_Verifier' }), { id, readiness: 'pass' });
    expect(refused(id, 'readiness_unchecked', verifier).details).toMatchObject({
      why: 'same_actor',
    });
    // The owner created this one; the mover's own pass still doesn't count.
    const owned = create({ by: OWNER_ACTOR });
    note(verifier, { id: owned, readiness: 'pass' });
    expect(refused(owned, 'readiness_unchecked', verifier).details).toMatchObject({
      why: 'same_actor',
    });
    expect(toReady(owned, producer).status).toBe('ready');
  });

  it('test 5: a pass, then an acceptance edit, then a move is stale', () => {
    const id = create();
    note(verifier, { id, readiness: 'pass' });
    d.write(producer, (w, s) =>
      s.items.update(w, {
        id,
        expected_version: version(id),
        acceptance: ['One file per synthetic project', 'No partial file'],
      }),
    );
    expect(refused(id, 'readiness_unchecked').details).toMatchObject({ why: 'stale' });
    // A fresh pass after the edit counts.
    note(verifier, { id, readiness: 'pass' });
    expect(toReady(id).status).toBe('ready');
  });

  it('outcome, type, known gaps and the shared declaration make it stale; priority and labels do not', () => {
    const edits: Record<string, (id: string) => void> = {
      outcome: (id) =>
        d.write(producer, (w, s) =>
          s.items.update(w, { id, expected_version: version(id), outcome_md: 'Changed.' }),
        ),
      type: (id) =>
        d.write(producer, (w, s) =>
          s.items.update(w, { id, expected_version: version(id), type: 'Bug' } as never),
        ),
      known_gaps: (id) =>
        d.write(producer, (w, s) =>
          s.items.update(w, {
            id,
            expected_version: version(id),
            known_gaps: [{ gap: 'Which retry limit', settled: 'Three, decided in planning' }],
          }),
        ),
      shared: (id) =>
        d.write(producer, (w, s) =>
          s.sharedChanges.declare(w, {
            id,
            changes: [{ part: 'other:billing', change: 'change' }],
            new_parts: [{ key: 'other:billing' }],
          } as never),
        ),
    };
    for (const [name, edit] of Object.entries(edits)) {
      const id = create();
      note(verifier, { id, readiness: 'pass' });
      edit(id);
      if (name === 'type') {
        d.write(producer, (w, s) =>
          s.items.update(w, {
            id,
            expected_version: version(id),
            acceptance: ['One file per synthetic project', 'Regression test: export-bug.test.ts'],
          }),
        );
        d.write(producer, (w, s) =>
          s.checklist.setChecks(w, {
            id,
            mode: 'patch',
            checks: [{ text: 'Regression test: export-bug.test.ts', provenance: 'agent' }],
          }),
        );
      }
      expect(refused(id, 'readiness_unchecked').details, name).toMatchObject({ why: 'stale' });
    }
    const id = create();
    note(verifier, { id, readiness: 'pass' });
    d.write(producer, (w, s) =>
      s.items.update(w, { id, expected_version: version(id), priority: 1, add_labels: ['x'] }),
    );
    expect(toReady(id).status).toBe('ready');
  });

  it('ticket content, review placement, blockers and epic changes invalidate a readiness pass', () => {
    const changes: Record<string, (id: string) => void> = {
      title: (id) =>
        d.write(producer, (w, s) =>
          s.items.update(w, { id, expected_version: version(id), title: 'Revised title' }),
        ),
      description: (id) =>
        d.write(producer, (w, s) =>
          s.items.update(w, {
            id,
            expected_version: version(id),
            description_md: 'New failure and recovery detail.',
          }),
        ),
      effort: (id) =>
        d.write(producer, (w, s) =>
          s.items.update(w, { id, expected_version: version(id), effort: 3 }),
        ),
      rollout: (id) =>
        d.write(producer, (w, s) =>
          s.items.update(w, { id, expected_version: version(id), rollout: true }),
        ),
      checks: (id) =>
        d.write(producer, (w, s) =>
          s.checklist.setChecks(w, {
            id,
            mode: 'patch',
            checks: [{ text: 'Verify the export', provenance: 'agent' }],
          }),
        ),
      check_result: (id) => {
        const check = d.write(producer, (w, s) =>
          s.checklist.setChecks(w, {
            id,
            mode: 'patch',
            checks: [{ text: 'Verify the export', provenance: 'agent' }],
          }),
        ).checks[0]!;
        note(verifier, { id, readiness: 'pass' });
        d.write(producer, (w, s) =>
          s.checklist.updateCheck(w, { id, check_id: check.id, state: 'pass' }),
        );
      },
      blockers: (id) => {
        const prerequisite = create();
        d.write(producer, (w, s) =>
          s.links.link(w, { from: prerequisite, to: id, type: 'blocks' }),
        );
      },
      epic: (id) => {
        const epic = create({ type: 'Epic' });
        d.write(producer, (w, s) => s.items.update(w, { id, expected_version: version(id), epic }));
      },
      blocker_removed: (id) => {
        const prerequisite = create();
        d.write(producer, (w, s) =>
          s.links.link(w, { from: prerequisite, to: id, type: 'blocks' }),
        );
        note(verifier, { id, readiness: 'pass' });
        d.write(producer, (w, s) =>
          s.links.unlink(w, { from: prerequisite, to: id, type: 'blocks' }),
        );
      },
      blocker_updated: (id) => {
        const prerequisite = create();
        d.write(producer, (w, s) =>
          s.links.link(w, {
            from: prerequisite,
            to: id,
            type: 'blocks',
            reason: 'Original dependency',
          }),
        );
        note(verifier, { id, readiness: 'pass' });
        d.write(producer, (w, s) =>
          s.links.link(w, {
            from: prerequisite,
            to: id,
            type: 'blocks',
            reason: 'Revised dependency',
          }),
        );
      },
      human_review_declared: (id) => {
        d.write(producer, (w, s) =>
          s.humanReview.declare(w, { id, items: ['Judge the walkthrough'] }),
        );
      },
      human_review_updated: (id) => {
        const review = d.write(producer, (w, s) =>
          s.humanReview.declare(w, { id, items: ['Judge the walkthrough'] }),
        )[0]!;
        note(verifier, { id, readiness: 'pass' });
        d.write(producer, (w, s) =>
          s.humanReview.update(w, {
            id,
            hr_item_id: review.id,
            expected_version: review.version,
            text: 'Judge the revised walkthrough',
          }),
        );
      },
      human_review_removed: (id) => {
        const review = d.write(producer, (w, s) =>
          s.humanReview.declare(w, { id, items: ['Judge the walkthrough'] }),
        )[0]!;
        note(verifier, { id, readiness: 'pass' });
        d.write(producer, (w, s) =>
          s.humanReview.update(w, {
            id,
            hr_item_id: review.id,
            expected_version: review.version,
            remove: true,
          }),
        );
      },
    };
    for (const [name, change] of Object.entries(changes)) {
      const id = create(name === 'rollout' ? { type: 'Implementation' } : {});
      note(verifier, { id, readiness: 'pass' });
      change(id);
      if (name === 'epic') expect(toReady(id).status).toBe('ready');
      else expect(refused(id, 'readiness_unchecked').details, name).toMatchObject({ why: 'stale' });
    }
  });

  it('a relates reason edit does not stale a passing readiness result', () => {
    const id = create();
    const related = create();
    d.write(producer, (w, s) =>
      s.links.link(w, { from: related, to: id, type: 'relates', reason: 'Original context' }),
    );
    note(verifier, { id, readiness: 'pass' });
    d.write(producer, (w, s) =>
      s.links.link(w, { from: related, to: id, type: 'relates', reason: 'Clarified context' }),
    );
    expect(toReady(id).status).toBe('ready');
  });

  it('ordinary ticket questions keep a pass current when asked, answered or withdrawn', () => {
    for (const change of ['asked', 'answered', 'withdrawn'] as const) {
      const id = create();
      const claim = d.write(producer, (w, s) =>
        s.runs.claim(w, { id, agent_label: 'dkt-3-producer' }),
      );
      const asker = { ...producer, run_id: claim.run_id };
      if (change === 'asked') {
        note(verifier, { id, readiness: 'pass' });
        ask(asker, id);
      } else {
        const question_id = ask(asker, id);
        note(verifier, { id, readiness: 'pass' });
        if (change === 'answered')
          d.write(OWNER_ACTOR, (w, s) =>
            s.messages.answer(w, asRead(w.db.sqlite, { id, question_id, text: 'Use CSV.' })),
          );
        else
          d.write(asker, (w, s) =>
            s.messages.withdraw(w, { question_id, reason: 'The ticket now states the format.' }),
          );
      }
      expect(toReady(id).status, change).toBe('ready');
    }
  });

  it('ticket planning documents stale a pass, while a claim brief does not', () => {
    const id = create();
    note(verifier, { id, readiness: 'pass' });
    d.write(producer, (w, s) =>
      s.documents.put(w, {
        item_id: id,
        name: 'ticket-plan.md',
        kind: 'planning',
        content_text: '# Revised ticket plan',
      }),
    );
    expect(refused(id, 'readiness_unchecked').details).toMatchObject({ why: 'stale' });

    const briefed = create();
    note(verifier, { id: briefed, readiness: 'pass' });
    d.write(producer, (w, s) =>
      s.runs.claim(w, {
        id: briefed,
        agent_label: 'dkt-3-producer',
        brief: 'Implementation handoff only.',
      }),
    );
    expect(toReady(briefed).status).toBe('ready');
  });

  it('the Ready-with-gaps question and answer do not stale a ticket pass', () => {
    const id = create();
    note(verifier, { id, readiness: 'pass' });
    const question_id = ask(producer, id);
    d.sql
      .prepare('UPDATE questions SET form = ? WHERE id = ?')
      .run(
        JSON.stringify(
          gapsQuestion({ id, title: 'Synthetic export ticket' }, ['A gap'], 'producer').form,
        ),
        question_id,
      );
    // DKT-658: approving gaps the ticket doesn't have is refused, so the owner keeps it in Planning.
    d.write(OWNER_ACTOR, (w, s) =>
      s.messages.answer(w, asRead(w.db.sqlite, { id, question_id, option: GAP_KEEP_OPTION })),
    );
    expect(toReady(id).status).toBe('ready');
  });

  it('seeks ticket history through the events item index', () => {
    const id = create();
    const plan = d.server.runtime.db.sqlite
      .prepare(`EXPLAIN QUERY PLAN ${SHAPE_CHANGE_SQL}`)
      .all(id) as { detail: string }[];
    expect(plan.some((step) => step.detail.includes('SEARCH e USING INDEX events_item'))).toBe(
      true,
    );
    expect(plan.some((step) => /SEARCH l USING (?:COVERING )?INDEX/.test(step.detail))).toBe(true);
    expect(plan.some((step) => step.detail.startsWith('SCAN '))).toBe(false);
  });

  it('test 6: the newest result says gaps', () => {
    const id = create();
    note(verifier, { id, readiness: 'pass' });
    d.clock.advance(1000);
    note(verifier, { id, readiness: 'gaps' });
    expect(refused(id, 'readiness_unchecked').details).toMatchObject({
      why: 'gaps',
      latest: { by: 'dkt-3-verifier', result: 'gaps' },
    });
  });

  it('planners authority uses the same check', () => {
    allowAgentReady(d, 'TST', 'planners');
    const id = create();
    expect(refused(id, 'readiness_unchecked').details).toMatchObject({
      why: 'missing',
      authority: 'planners',
    });
    note(verifier, { id, readiness: 'pass' });
    expect(toReady(id).status).toBe('ready');
  });

  it('test 10: the DKT-38 replay: create, ready and claim within a minute by its producer', () => {
    const epic = create({ type: 'Epic' });
    readyRelease(d, epic);
    forceStatus(d, epic, 'ready');
    d.write(producer, (w, s) => s.runs.claim(w, { id: epic, agent_label: 'dkt-3-producer' }));
    const id = create({ epic, status: 'planning' });
    expect(status(id)).toBe('planning'); // the epic hasn't started: no ticket in progress yet
    d.clock.advance(60_000);
    expect(toReady(id).status).toBe('ready');
    // Ready authority is limited to standalone tickets; the producer claim still respects solo mode.
    d.fails(
      producer,
      (w, s) => s.runs.claim(w, { id, agent_label: 'dkt-3-producer' }),
      'producer_cannot_lead',
    );
  });
});

describe('the readiness result (FR-305)', () => {
  it('test 7: an unlabelled readiness note is refused with validation; a plain one is fine', () => {
    const id = create();
    const err = d.fails(
      d.agent('codex'),
      (w, s) => s.evidence.addNote(w, { id, text: 'Pass.', readiness: 'pass' } as never),
      'validation',
    );
    expect(err.details).toEqual({ fields: { readiness: 'needs a label' } });
    expect(d.row<{ n: number }>('SELECT count(*) AS n FROM readiness_results').n).toBe(0);
    d.write(d.agent('codex'), (w, s) => s.evidence.addNote(w, { id, text: 'Plain.' } as never));
  });

  it("a run's label counts as the note's label", () => {
    const id = create();
    const other = create();
    d.write(OWNER_ACTOR, (w, s) => s.items.setStatus(w, { id: other, status: 'ready' }));
    const { run_id } = d.write(d.agent('codex'), (w, s) =>
      s.runs.claim(w, { id: other, agent_label: 'run-verifier' }),
    );
    note(d.agent('codex', { run_id }), { id, readiness: 'pass' });
    expect(d.row('SELECT item_id, result, label, client, run_id FROM readiness_results')).toEqual({
      item_id: id,
      result: 'pass',
      label: 'run-verifier',
      client: 'codex',
      run_id,
    });
  });

  it('on an epic, one result per named ticket at its current version; the note is the summary', () => {
    allowAgentReady(d, 'TST', 'producer');
    const epic = create({ type: 'Epic' });
    const a = create({ epic });
    const b = create({ epic });
    d.write(producer, (w, s) =>
      s.items.update(w, { id: b, expected_version: version(b), priority: 1 }),
    );
    const event = note(verifier, { id: epic, readiness: 'pass', tickets: [a, b, a] });
    expect(event.summary).toBe('Readiness check.');
    const rows = d.rows<{ item_id: string; item_version: number; note_item_id: string }>(
      'SELECT item_id, item_version, note_item_id FROM readiness_results ORDER BY item_id',
    );
    expect(rows).toEqual([
      { item_id: a, item_version: version(a), note_item_id: epic },
      { item_id: b, item_version: version(b), note_item_id: epic },
    ]);
    const data = JSON.parse(
      d.row<{ data: string }>(
        "SELECT data FROM events WHERE type = 'note.added' AND item_id = ?",
        epic,
      ).data,
    ) as Record<string, unknown>;
    expect(data).toMatchObject({ readiness: 'pass', tickets: [a, b] });
    // The Ready gate reads each ticket's own result.
    expect(toReady(a).status).toBe('ready');
    expect(toReady(b).status).toBe('ready');
  });

  it('tickets must be the epic’s own, and need readiness', () => {
    const epic = create({ type: 'Epic' });
    const inside = create({ epic });
    const outside = create();
    d.fails(
      verifier,
      (w, s) =>
        s.evidence.addNote(w, {
          id: epic,
          text: 'x',
          readiness: 'pass',
          tickets: [inside, outside],
        } as never),
      'validation',
    );
    d.fails(
      verifier,
      (w, s) => s.evidence.addNote(w, { id: inside, text: 'x', tickets: [inside] } as never),
      'validation',
    );
    d.fails(
      verifier,
      (w, s) =>
        s.evidence.addNote(w, {
          id: inside,
          text: 'x',
          readiness: 'pass',
          tickets: [inside],
        } as never),
      'validation',
    );
    d.fails(
      verifier,
      (w, s) =>
        s.evidence.addNote(w, {
          id: epic,
          text: 'x',
          readiness: 'pass',
          tickets: ['TST-99'],
        } as never),
      'not_found',
    );
    expect(d.row<{ n: number }>('SELECT count(*) AS n FROM readiness_results').n).toBe(0);
  });
});

describe('mid-flight agent creates land in Inbox (FR-307)', () => {
  /** An epic with its first ticket in progress, then a minute. */
  function startedEpic() {
    const epic = create({ type: 'Epic' });
    readyRelease(d, epic);
    forceStatus(d, epic, 'ready');
    const first = create({ epic });
    forceStatus(d, first, 'ready');
    d.write(producer, (w, s) => s.runs.claim(w, { id: epic, agent_label: 'dkt-3-producer' }));
    d.write(producer, (w, s) => s.items.setStatus(w, { id: epic, status: 'progress' }));
    d.clock.advance(60_000);
    const firstRun = d.write(d.agent('codex'), (w, s) =>
      s.runs.claim(w, { id: first, agent_label: 'worker' }),
    ).run_id;
    d.write(d.agent('codex', { run_id: firstRun }), (w, s) =>
      s.items.setStatus(w, { id: first, status: 'progress' }),
    );
    d.clock.advance(60_000);
    return epic;
  }
  const untriaged = (epic: string) =>
    d.services.views.itemDetail(d.read(), { id: epic }).epic_midflight?.untriaged ?? 0;

  it('test 9: an agent create with status planning is stored in Inbox, untriaged, and says so', () => {
    const epic = startedEpic();
    const out = run(producer, (w, s) =>
      s.items.create(w, {
        project: 'TST',
        type: 'Task',
        title: 'Synthetic late ticket',
        priority: 2,
        status: 'planning',
        epic,
      }),
    );
    expect(out.result.status).toBe('inbox');
    expect(out.warnings).toContain('added mid-flight: stored in Inbox for triage');
    expect(status(out.result.id)).toBe('inbox');
    expect(untriaged(epic)).toBe(1);
    const created = JSON.parse(
      d.row<{ data: string }>(
        "SELECT data FROM events WHERE type = 'item.created' AND item_id = ?",
        out.result.id,
      ).data,
    ) as { status: string };
    expect(created.status).toBe('inbox');
  });

  it("the owner's create, an Inbox create and a create into an unstarted epic are unchanged", () => {
    const epic = startedEpic();
    const owned = run(OWNER_ACTOR, (w, s) =>
      s.items.create(w, {
        project: 'TST',
        type: 'Task',
        title: 'Owner ticket',
        priority: 2,
        status: 'planning',
        epic,
      }),
    );
    expect(owned.result.status).toBe('planning');
    expect(owned.warnings).not.toContain('added mid-flight: stored in Inbox for triage');
    const inbox = run(producer, (w, s) =>
      s.items.create(w, {
        project: 'TST',
        type: 'Task',
        title: 'Idea',
        priority: 2,
        status: 'inbox',
        epic,
      }),
    );
    expect(inbox.result.status).toBe('inbox');
    expect(inbox.warnings).not.toContain('added mid-flight: stored in Inbox for triage');
    const fresh = create({ type: 'Epic' });
    expect(status(create({ epic: fresh }))).toBe('planning');
    expect(status(create())).toBe('planning');
  });

  it("an agent's split with status planning in a started epic is stored in Inbox", () => {
    const epic = startedEpic();
    const source = create({
      by: OWNER_ACTOR,
      epic,
      acceptance: ['Split this criterion', 'Keep this criterion'],
    });
    const out = run(producer, (w, s) =>
      s.items.create(w, {
        project: 'TST',
        type: 'Task',
        title: 'Synthetic split part',
        priority: 2,
        status: 'planning',
        split_from: {
          id: source,
          expected_version: version(source),
          move: [1],
          relation: 'none',
        },
      } as never),
    );
    expect(out.result.status).toBe('inbox');
    expect(out.warnings).toContain('added mid-flight: stored in Inbox for triage');
    // The owner's split is unchanged.
    const other = create({
      by: OWNER_ACTOR,
      epic,
      acceptance: ['Split this criterion', 'Keep this criterion'],
    });
    const owned = run(OWNER_ACTOR, (w, s) =>
      s.items.split(w, {
        id: other,
        expected_version: version(other),
        move: [1],
        relation: 'none',
        type: 'Implementation',
        title: 'Owner split part',
        status: 'planning',
      } as never),
    );
    expect(owned.result.item.status).toBe('planning');
  });
});
