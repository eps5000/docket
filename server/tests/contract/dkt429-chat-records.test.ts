import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatReadResponse } from '@docket/shared';
import { addProject, startDomain, type Domain } from '../us1-helpers.js';
import { OWNER_ACTOR, registerChatSession } from '../../src/domain/write.js';
import { decisionHold, heldByOwner } from '../../src/domain/decision-hold.js';
import { askForm } from '../helpers.js';
import { startHarness } from './harness.js';
import { ORIGIN } from '../integration/harness.js';

let d: Domain;

beforeEach(() => {
  d = startDomain({ seed: false });
  addProject(d, 'TST');
});
afterEach(() => d.cleanup());

function runningChat(session = 'sess-codex', secondBody?: string) {
  const sent = d.write(OWNER_ACTOR, (w, s) =>
    s.chats.send(w, 'ch_a_TST', 'Please record this.', 0),
  );
  const second = secondBody
    ? d.write(OWNER_ACTOR, (w, s) => s.chats.send(w, 'ch_a_TST', secondBody, 1))
    : null;
  d.sql
    .prepare(
      "UPDATE chat_turns SET state = 'running', mcp_session_id = ?, lease_until = ? WHERE id = ?",
    )
    .run(session, '2099-01-01T00:00:00.000Z', sent.turn.id);
  registerChatSession(d.server.runtime.db, session);
  return {
    turn: sent.turn.id,
    message: sent.message.id,
    second_message: second?.message.id ?? null,
  };
}

function eventData(type: string) {
  return d
    .rows<{ data: string }>('SELECT data FROM events WHERE type = ? ORDER BY seq', type)
    .map((row) => JSON.parse(row.data) as Record<string, unknown>);
}

describe('DKT-429 chat record tagging and provenance', () => {
  it('links records from a retried turn to its original owner message', () => {
    const sent = d.write(OWNER_ACTOR, (w, s) =>
      s.chats.send(w, 'ch_a_TST', 'Please record this after retry.', 0),
    );
    d.write(OWNER_ACTOR, (w, s) => s.chats.stop(w, 'ch_a_TST', 1));
    const retry = d.write(OWNER_ACTOR, (w, s) => s.chatTurns.retry(w, 'ch_a_TST', sent.turn.id, 2));
    d.sql
      .prepare(
        "UPDATE chat_turns SET state = 'running', mcp_session_id = ?, lease_until = ? WHERE id = ?",
      )
      .run('sess-codex', '2099-01-01T00:00:00.000Z', retry.turn.id);
    registerChatSession(d.server.runtime.db, 'sess-codex');
    const item = d.write(d.agent('codex'), (w, s) =>
      s.items.create(w, {
        project: 'TST',
        type: 'Implementation',
        title: 'Retried work',
        priority: 2,
        status: 'planning',
      }),
    );
    expect(d.services.chats.advisor(d.read(OWNER_ACTOR), 'TST').cards).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          record_id: item.id,
          turn_id: retry.turn.id,
          source_message_id: sent.message.id,
        }),
      ]),
    );
  });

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
    const epic = d.write(agent, (w, s) =>
      s.items.create(w, {
        project: 'TST',
        type: 'Epic',
        title: 'Chat planning',
        priority: 2,
        status: 'planning',
      }),
    );
    const planningAsk = askForm('Confirm the outcome?');
    d.write(agent, (w, s) =>
      s.messages.askOwner(w, {
        id: epic.id,
        ...planningAsk,
        options: [
          { ...planningAsk.options[0], label: 'Confirm outcomes' },
          { ...planningAsk.options[1], label: 'Request changes' },
        ],
        form: { kind: 'confirm_outcomes', outcomes: 'Deliver the chat plan.' },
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
    const cards = d.services.chats.advisor(d.read(OWNER_ACTOR), 'TST').cards;
    expect(new Set(cards.map((card) => card.kind))).toEqual(
      new Set(['decision', 'question', 'planning_form', 'owner_step', 'document', 'item', 'link']),
    );
    for (const card of cards) {
      expect(card.record_id).toBeTruthy();
      expect(card.href).toMatch(/^\//);
      expect(card.source_message_id).toBe(source.message);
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
    d.sql
      .prepare("UPDATE chat_turns SET state = 'running', lease_until = ? WHERE id = ?")
      .run('2000-01-01T00:00:00.000Z', source.turn);
    d.write(agent, (w, s) =>
      s.decisions.publish(w, {
        project: 'TST',
        scope: { kind: 'project' },
        title: 'Expired turn',
        decision: 'Later.',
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

  it('serves a card naming the record, link and source message in the chat API read', async () => {
    const source = runningChat();
    const decision = d.write(d.agent('codex'), (w, s) =>
      s.decisions.publish(w, {
        project: 'TST',
        scope: { kind: 'project' },
        title: 'Chat choice',
        decision: 'Use this choice.',
      }),
    );
    const response = await d.server.request('/api/projects/TST/chats/advisor');
    expect(response.status).toBe(200);
    const read = (await response.json()) as ReturnType<typeof d.services.chats.advisor>;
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

  it('reads current question and decision state for historical chat cards', () => {
    runningChat();
    const agent = d.agent('codex');
    const item = d.write(agent, (w, s) =>
      s.items.create(w, {
        project: 'TST',
        type: 'Implementation',
        title: 'Choice',
        priority: 2,
        status: 'planning',
      }),
    );
    const question = d.write(agent, (w, s) =>
      s.messages.askOwner(w, {
        id: item.id,
        ...askForm('Which option?'),
      } as never),
    );
    const decision = d.write(agent, (w, s) =>
      s.decisions.publish(w, {
        project: 'TST',
        scope: { kind: 'project' },
        title: 'Old decision',
        decision: 'Do it.',
      }),
    );
    const cards = () => d.services.chats.advisor(d.read(OWNER_ACTOR), 'TST').cards;
    expect(cards().find((card) => card.record_id === question.question_id)?.state).toBe('open');
    expect(cards().find((card) => card.record_id === decision.id)?.state).toBe('active');
    d.sql
      .prepare('UPDATE questions SET answered_at = ?, answer = ?, answer_choice = ? WHERE id = ?')
      .run(
        '2026-12-12T01:01:00Z',
        'Chose: Yes',
        JSON.stringify({ option: 'Yes' }),
        question.question_id,
      );
    d.sql.prepare("UPDATE decision_records SET status = 'withdrawn' WHERE id = ?").run(decision.id);
    expect(cards().find((card) => card.record_id === question.question_id)).toMatchObject({
      state: 'answered',
      answer: 'Yes',
    });
    expect(cards().find((card) => card.record_id === decision.id)?.state).toBe('withdrawn');
  });

  it('links each decision card to the page that shows its scope', () => {
    runningChat();
    const agent = d.agent('codex');
    const epic = d.write(agent, (w, s) =>
      s.items.create(w, {
        project: 'TST',
        type: 'Epic',
        title: 'Scoped epic',
        priority: 2,
        status: 'planning',
      }),
    );
    const item = d.write(agent, (w, s) =>
      s.items.create(w, {
        project: 'TST',
        type: 'Implementation',
        title: 'Scoped item',
        priority: 2,
        status: 'planning',
      }),
    );
    d.sql
      .prepare(
        "INSERT INTO labels (id, project_key, name, created_at, updated_at) VALUES ('lbl_chat_scope', 'TST', 'chat-ui', ?, ?)",
      )
      .run('2026-12-12T00:00:00.000Z', '2026-12-12T00:00:00.000Z');
    const publish = (
      title: string,
      scope: { kind: 'project' | 'epic' | 'item' | 'label'; id?: string },
    ) =>
      d.write(agent, (w, s) =>
        s.decisions.publish(w, {
          project: 'TST',
          scope,
          title,
          decision: 'Use this scope.',
        }),
      );
    const project = publish('Project choice', { kind: 'project' });
    const epicDecision = publish('Epic choice', { kind: 'epic', id: epic.id });
    const itemDecision = publish('Item choice', { kind: 'item', id: item.id });
    const labelDecision = publish('Label choice', { kind: 'label', id: 'chat-ui' });
    const cards = d.services.chats.advisor(d.read(OWNER_ACTOR), 'TST').cards;
    const href = (id: string) => cards.find((card) => card.record_id === id)?.href;
    expect(href(project.id)).toBe(`/projects/TST/decisions?decision=${project.id}`);
    expect(href(epicDecision.id)).toBe(`/items/${epic.id}?tab=details`);
    expect(href(itemDecision.id)).toBe(`/items/${item.id}?tab=details`);
    expect(href(labelDecision.id)).toBe(`/labels/TST/chat-ui?decision=${labelDecision.id}`);
  });

  it('shows cards for a running event-triggered turn before its first output', () => {
    const source = runningChat();
    d.sql.prepare('UPDATE chat_messages SET turn_id = NULL WHERE id = ?').run(source.message);
    const item = d.write(d.agent('codex'), (w, s) =>
      s.items.create(w, {
        project: 'TST',
        type: 'Implementation',
        title: 'Event-triggered work',
        priority: 2,
        status: 'planning',
      }),
    );
    const read = d.services.chats.advisor(d.read(OWNER_ACTOR), 'TST');
    expect(read.cards).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ record_id: item.id, turn_id: source.turn }),
      ]),
    );
  });

  it('keeps a finished no-output turn card after a newer turn starts', () => {
    const source = runningChat();
    d.sql.prepare('UPDATE chat_messages SET turn_id = NULL WHERE id = ?').run(source.message);
    const item = d.write(d.agent('codex'), (w, s) =>
      s.items.create(w, {
        project: 'TST',
        type: 'Implementation',
        title: 'Finished event work',
        priority: 2,
        status: 'planning',
      }),
    );
    d.sql.prepare("UPDATE chat_turns SET state = 'done' WHERE id = ?").run(source.turn);
    d.write(OWNER_ACTOR, (w, s) => s.chats.send(w, 'ch_a_TST', 'A newer turn.', 1));
    expect(d.services.chats.advisor(d.read(OWNER_ACTOR), 'TST').cards).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ record_id: item.id, turn_id: source.turn }),
      ]),
    );
  });

  it('links records in another authorised project from the same chat turn', () => {
    addProject(d, 'OTH');
    const source = runningChat();
    const decision = d.write(d.agent('codex'), (w, s) =>
      s.decisions.publish(w, {
        project: 'OTH',
        scope: { kind: 'project' },
        title: 'Other project choice',
        decision: 'Use it.',
      }),
    );
    expect(d.services.chats.advisor(d.read(OWNER_ACTOR), 'TST').cards).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          record_id: decision.id,
          turn_id: source.turn,
          href: expect.stringContaining('/projects/OTH/decisions'),
        }),
      ]),
    );
  });

  it('pages card projection and batches record metadata', () => {
    runningChat();
    for (let i = 0; i < 60; i++)
      d.write(d.agent('codex'), (w, s) =>
        s.items.create(w, {
          project: 'TST',
          type: 'Implementation',
          title: `Card ${i}`,
          priority: 2,
          status: 'planning',
        }),
      );
    const prepare = vi.spyOn(d.sql, 'prepare');
    const first = d.services.chats.advisor(d.read(OWNER_ACTOR), 'TST');
    const metadataQueries = prepare.mock.calls.filter(
      ([sql]) => typeof sql === 'string' && sql.includes('FROM items WHERE id = ?'),
    );
    prepare.mockRestore();
    expect(first.cards).toHaveLength(50);
    expect(first.cards_next_after).toBeTypeOf('number');
    expect(metadataQueries).toHaveLength(0);
    const next = d.services.chats.messages(
      d.read(OWNER_ACTOR),
      'ch_a_TST',
      undefined,
      first.cards_next_after!,
    );
    expect(next.cards).toHaveLength(10);
    expect(next.cards_next_after).toBeNull();
  });

  it('returns one card for a record changed across card cursor pages', () => {
    runningChat();
    let item = d.write(d.agent('codex'), (w, s) =>
      s.items.create(w, {
        project: 'TST',
        type: 'Implementation',
        title: 'Repeated work',
        priority: 2,
        status: 'planning',
      }),
    );
    for (let i = 0; i < 55; i++) {
      item = d.write(d.agent('codex'), (w, s) =>
        s.items.update(w, {
          id: item.id,
          expected_version: item.version,
          title: `Repeated work ${i}`,
        } as never),
      );
    }
    const first = d.services.chats.advisor(d.read(OWNER_ACTOR), 'TST');
    const next = first.cards_next_after
      ? d.services.chats.messages(
          d.read(OWNER_ACTOR),
          'ch_a_TST',
          undefined,
          first.cards_next_after,
        )
      : { cards: [] };
    expect(
      [...first.cards, ...next.cards].filter((card) => card.record_id === item.id),
    ).toHaveLength(1);
    expect(first.cards_next_after).toBeNull();
  });

  it('uses an indexed chat card lookup independent of unrelated events', () => {
    const plan = d.sql
      .prepare(
        'EXPLAIN QUERY PLAN SELECT event_seq FROM chat_record_events WHERE chat_id = ? AND event_seq > ? ORDER BY event_seq LIMIT 51',
      )
      .all('ch_a_TST', 0) as { detail: string }[];
    expect(plan.some((row) => row.detail.includes('chat_record_events_chat_seq'))).toBe(true);
  });

  it('does no chat-turn SQL lookup for an agent write outside a chat', () => {
    const prepare = vi.spyOn(d.sql, 'prepare');
    d.write(d.agent('codex'), (w, s) =>
      s.items.create(w, {
        project: 'TST',
        type: 'Implementation',
        title: 'Ordinary work',
        priority: 2,
        status: 'planning',
      }),
    );
    const chatLookups = prepare.mock.calls.filter(
      ([sql]) => typeof sql === 'string' && sql.includes('FROM chat_turns'),
    );
    prepare.mockRestore();
    expect(chatLookups).toHaveLength(0);
  });

  it('removes a stopped turn session from the hot-path gate', () => {
    runningChat();
    d.write(OWNER_ACTOR, (w, s) => s.chats.stop(w, 'ch_a_TST', 1));
    const prepare = vi.spyOn(d.sql, 'prepare');
    d.write(d.agent('codex'), (w, s) =>
      s.items.create(w, {
        project: 'TST',
        type: 'Implementation',
        title: 'After Stop',
        priority: 2,
        status: 'planning',
      }),
    );
    const chatLookups = prepare.mock.calls.filter(
      ([sql]) => typeof sql === 'string' && sql.includes('FROM chat_turns'),
    );
    prepare.mockRestore();
    expect(chatLookups).toHaveLength(0);
  });

  it('accepts only an owner message in the calling turn chat as owner words via chat', async () => {
    const source = runningChat('sess-codex', 'Use this exact choice too.');
    const agent = d.agent('codex');
    const item = d.write(agent, (w, s) =>
      s.items.create(w, {
        project: 'TST',
        type: 'Implementation',
        title: 'Decision consumer',
        priority: 2,
        status: 'planning',
      }),
    );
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
      authority: 'agent',
      relayed_from: `chat:${source.message}`,
    });
    expect(eventData('decision.published').at(-1)).toMatchObject({
      chat_turn: source.turn,
      chat_message: source.message,
      authority: 'agent',
      owner_words_via_chat: true,
    });
    expect(ownerWords).not.toHaveProperty('owner_words_via_chat');
    const readResponse = await d.server.request('/api/decisions?project=TST');
    expect(readResponse.status).toBe(200);
    const read = (await readResponse.json()) as { items: Array<Record<string, unknown>> };
    expect(read.items.find((record) => record.id === ownerWords.id)).toMatchObject({
      chat_provenance: {
        kind: 'owner_words_via_chat',
        message_id: source.message,
        chat_id: 'ch_a_TST',
        project: 'TST',
        item_id: null,
      },
    });
    const held = decisionHold(d.server.runtime.db, {
      item_id: item.id,
      parked_reason: ownerWords.id,
    });
    expect(held.decision?.id).toBe(ownerWords.id);
    expect(heldByOwner(held)).toBe(false);
    const secondWords = d.write(agent, (w, s) =>
      s.decisions.publish(w, {
        ...base,
        title: 'Second owner words',
        relayed_from: `chat:${source.second_message}`,
      }),
    );
    expect(secondWords.authority).toBe('agent');
    expect(eventData('decision.published').at(-1)).toMatchObject({
      chat_turn: source.turn,
      chat_message: source.second_message,
    });
    addProject(d, 'OTH');
    const foreign = d.write(OWNER_ACTOR, (w, s) => s.chats.send(w, 'ch_a_OTH', 'Another chat.', 0));
    const unconfirmed = d.write(agent, (w, s) =>
      s.decisions.publish(w, {
        ...base,
        title: 'Wrong chat',
        relayed_from: `chat:${foreign.message.id}`,
      }),
    );
    expect(unconfirmed).toMatchObject({ authority: 'agent', provenance: 'relayed' });
    const queued = d.write(OWNER_ACTOR, (w, s) =>
      s.chats.send(w, 'ch_a_TST', 'A later message.', 2),
    );
    const future = d.write(agent, (w, s) =>
      s.decisions.publish(w, {
        ...base,
        title: 'Future message',
        relayed_from: `chat:${queued.message.id}`,
      }),
    );
    expect(future).toMatchObject({ authority: 'agent', provenance: 'relayed' });
    const missing = d.write(agent, (w, s) =>
      s.decisions.publish(w, {
        ...base,
        title: 'Missing message',
        relayed_from: 'chat:cm_missing',
      }),
    );
    expect(missing).toMatchObject({ authority: 'agent', provenance: 'relayed' });
    const withdrawn = d.write(OWNER_ACTOR, (w, s) =>
      s.decisions.withdraw(w, {
        decision_id: ownerWords.id,
        reason: 'Undo the chat choice.',
      }),
    );
    expect(withdrawn.status).toBe('withdrawn');
  });

  it('uses the MCP transport session registered by the host, never another client session', async () => {
    const key = 'host_test_capability_1234567890123456';
    const h = await startHarness({ env: { DOCKET_HOST_RECEIPT_KEY: key } });
    try {
      const request = async (path: string, body: object, host = false, lease?: string) => {
        const response = await h.server.app.request(`${ORIGIN}${path}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(host ? { 'x-docket-host-capability': key } : {}),
            ...(lease ? { 'x-docket-turn-lease': lease } : {}),
          },
          body: JSON.stringify(body),
        });
        expect(response.status, path).toBe(200);
        return response.json() as Promise<Record<string, unknown>>;
      };
      await request(
        '/agent/chats/runner-heartbeat',
        {
          version: 'test',
          agents: [{ name: 'codex', state: 'configured' }],
        },
        true,
      );
      const sent = await request('/api/chats/ch_a_RCP/messages', {
        body: 'Record a choice.',
        agent: 'codex',
        expected_version: 0,
        idempotency_key: 'owner-send',
      });
      const turn = (sent.turn as { id: string }).id;
      const message = (sent.message as { id: string }).id;
      const claim = await request(
        `/agent/chats/turns/${turn}/claim`,
        {
          idempotency_key: 'host-claim',
        },
        true,
      );
      const session = h.server.runtime.mcp.sessions().find((entry) => entry.client === 'codex')!;
      await request(
        `/agent/chats/turns/${turn}/session`,
        {
          mcp_session_id: session.session_id,
          agent_session_id: 'acp-test',
          agent: 'codex',
        },
        true,
        claim.lease_token as string,
      );
      const input = {
        project: 'RCP',
        scope: { kind: 'project' },
        title: 'From turn',
        decision: 'Use the chat choice.',
      };
      expect((await h.call('publish_decision', input, h.b)).isError).toBeFalsy();
      const tagged = eventDataFrom(h.server.runtime.db.sqlite, 'decision.published');
      expect(tagged.at(-1)).toMatchObject({ chat_turn: turn, chat_message: message });
      expect(
        (await h.call('publish_decision', { ...input, title: 'Other session' }, h.a)).isError,
      ).toBeFalsy();
      expect(
        eventDataFrom(h.server.runtime.db.sqlite, 'decision.published').at(-1),
      ).not.toHaveProperty('chat_turn');
    } finally {
      await h.close();
    }
  });
});

function eventDataFrom(sql: Domain['sql'], type: string) {
  return (
    sql.prepare('SELECT data FROM events WHERE type = ? ORDER BY seq').all(type) as {
      data: string;
    }[]
  ).map((row) => JSON.parse(row.data) as Record<string, unknown>);
}
