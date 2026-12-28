import type { WaitingOn } from '@docket/shared';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { answersOnce, waitCheckOnce } from '../../src/jobs/sweeper.js';
import { askForm } from '../helpers.js';
import { startDomain, type Domain } from '../us1-helpers.js';
import { decide, declare, newTicket, submit, type Ticket } from '../us3-helpers.js';

let d: Domain;
let ticket: Ticket;
beforeEach(() => {
  d = startDomain();
  ticket = newTicket(d);
});
afterEach(() => d.cleanup());

function park(waiting_on: WaitingOn, reason = 'Waiting for the next step') {
  d.write(ticket.agent, (w, s) => s.runs.park(w, { run_id: ticket.run_id, reason, waiting_on }));
  expect(card().resume_ready).toBe(false);
  d.clock.advance(1000);
}
const card = () =>
  d.services.context.getContext(d.read(), { id: ticket.id, budget: 'small' }).wait!;
const unattended = () =>
  d.services.views
    .needsYou(d.read(OWNER_ACTOR), { scope: 'all' })
    .problems.filter((p) => p.kind === 'resume_unattended' && p.run_id === ticket.run_id);
function expectReady(reason: string) {
  expect(card().resume_ready).toBe(true);
  expect(card().resumes_when).toContain(reason);
  waitCheckOnce(d.server.runtime);
  waitCheckOnce(d.server.runtime);
  const events = d.rows<{ summary: string }>(
    "SELECT summary FROM events WHERE item_id=? AND type='run.resume_ready'",
    ticket.id,
  );
  expect(events).toHaveLength(1);
  expect(events[0]!.summary).toContain(reason);
  expect(card().resume_ready).toBe(true);
}

function answer(reason?: string, batch = true) {
  const ask = (text: string) =>
    d.write(ticket.agent, (w, s) =>
      s.messages.askOwner(w, {
        id: ticket.id,
        ...askForm(text),
        reach: 'ticket',
        run_id: ticket.run_id,
      }),
    );
  const questions = [ask('Which unit belongs on the card?')];
  if (batch) questions.push(ask('Which unit belongs on the label?'));
  park({ person: true }, reason);
  for (const { question_id } of questions) {
    d.write(OWNER_ACTOR, (w, s) =>
      s.questions.answer(w, {
        question_id: question_id!,
        expected_version: 1,
        option: 'Per 100 g',
      }),
    );
    if (batch) expect(card().resume_ready).toBe(false);
  }
}
it('marks a single answer ready immediately', () => {
  answer(undefined, false);
  expectReady('the saved answer is ready');
});
it('waits for delivery and signals the owner answer once', () => {
  answer();
  d.write(OWNER_ACTOR, (w, s) => s.questions.sendNow(w, { item_id: ticket.id }));
  expectReady('the saved answer is ready');
});
it('raises the unattended Problem exactly one limit after the answer becomes readable', () => {
  answer();
  d.clock.advance(120_000);
  expect(card().resume_ready).toBe(true);
  d.clock.advance(d.server.runtime.config.resumeUnattendedMs - 1);
  expect(unattended()).toEqual([]);
  d.clock.advance(1);
  expect(unattended()).toMatchObject([
    { item_id: ticket.id, reason: expect.stringContaining('the saved answer is ready') },
  ]);
});
it('keeps the original readiness time and event when delivery runs late', () => {
  answer();
  d.clock.advance(120_000);
  expectReady('the saved answer is ready');
  d.clock.advance(1_000);
  expect(answersOnce(d.server.runtime)).toBe(1);
  expectReady('the saved answer is ready');
  d.clock.advance(d.server.runtime.config.resumeUnattendedMs - 1_000);
  expect(unattended()).toHaveLength(1);
});
it('preserves an active owner hold even after delivery', () => {
  const hold = d.write(OWNER_ACTOR, (w, s) =>
    s.decisions.publish(w, {
      project: 'RCP',
      scope: { kind: 'project' },
      title: 'Pause this work',
      decision: 'Hold until the next release.',
    }),
  );
  answer('Paused by ' + hold.id);
  d.clock.advance(120_000 + d.server.runtime.config.resumeUnattendedMs);
  expect(card()).toMatchObject({ resume_ready: false, held_by: { decision_id: hold.id } });
  expect(unattended()).toEqual([]);
});
it('signals an owner review decision requesting changes', () => {
  const [hr] = declare(d, ticket, ['Check the preview']);
  submit(d, ticket);
  park({ person: true });
  decide(d, ticket.id, 1, [
    { hr_item_id: hr!.id, kind: 'changes', note: 'Increase the type size.', into: 'checklist' },
  ]);
  expectReady('the owner decided the review');
});
it('matches a named coordinator wake by actor, event and source after parking', () => {
  const event = 'Preview checks finished';
  const note = (label: string, id = 'RCP-17', text = event) =>
    d.write(d.agent('orca', { label }), (w, s) => s.evidence.addNote(w, { id, text }));
  note('coordinator');
  d.clock.advance(1000);
  park({
    orchestrator: true,
    wake: {
      actor: 'coordinator',
      event,
      source_item: 'RCP-17',
      due_at: new Date(d.clock.now().getTime() + 60_000).toISOString(),
    },
  });
  note('other');
  note('coordinator', ticket.id);
  note('coordinator', 'RCP-17', 'Still waiting');
  expect(card().resume_ready).toBe(false);
  note('coordinator');
  expectReady('the coordinator wake arrived');
  d.clock.advance(d.server.runtime.config.resumeUnattendedMs);
  expect(unattended()).toHaveLength(1);
});
it('names the canceled ticket without requiring the host to resume the run', () => {
  park({ items: ['RCP-17'] });
  d.write(OWNER_ACTOR, (w, s) =>
    s.items.setStatus(w, {
      id: 'RCP-17',
      status: 'canceled',
      reason: 'Superseded by another implementation.',
    }),
  );
  expectReady('RCP-17 was canceled');
});
