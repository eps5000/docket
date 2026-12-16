import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { questionSuccessorCandidates } from '../../src/domain/messages.js';
import { startDomain, type Domain } from '../us1-helpers.js';
import { askForm } from '../helpers.js';
import { asRead } from '../integration/harness.js';

let d: Domain;
beforeEach(() => {
  d = startDomain();
});
afterEach(() => d.cleanup());

function answeredAfterLeadRelease() {
  const actor = d.agent('codex');
  const runId = d.write(actor, (w, s) =>
    s.runs.claim(w, { id: 'RCP-17', agent_label: 'builder' }),
  ).run_id;
  const lead = d.agent('codex', { run_id: runId });
  const { question_id } = d.write(lead, (w, s) =>
    s.messages.askOwner(w, { id: 'RCP-17', run_id: runId, ...askForm('Which basis?') }),
  ) as { question_id: string };
  d.write(OWNER_ACTOR, (w, s) =>
    s.messages.answer(w, asRead(w.db.sqlite, { id: 'RCP-17', question_id, text: 'Per serving.' })),
  );
  d.write(lead, (w, s) => s.runs.release(w, { id: 'RCP-17', run_id: runId, reason: 'Handoff.' }));
  expect(
    d.services.items.get(d.read(OWNER_ACTOR), { id: 'RCP-17', view: 'standard' }).item.lead,
  ).toBeNull();
  return question_id;
}

function answeredWithLead() {
  const actor = d.agent('codex');
  const runId = d.write(actor, (w, s) =>
    s.runs.claim(w, { id: 'RCP-17', agent_label: 'builder' }),
  ).run_id;
  const lead = d.agent('codex', { run_id: runId });
  const { question_id } = d.write(lead, (w, s) =>
    s.messages.askOwner(w, { id: 'RCP-17', run_id: runId, ...askForm('Which basis?') }),
  ) as { question_id: string };
  d.write(OWNER_ACTOR, (w, s) =>
    s.messages.answer(w, asRead(w.db.sqlite, { id: 'RCP-17', question_id, text: 'Per serving.' })),
  );
  return { questionId: question_id, runId, lead };
}

describe('DKT-384 answered question without a lead', () => {
  it('names the next claimant as the pending recipient after lead release', () => {
    const questionId = answeredAfterLeadRelease();
    const status = questionSuccessorCandidates(d.server.runtime.db, questionId, []);
    expect(status.status).toBe('not_session_bound');
    expect(status.note).toBe('Delivered to the next agent who claims RCP-17.');
  });

  it('lets the owner close the undelivered answer as moot with a reason', () => {
    const questionId = answeredAfterLeadRelease();
    d.write(OWNER_ACTOR, (w, s) =>
      s.messages.withdraw(w, { question_id: questionId, reason: 'The dependent task is done.' }),
    );
    expect(
      d.row<{ withdrawn_reason: string; answer: string; read_by_agent_at: string | null }>(
        'SELECT withdrawn_reason, answer, read_by_agent_at FROM questions WHERE id = ?',
        questionId,
      ),
    ).toMatchObject({
      withdrawn_reason: 'The dependent task is done.',
      answer: 'Per serving.',
      read_by_agent_at: null,
    });
    expect(
      d.services.items.get(d.read(OWNER_ACTOR), { id: 'RCP-17', view: 'standard' }).item
        .open_question,
    ).toBeNull();
    expect(questionSuccessorCandidates(d.server.runtime.db, questionId, []).status).toBe(
      'withdrawn',
    );
  });

  it('keeps a current lead and a delivered answer protected', () => {
    const { questionId, runId, lead } = answeredWithLead();
    expect(
      d.fails(
        OWNER_ACTOR,
        (w, s) => s.messages.withdraw(w, { question_id: questionId, reason: 'No longer needed.' }),
        'conflict',
      ).message,
    ).toContain('already answered');
    const read = d.read(lead);
    const result = d.services.items.get(read, { id: 'RCP-17', view: 'standard' });
    expect(result.delivery?.question_ids).toEqual([questionId]);
    d.services.messages.markDelivered(read, result.delivery!);
    d.write(lead, (w, s) => s.runs.release(w, { id: 'RCP-17', run_id: runId, reason: 'Handoff.' }));
    d.fails(
      OWNER_ACTOR,
      (w, s) => s.messages.withdraw(w, { question_id: questionId, reason: 'No longer needed.' }),
      'conflict',
    );
  });

  it('allows a named coordinator after release and refuses an unrelated agent', () => {
    const { questionId, runId, lead } = answeredWithLead();
    d.write(OWNER_ACTOR, (w, s) =>
      s.projects.setDefaultSatisfiedWhen(w, {
        key: 'RCP',
        coordinators: ['orca-coordinator'],
      }),
    );
    d.write(lead, (w, s) => s.runs.release(w, { id: 'RCP-17', run_id: runId, reason: 'Handoff.' }));
    const other = d.agent('claude', { label: 'unrelated' });
    d.fails(
      other,
      (w, s) => s.messages.withdraw(w, { question_id: questionId, reason: 'No longer needed.' }),
      'forbidden',
    );
    d.write(d.agent('claude', { label: 'orca-coordinator' }), (w, s) =>
      s.messages.withdraw(w, {
        question_id: questionId,
        reason: 'The dependent task is done.',
        coordinator: 'orca-coordinator',
      }),
    );
    expect(
      d.row<{ withdrawn_by: string }>('SELECT withdrawn_by FROM questions WHERE id = ?', questionId)
        .withdrawn_by,
    ).toBe('orca-coordinator (coordinator)');
  });

  it('does not consume a stale delivery receipt after the owner marks the answer moot', () => {
    const { questionId, runId, lead } = answeredWithLead();
    const read = d.read(lead);
    const receipt = d.services.items.get(read, { id: 'RCP-17', view: 'standard' }).delivery;
    expect(receipt?.question_ids).toEqual([questionId]);
    d.write(lead, (w, s) => s.runs.release(w, { id: 'RCP-17', run_id: runId, reason: 'Handoff.' }));
    d.write(OWNER_ACTOR, (w, s) =>
      s.messages.withdraw(w, { question_id: questionId, reason: 'The dependent task is done.' }),
    );
    d.services.messages.markDelivered(read, receipt!);
    expect(
      d.row<{ read_by_agent_at: string | null }>(
        'SELECT read_by_agent_at FROM questions WHERE id = ?',
        questionId,
      ).read_by_agent_at,
    ).toBeNull();
  });
});
