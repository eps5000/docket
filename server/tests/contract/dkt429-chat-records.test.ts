import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chatReadResponse } from '@docket/shared';
import { addProject, startDomain, type Domain } from '../us1-helpers.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { askForm } from '../helpers.js';

let d: Domain;

beforeEach(() => {
  d = startDomain({ seed: false });
  addProject(d, 'TST');
});
afterEach(() => d.cleanup());

function runningChat(session = 'sess-codex') {
  const sent = d.write(OWNER_ACTOR, (w, s) =>
    s.chats.send(w, 'ch_a_TST', 'Please record this.', 0),
  );
  d.sql
    .prepare(
      "UPDATE chat_turns SET state = 'running', mcp_session_id = ?, lease_until = ? WHERE id = ?",
    )
    .run(session, '2099-01-01T00:00:00.000Z', sent.turn.id);
  return { turn: sent.turn.id, message: sent.message.id };
}

function eventData(type: string) {
  return d
    .rows<{ data: string }>('SELECT data FROM events WHERE type = ? ORDER BY seq', type)
    .map((row) => JSON.parse(row.data) as Record<string, unknown>);
}

describe('DKT-429 chat record tagging and provenance', () => {
  it('tags every record mutation from the registered session only while its turn runs', () => {
    const source = runningChat();
    const agent = d.agent('codex');
    const item = d.write(agent, (w, s) =>
      s.items.create(w, {
        project: 'TST',
        type: 'Implementation',
        title: 'Chat work',
        priority: 2,
        status: 'planning',
      }),
    );
    d.write(agent, (w, s) =>
      s.decisions.publish(w, {
        project: 'TST',
        scope: { kind: 'project' },
        title: 'Chat choice',
        decision: 'Use this choice.',
      }),
    );
    d.write(agent, (w, s) =>
      s.messages.askOwner(w, {
        id: item.id,
        ...askForm('Which option?'),
      } as never),
    );
    d.write(agent, (w, s) =>
      s.items.update(w, {
        id: item.id,
        expected_version: item.version,
        owner_steps: [{ kind: 'owner_decision', target: item.id, text: 'Choose the option.' }],
      } as never),
    );
    d.write(agent, (w, s) =>
      s.documents.put(w, {
        item_id: item.id,
        name: 'chat-notes.md',
        kind: 'planning',
        content_text: '# Chat notes',
      } as never),
    );
    const other = d.write(agent, (w, s) =>
      s.items.create(w, {
        project: 'TST',
        type: 'Implementation',
        title: 'Linked work',
        priority: 2,
        status: 'planning',
      }),
    );
    d.write(agent, (w, s) =>
      s.links.link(w, {
        from: item.id,
        to: other.id,
        type: 'relates',
        reason: 'Same chat work.',
      }),
    );
    for (const type of [
      'decision.published',
      'question.asked',
      'item.updated',
      'document.added',
      'item.created',
      'link.added',
    ]) {
      expect(eventData(type).length, type).toBeGreaterThan(0);
      for (const data of eventData(type))
        expect(data, type).toMatchObject({ chat_turn: source.turn, chat_message: source.message });
    }
    d.write(d.agent('claude'), (w, s) =>
      s.decisions.publish(w, {
        project: 'TST',
        scope: { kind: 'project' },
        title: 'Other session',
        decision: 'Unrelated.',
      }),
    );
    expect(eventData('decision.published').at(-1)).not.toHaveProperty('chat_turn');
    d.sql.prepare("UPDATE chat_turns SET state = 'done' WHERE id = ?").run(source.turn);
    d.write(agent, (w, s) =>
      s.decisions.publish(w, {
        project: 'TST',
        scope: { kind: 'project' },
        title: 'After turn',
        decision: 'Later.',
      }),
    );
    expect(eventData('decision.published').at(-1)).not.toHaveProperty('chat_turn');
  });

  it('serves a card naming the record, link and source message in the chat read', () => {
    const source = runningChat();
    const decision = d.write(d.agent('codex'), (w, s) =>
      s.decisions.publish(w, {
        project: 'TST',
        scope: { kind: 'project' },
        title: 'Chat choice',
        decision: 'Use this choice.',
      }),
    );
    const read = d.services.chats.advisor(d.read(OWNER_ACTOR), 'TST');
    expect(chatReadResponse.safeParse(read).success).toBe(true);
    expect(read.cards).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'decision',
          record_id: decision.id,
          title: 'Chat choice',
          href: expect.stringContaining(decision.id),
          source_message_id: source.message,
          turn_id: source.turn,
        }),
      ]),
    );
  });

  it('accepts only an owner message in the calling turn as owner words via chat', () => {
    const source = runningChat();
    const agent = d.agent('codex');
    const base = {
      project: 'TST',
      scope: { kind: 'project' as const },
      title: 'Owner chat choice',
      decision: 'Use the owner choice.',
      provenance: 'relayed' as const,
    };
    const ownerWords = d.write(agent, (w, s) =>
      s.decisions.publish(w, {
        ...base,
        relayed_from: `chat:${source.message}`,
      }),
    );
    expect(ownerWords).toMatchObject({
      authority: 'owner',
      relayed_from: `chat:${source.message}`,
    });
    const foreign = d.write(OWNER_ACTOR, (w, s) => s.chats.send(w, 'ch_a_TST', 'Another turn.', 1));
    const unconfirmed = d.write(agent, (w, s) =>
      s.decisions.publish(w, {
        ...base,
        title: 'Wrong turn',
        relayed_from: `chat:${foreign.message.id}`,
      }),
    );
    expect(unconfirmed).toMatchObject({ authority: 'agent', provenance: 'relayed' });
    const withdrawn = d.write(OWNER_ACTOR, (w, s) =>
      s.decisions.withdraw(w, {
        decision_id: ownerWords.id,
        reason: 'Undo the chat choice.',
      }),
    );
    expect(withdrawn.status).toBe('withdrawn');
  });
});
