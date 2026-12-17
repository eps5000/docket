/**
 * DKT-663 activation: several questions are the default, and the older
 * single-question item field still names the most urgent question.
 * The disposable backup rehearsal also starts the previous image on a copy.
 */
import { afterEach, expect, it } from 'vitest';
import type { In } from '../../src/domain/contracts.js';
import { askForm } from '../helpers.js';
import { startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
afterEach(() => d?.cleanup());

it('shows two open questions by default and keeps one needed question in open_question', () => {
  d = startDomain();
  const actor = d.agent('codex');
  const { run_id } = d.write(actor, (w, s) => s.runs.claim(w, { id: 'RCP-1' } as In<'claim_lead'>));
  const lead = { ...actor, run_id };
  const ask = (text: string) =>
    d.write(lead, (w, s) =>
      s.messages.askOwner(w, {
        id: 'RCP-1',
        run_id,
        reach: 'epic',
        ...askForm(text),
      }),
    );
  ask('First question?');
  d.clock.advance(1000);
  ask('Second question?');

  const stored = d.rows<{ id: string; text: string }>(
    "SELECT id, text FROM questions WHERE item_id = 'RCP-1' AND answered_at IS NULL AND withdrawn_at IS NULL ORDER BY created_at DESC, id DESC",
  );
  expect(stored.map((q) => q.text)).toEqual(['Second question?', 'First question?']);
  const item = d.services.items.get(d.read(), { id: 'RCP-1', view: 'standard' }).item;
  expect(item.open_question?.id).toBe(stored[1]?.id);
  const set = d.services.questions.set(d.read(), { item_id: 'RCP-1' });
  expect(set.questions.map((q) => q.id).sort()).toEqual(stored.map((q) => q.id).sort());
});
