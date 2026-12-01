import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { In } from '../../src/domain/contracts.js';
import { OWNER_ACTOR, type Actor } from '../../src/domain/write.js';
import { startDomain, type Domain } from '../us1-helpers.js';
import { askForm } from '../helpers.js';

let d: Domain;
let asker: Actor;
beforeEach(() => {
  d = startDomain();
  asker = d.agent('codex');
  const { run_id } = d.write(asker, (w, s) =>
    s.runs.claim(w, { id: 'RCP-17', agent_label: 'settled-question-tester' }),
  );
  asker = { ...asker, run_id };
});
afterEach(() => d.cleanup());

const ask = (question: string) =>
  d.write(asker, (w, s) => s.messages.askOwner(w, { id: 'RCP-17', ...askForm(question) }));
const note = (id: string, text: string, to?: 'producer') =>
  d.write(d.agent('codex'), (w, s) =>
    s.evidence.addNote(w, { id, text, ...(to ? { to } : {}) } as In<'add_note'>),
  );
const digest = (cursor?: string) =>
  d.services.digest.get(d.read(d.agent('codex')), {
    project: 'RCP',
    ...(cursor ? { cursor } : {}),
  });
const countQuestions = () =>
  d.row<{ n: number }>("SELECT count(*) AS n FROM questions WHERE item_id = 'RCP-17'").n;

describe('DKT-121 settled-question preflight', () => {
  it('cites an active in-scope decision before mutation and lets a genuinely new question send', () => {
    const decision = d.write(d.agent('claude'), (w, s) =>
      s.decisions.publish(w, {
        project: 'RCP',
        scope: { kind: 'item', id: 'RCP-17' },
        title: 'Retry attempt limit',
        decision: 'Retry attempts stop after three failures.',
      }),
    );
    const before = countQuestions();
    const result = ask('Which retry attempt limit should we use?');
    expect(result.settled?.matches).toEqual([
      expect.objectContaining({ kind: 'decision', id: decision.id, title: 'Retry attempt limit' }),
    ]);
    expect(countQuestions()).toBe(before);
    expect(ask('Which color should the alert use?').question_id).toMatch(/^q_/);
    expect(countQuestions()).toBe(before + 1);
  });

  it('uses only the planning document version current at Ready, with a bounded citation', () => {
    const put = (content_text: string) =>
      d.write(d.agent('claude'), (w, s) =>
        s.documents.put(w, {
          item_id: 'RCP-17',
          kind: 'planning',
          name: 'spec.md',
          content_text,
        } as In<'put_document'>),
      );
    const approved = put('Retry attempt limit is three failures.');
    d.clock.advance(1_000);
    d.write(OWNER_ACTOR, (w) =>
      w.event({
        type: 'item.status_changed',
        item_id: 'RCP-17',
        project_key: 'RCP',
        summary: 'Moved to Ready',
        data: { status: { old: 'planning', new: 'ready' } },
      }),
    );
    d.clock.advance(1_000);
    const later = put('Retry attempt limit is five failures.');
    const result = ask('Which retry attempt limit applies?');
    expect(result.settled?.matches).toEqual([
      expect.objectContaining({
        kind: 'approved_design',
        id: approved.document_version_id,
        title: 'RCP-17 spec.md v1',
        excerpt: 'Retry attempt limit is three failures.',
      }),
    ]);
    expect(result.settled?.matches[0]?.id).not.toBe(later.document_version_id);
    expect(countQuestions()).toBe(0);
  });

  it('redacts sensitive source text and never emits more than three bounded matches', () => {
    for (let i = 0; i < 5; i++)
      d.write(d.agent('claude'), (w, s) =>
        s.decisions.publish(w, {
          project: 'RCP',
          scope: { kind: 'item', id: 'RCP-17' },
          title: `Retry attempt limit ${i}`,
          decision: `Retry attempt limit is three at https://private.example/${i}.`,
        }),
      );
    const result = ask('Which retry attempt limit applies?');
    expect(result.settled?.matches).toHaveLength(3);
    for (const match of result.settled!.matches) {
      expect(match.title.length).toBeLessThanOrEqual(120);
      expect(match.excerpt.length).toBeLessThanOrEqual(240);
      expect(match.excerpt).not.toContain('https://');
    }
    expect(countQuestions()).toBe(0);
  });

  it('does not treat an unconfirmed relayed instruction as settled', () => {
    d.write(d.agent('claude'), (w, s) =>
      s.decisions.publish(w, {
        project: 'RCP',
        scope: { kind: 'item', id: 'RCP-17' },
        title: 'Retry attempt limit',
        decision: 'Retry attempts stop after three failures.',
        provenance: 'relayed',
        relayed_from: 'Owner message received today.',
      }),
    );
    expect(ask('Which retry attempt limit should we use?').question_id).toMatch(/^q_/);
  });
});

describe('DKT-121 producer-directed notes', () => {
  it('delivers only explicit recipient notes once per digest cursor and wakes a typed wait', async () => {
    const cursor = digest().cursor;
    const pending = d.server.runtime.changes.wait({
      cursor: Number(cursor),
      project: 'RCP',
      types: ['producer_note.added'],
      timeoutMs: 2_000,
    });
    note('RCP-17', 'Ordinary update.');
    expect(digest(cursor).producer_notes).toBeUndefined();
    const ordinaryOnly = await d.server.request(
      `/agent/changes/wait?cursor=${cursor}&project=RCP&types=producer_note.added&timeout_s=0`,
    );
    expect(((await ordinaryOnly.json()) as { events: unknown[] }).events).toEqual([]);
    note('RCP-17', 'Please review the source.', 'producer');
    expect((await pending).status).toBe('changed');
    const next = digest(cursor);
    expect(next.producer_notes).toEqual({
      total: 1,
      rows: [
        expect.objectContaining({
          item_id: 'RCP-17',
          text: 'Please review the source.',
        }),
      ],
    });
    expect(next.changed.rows.map((x) => x.type)).toContain('producer_note.added');
    const feed = await d.server.request(
      `/agent/changes/wait?cursor=${cursor}&project=RCP&types=producer_note.added&timeout_s=0`,
    );
    expect(((await feed.json()) as { events: { type: string; item_id: string }[] }).events).toEqual(
      [expect.objectContaining({ type: 'producer_note.added', item_id: 'RCP-17' })],
    );
    expect(digest(next.cursor).producer_notes).toBeUndefined();
  });
});
