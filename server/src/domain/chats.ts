/** Durable owner chats and queued turns; execution belongs to the host runner. */
import { ToolError, maskSecretLikeText } from '@docket/shared';
import type { ReadContext } from './contracts.js';
import { unregisterChatSession, type WriteContext } from './write.js';
import { newId } from './ids.js';
import { cardsForChat } from './chat-cards.js';
import { epicChatPhase, syncEpicChatRole } from './chat-leads.js';
import type { createChatAttachmentsService } from './chat-attachments.js';
import { mentionSuggestions, validateChatMentions, type ChatMention } from './chat-mentions.js';

const PAGE = 50;
const MAX_BYTES = 32 * 1024;
const CUT = '\n[cut to 32 KB]';

export function sanitizeAgentText(
  body: string,
  mask: (text: string) => string = maskSecretLikeText,
): string {
  const masked = mask(body);
  if (Buffer.byteLength(masked, 'utf8') <= MAX_BYTES) return masked;
  const chars = Array.from(masked);
  let low = 0;
  let high = chars.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(chars.slice(0, mid).join('') + CUT, 'utf8') <= MAX_BYTES) low = mid;
    else high = mid - 1;
  }
  return chars.slice(0, low).join('') + CUT;
}

export interface ChatRow {
  id: string;
  project_key: string;
  scope: 'advisor' | 'epic';
  item_id: string | null;
  role: string;
  agent: string | null;
  model: string | null;
  agent_session_id: string | null;
  session_agent: string | null;
  status: string;
  totals_json: string;
  last_read_message_id: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}
export interface ChatMessage {
  id: string;
  chat_id: string;
  author: 'owner' | 'agent' | 'docket';
  turn_id: string | null;
  kind: 'text' | 'card' | 'line';
  body: string;
  ref_json: string | null;
  created_at: string;
  turn_usage_json?: string | null;
  turn_cost_usd?: number | null;
  turn_agent?: string | null;
  turn_model?: string | null;
  turn_role?: string | null;
  turn_trigger_json?: string | null;
  turn_first_agent_message_id?: string | null;
  turn_started_at?: string | null;
  turn_ended_at?: string | null;
  turn_state?: ChatTurn['state'] | null;
}
export interface ChatTurn {
  id: string;
  chat_id: string;
  trigger_json: string;
  agent: string | null;
  model: string | null;
  state: 'queued' | 'running' | 'done' | 'failed' | 'interrupted' | 'waiting';
  wait_reason: string | null;
  lease_until: string | null;
  mcp_session_id: string | null;
  agent_session_id: string | null;
  usage_json: string | null;
  cost_usd: number | null;
  started_at: string | null;
  ended_at: string | null;
  version: number;
}

function identity(r: ReadContext, id: string): ChatRow {
  const advisor = /^ch_a_([A-Z]{2,5})$/.exec(id);
  if (advisor) {
    const project = r.db.sqlite
      .prepare('SELECT key FROM projects WHERE key = ? AND deleted_at IS NULL')
      .get(advisor[1]);
    if (!project) throw new ToolError('not_found', 'No chat for that project.');
    return {
      id,
      project_key: advisor[1]!,
      scope: 'advisor',
      item_id: null,
      role: 'advisor',
      agent: null,
      model: null,
      agent_session_id: null,
      session_agent: null,
      status: 'empty',
      totals_json: '{}',
      last_read_message_id: null,
      version: 0,
      created_at: r.now,
      updated_at: r.now,
    };
  }
  const epic = /^ch_e_([A-Z]{2,5}-[1-9][0-9]*)$/.exec(id);
  if (epic) {
    const item = r.db.sqlite
      .prepare(
        "SELECT i.id, i.project_key, i.status FROM items i JOIN projects p ON p.key = i.project_key WHERE i.id = ? AND i.type = 'Epic' AND p.deleted_at IS NULL",
      )
      .get(epic[1]) as { id: string; project_key: string; status: string } | undefined;
    if (!item) throw new ToolError('not_found', 'No epic chat for that item.');
    return {
      id,
      project_key: item.project_key,
      scope: 'epic',
      item_id: item.id,
      role: epicChatPhase(r.db, item.id).role,
      agent: null,
      model: null,
      agent_session_id: null,
      session_agent: null,
      status: 'empty',
      totals_json: '{}',
      last_read_message_id: null,
      version: 0,
      created_at: r.now,
      updated_at: r.now,
    };
  }
  throw new ToolError('not_found', 'No chat with that ID.');
}

function chat(r: ReadContext, id: string): ChatRow {
  const virtual = identity(r, id);
  return (
    (r.db.sqlite.prepare('SELECT * FROM chats WHERE id = ?').get(id) as ChatRow | undefined) ??
    virtual
  );
}

function readableChat(
  r: ReadContext,
  id: string,
): ChatRow & { wait_reason: string | null; retry_turn_id: string | null; cost_usd: number | null } {
  const current = chat(r, id);
  const role = current.item_id ? epicChatPhase(r.db, current.item_id).role : current.role;
  const total = r.db.sqlite
    .prepare('SELECT SUM(cost_usd) AS cost_usd FROM chat_turns WHERE chat_id = ?')
    .get(id) as { cost_usd: number | null };
  const latest = r.db.sqlite
    .prepare(
      'SELECT id, state, wait_reason, outcome, retry_count FROM chat_turns WHERE chat_id = ? ORDER BY rowid DESC LIMIT 1',
    )
    .get(id) as
    | {
        id: string;
        state: string;
        wait_reason: string | null;
        outcome: string | null;
        retry_count: number;
      }
    | undefined;
  const retryTurnId =
    latest &&
    latest.retry_count < 1 &&
    (latest.state === 'interrupted' ||
      (latest.state === 'failed' && latest.outcome === 'signed_out'))
      ? latest.id
      : null;
  if (current.status === 'failed') {
    return {
      ...current,
      role,
      wait_reason: latest?.state === 'failed' ? latest.wait_reason : null,
      retry_turn_id: retryTurnId,
      cost_usd: total.cost_usd,
    };
  }
  if (current.status !== 'waiting')
    return {
      ...current,
      role,
      wait_reason: null,
      retry_turn_id: retryTurnId,
      cost_usd: total.cost_usd,
    };
  const waiting = r.db.sqlite
    .prepare(
      "SELECT wait_reason FROM chat_turns WHERE chat_id = ? AND state = 'waiting' ORDER BY rowid DESC LIMIT 1",
    )
    .get(id) as { wait_reason: string | null } | undefined;
  return {
    ...current,
    role,
    wait_reason: waiting?.wait_reason ?? null,
    retry_turn_id: null,
    cost_usd: total.cost_usd,
  };
}

type RunnerRow = { runner_version: string; agents_json: string; last_seen_at: string };
type RunnerAgent = {
  name: string;
  state: string;
  version?: string | null;
  reason?: string;
  project_key?: string;
};
const RUNNER_LIVE_MS = 150_000; // The host reports once a minute.
/** A heartbeat is advisory until it is live and still matches this project's settings. */
export function workingChatAgents(
  r: ReadContext,
  projectKey: string,
  proposedCustomAgents?: readonly { name: string }[],
): {
  runner: { version: string; agents: RunnerAgent[]; last_seen_at: string } | null;
  live: boolean;
  working: Set<string>;
} {
  const row = r.db.sqlite
    .prepare(
      "SELECT runner_version, agents_json, last_seen_at FROM chat_runners WHERE id = 'primary'",
    )
    .get() as RunnerRow | undefined;
  if (!row) return { runner: null, live: false, working: new Set() };
  const configured = r.db.sqlite
    .prepare('SELECT custom_agents_json FROM chat_settings WHERE project_key = ?')
    .get(projectKey) as { custom_agents_json: string } | undefined;
  const customNames = new Set(
    (
      proposedCustomAgents ??
      (JSON.parse(configured?.custom_agents_json ?? '[]') as { name: string }[])
    ).map((agent) => agent.name),
  );
  const agents = (JSON.parse(row.agents_json) as RunnerAgent[]).filter(
    (agent) =>
      !agent.project_key || (agent.project_key === projectKey && customNames.has(agent.name)),
  );
  const age = Date.parse(r.now) - Date.parse(row.last_seen_at);
  const live = Number.isFinite(age) && age >= 0 && age <= RUNNER_LIVE_MS;
  return {
    live,
    working: new Set(
      live
        ? agents
            .filter((agent) => ['configured', 'ready', 'auth_unknown'].includes(agent.state))
            .map((agent) => agent.name)
        : [],
    ),
    runner: {
      version: row.runner_version,
      agents,
      last_seen_at: row.last_seen_at,
    },
  };
}

function agentMessage(r: ReadContext, chatId: string, messageId: string) {
  return r.db.sqlite
    .prepare(
      "SELECT id, created_at FROM chat_messages WHERE id = ? AND chat_id = ? AND author = 'agent'",
    )
    .get(messageId, chatId) as { id: string; created_at: string } | undefined;
}

function unread(r: ReadContext, row: ChatRow) {
  const latest = r.db.sqlite
    .prepare(
      "SELECT id, created_at FROM chat_messages WHERE chat_id = ? AND author = 'agent' ORDER BY created_at DESC, id DESC LIMIT 1",
    )
    .get(row.id) as { id: string; created_at: string } | undefined;
  const seen = row.last_read_message_id
    ? agentMessage(r, row.id, row.last_read_message_id)
    : undefined;
  const count = r.db.sqlite
    .prepare(
      "SELECT count(*) AS n FROM chat_messages WHERE chat_id = ? AND author = 'agent' AND (? IS NULL OR (created_at, id) > (?, ?))",
    )
    .get(row.id, seen?.created_at ?? null, seen?.created_at ?? null, seen?.id ?? null) as {
    n: number;
  };
  return { unread_count: count.n, latest_agent_message_id: latest?.id ?? null };
}

const MESSAGE_COLUMNS = `m.*, t.usage_json AS turn_usage_json, t.cost_usd AS turn_cost_usd,
  COALESCE(t.reply_agent,t.agent) AS turn_agent, t.model AS turn_model, t.trigger_json AS turn_trigger_json,
  t.started_at AS turn_started_at, t.ended_at AS turn_ended_at, t.state AS turn_state`;
const chatMessagesFirstPageSql = `SELECT ${MESSAGE_COLUMNS} FROM chat_messages m
    LEFT JOIN chat_turns t ON t.id = m.turn_id WHERE m.chat_id = ?
    ORDER BY m.created_at DESC, m.id DESC LIMIT ?`;
export const chatMessagesCursorSql = `SELECT ${MESSAGE_COLUMNS} FROM chat_messages m
    LEFT JOIN chat_turns t ON t.id = m.turn_id WHERE m.chat_id = ?
    AND (m.created_at, m.id) < (?, ?)
    ORDER BY m.created_at DESC, m.id DESC LIMIT ?`;

function page(r: ReadContext, id: string, before?: string, cardsAfter = 0) {
  chat(r, id);
  let cursor: { created_at: string; id: string } | undefined;
  if (before) {
    cursor = r.db.sqlite
      .prepare('SELECT created_at, id FROM chat_messages WHERE id = ? AND chat_id = ?')
      .get(before, id) as typeof cursor;
    if (!cursor) throw new ToolError('validation', 'The message cursor is not in this chat.');
  }
  const rows = (
    cursor
      ? r.db.sqlite.prepare(chatMessagesCursorSql).all(id, cursor.created_at, cursor.id, PAGE + 1)
      : r.db.sqlite.prepare(chatMessagesFirstPageSql).all(id, PAGE + 1)
  ) as ChatMessage[];
  const pageRows = rows.slice(0, PAGE);
  const turnIds = [
    ...new Set(
      pageRows.filter((row) => row.author === 'agent' && row.turn_id).map((row) => row.turn_id!),
    ),
  ];
  const firstAgent = new Map<string, string>();
  if (turnIds.length) {
    const placeholders = turnIds.map(() => '?').join(',');
    const first = r.db.sqlite
      .prepare(
        `SELECT turn_id,id FROM (
        SELECT turn_id,id,ROW_NUMBER() OVER (PARTITION BY turn_id ORDER BY created_at,id) AS position
        FROM chat_messages WHERE author = 'agent' AND turn_id IN (${placeholders})
      ) WHERE position = 1`,
      )
      .all(...turnIds) as { turn_id: string; id: string }[];
    for (const row of first) firstAgent.set(row.turn_id, row.id);
  }
  const parsed = new Map<string, unknown>();
  const cursors = new Set<number>();
  for (const message of pageRows) {
    const json = message.turn_trigger_json;
    if (!json || parsed.has(json)) continue;
    // Historical wake triggers have event cursors but not item IDs. Resolve
    // them from the same durable events so each reason can name its item.
    let triggers: unknown;
    try {
      triggers = JSON.parse(json);
    } catch {
      parsed.set(json, null);
      continue;
    }
    parsed.set(json, triggers);
    if (!Array.isArray(triggers)) continue;
    for (const trigger of triggers) {
      if (
        !trigger ||
        typeof trigger !== 'object' ||
        !('events' in trigger) ||
        !Array.isArray(trigger.events)
      )
        continue;
      for (const event of trigger.events) {
        if (
          event &&
          typeof event === 'object' &&
          'event_cursor' in event &&
          Number.isSafeInteger(event.event_cursor) &&
          !('item_id' in event)
        )
          cursors.add(event.event_cursor as number);
      }
    }
  }
  const eventItems = new Map<number, string>();
  if (cursors.size) {
    const ids = [...cursors];
    const events = r.db.sqlite
      .prepare(`SELECT seq,item_id FROM events WHERE seq IN (${ids.map(() => '?').join(',')})`)
      .all(...ids) as { seq: number; item_id: string | null }[];
    for (const event of events) if (event.item_id) eventItems.set(event.seq, event.item_id);
  }
  const messages = pageRows.map((message) => {
    const triggers = message.turn_trigger_json ? parsed.get(message.turn_trigger_json) : null;
    const role =
      Array.isArray(triggers) &&
      triggers[0] &&
      typeof triggers[0] === 'object' &&
      'chat_role' in triggers[0] &&
      typeof triggers[0].chat_role === 'string'
        ? triggers[0].chat_role
        : null;
    if (!Array.isArray(triggers))
      return {
        ...message,
        turn_role: role,
        turn_first_agent_message_id: message.turn_id
          ? (firstAgent.get(message.turn_id) ?? null)
          : null,
      };
    const enriched = triggers.map((trigger: unknown) => {
      if (!trigger || typeof trigger !== 'object' || !('events' in trigger)) return trigger;
      const wake = trigger as { events?: unknown };
      if (!Array.isArray(wake.events)) return trigger;
      return {
        ...trigger,
        events: wake.events.map((event: unknown) => {
          if (!event || typeof event !== 'object' || !('event_cursor' in event)) return event;
          const source = event as { event_cursor?: unknown; item_id?: unknown };
          if (typeof source.item_id === 'string' || !Number.isSafeInteger(source.event_cursor))
            return event;
          const itemId = eventItems.get(source.event_cursor as number);
          return itemId ? { ...event, item_id: itemId } : event;
        }),
      };
    });
    return {
      ...message,
      turn_role: role,
      turn_first_agent_message_id: message.turn_id
        ? (firstAgent.get(message.turn_id) ?? null)
        : null,
      turn_trigger_json: JSON.stringify(enriched),
    };
  });
  return {
    messages,
    ...cardsForChat(r, id, cardsAfter),
    next_before: rows.length > PAGE ? rows[PAGE - 1]!.id : null,
  };
}

type AuditValue = {
  id: string;
  agent?: string | null;
  last_read_message_id?: string | null;
  status?: string;
  state?: string;
  version?: number;
  turn_id?: string | null;
};
function snapshotChat(row: ChatRow): AuditValue {
  return {
    id: row.id,
    agent: row.agent,
    last_read_message_id: row.last_read_message_id,
    status: row.status,
    version: row.version,
  };
}
function snapshotTurn(row: ChatTurn): AuditValue {
  return { id: row.id, agent: row.agent, state: row.state, version: row.version };
}
function changed(
  w: WriteContext,
  row: ChatRow,
  summary: string,
  message: { old: AuditValue | null; new: AuditValue | null },
  turn: { old: AuditValue | null; new: AuditValue | null },
): void {
  const after = w.require('chats', row.id) as unknown as ChatRow;
  w.event({
    type: 'chat.updated',
    summary,
    project_key: row.project_key,
    objects: [{ kind: 'chat', id: row.id }],
    data: { chat: { old: snapshotChat(row), new: snapshotChat(after) }, message, turn },
  });
}

function checkChatVersion(w: WriteContext, row: ChatRow, expected: number): void {
  if (row.version !== expected)
    throw new ToolError('conflict', 'This chat changed since you read it. Reload and retry.', {
      current: row,
    });
  if (row.status !== 'empty') w.checkVersion('chats', row.id, expected);
}

function requireOwner(w: WriteContext): void {
  if (w.actor.kind !== 'owner')
    throw new ToolError('forbidden', 'Only the owner can change a chat.');
}

export const chatsService = {
  mentions(r: ReadContext, id: string, query?: string) {
    return mentionSuggestions(r, id, query);
  },
  status(r: ReadContext, id: string) {
    const current = readableChat(r, id);
    const agentState = workingChatAgents(r, current.project_key);
    const defaultRow = r.db.sqlite
      .prepare('SELECT agent FROM chat_settings WHERE project_key = ?')
      .get(current.project_key) as { agent: string | null } | undefined;
    return {
      chat: current,
      ...unread(r, current),
      runner: agentState.live ? agentState.runner : null,
      default_agent: defaultRow?.agent ?? null,
    };
  },
  selectAgent(w: WriteContext, id: string, agent: string, expectedVersion: number) {
    requireOwner(w);
    const r: ReadContext = { db: w.db, actor: w.actor, now: w.now };
    const current = chat(r, id);
    checkChatVersion(w, current, expectedVersion);
    if (current.status === 'empty')
      throw new ToolError(
        'conflict',
        'Send the first message to start this chat, then change its agent.',
      );
    if (!workingChatAgents(r, current.project_key).working.has(agent))
      throw new ToolError('validation', 'Choose a working agent reported by the host runner.');
    if (current.agent !== agent) {
      const queued = w.db.sqlite
        .prepare("SELECT * FROM chat_turns WHERE chat_id = ? AND state = 'queued'")
        .get(id) as ChatTurn | undefined;
      w.update('chats', id, { agent, model: null });
      if (queued) w.update('chat_turns', queued.id, { agent, model: null });
      changed(
        w,
        current,
        'Owner changed chat agent',
        { old: null, new: null },
        {
          old: queued ? snapshotTurn(queued) : null,
          new: queued
            ? snapshotTurn(w.require('chat_turns', queued.id) as unknown as ChatTurn)
            : null,
        },
      );
    }
    return { chat: readableChat(r, id) };
  },
  markRead(w: WriteContext, id: string, messageId: string, expectedVersion: number) {
    requireOwner(w);
    const r: ReadContext = { db: w.db, actor: w.actor, now: w.now };
    const current = chat(r, id);
    checkChatVersion(w, current, expectedVersion);
    const target = agentMessage(r, id, messageId);
    if (!target)
      throw new ToolError('validation', 'Choose an agent reply in this chat to mark read.');
    const prior = current.last_read_message_id
      ? agentMessage(r, id, current.last_read_message_id)
      : undefined;
    if (
      !prior ||
      target.created_at > prior.created_at ||
      (target.created_at === prior.created_at && target.id > prior.id)
    ) {
      w.update('chats', id, { last_read_message_id: messageId });
      changed(
        w,
        current,
        'Owner read chat replies',
        { old: null, new: null },
        { old: null, new: null },
      );
    }
    return { chat: readableChat(r, id) };
  },
  advisor(r: ReadContext, key: string) {
    const current = readableChat(r, `ch_a_${key}`);
    return { chat: current, ...page(r, current.id) };
  },
  epic(r: ReadContext, itemId: string) {
    const current = readableChat(r, `ch_e_${itemId}`);
    return { chat: current, ...page(r, current.id) };
  },
  messages: page,
  send(
    w: WriteContext,
    id: string,
    body: string,
    expectedVersion: number,
    selected?: { agent?: string; model?: string; mentions?: ChatMention[] },
    attachmentIds: string[] = [],
    attachments?: ReturnType<typeof createChatAttachmentsService>,
  ) {
    requireOwner(w);
    const r: ReadContext = { db: w.db, actor: w.actor, now: w.now };
    let current = chat(r, id);
    checkChatVersion(w, current, expectedVersion);
    if (current.item_id) {
      const phase = epicChatPhase(w.db, current.item_id);
      if (phase.readOnly) throw new ToolError('conflict', phase.reason!);
      if (current.status !== 'empty') current = syncEpicChatRole(w, current);
    }
    if (!body.trim() && !attachmentIds.length)
      throw new ToolError('validation', 'Write a message or attach a file before sending.');
    if (attachmentIds.length && !attachments)
      throw new ToolError('validation', 'File attachments are unavailable.');
    if (Buffer.byteLength(body, 'utf8') > MAX_BYTES)
      throw new ToolError('validation', 'The message is over 32 KB; shorten it.');
    const mentions = selected?.mentions ?? [];
    validateChatMentions(w, id, mentions);
    const defaultAgent = w.db.sqlite
      .prepare('SELECT agent, model FROM chat_settings WHERE project_key = ?')
      .get(current.project_key) as { agent: string | null; model: string | null } | undefined;
    if (selected?.agent) {
      if (!workingChatAgents(r, current.project_key).working.has(selected.agent))
        throw new ToolError(
          'validation',
          'Choose an agent reported as working by the host runner.',
        );
    }
    const agent = selected?.agent ?? current.agent ?? defaultAgent?.agent ?? null;
    const model = selected?.model ?? current.model ?? defaultAgent?.model ?? null;
    if (current.status === 'empty') {
      w.insert('chats', {
        ...current,
        status: 'queued',
        version: 1,
        agent,
        model,
      });
    }
    const queued = w.db.sqlite
      .prepare("SELECT * FROM chat_turns WHERE chat_id = ? AND state = 'queued'")
      .get(id) as ChatTurn | undefined;
    const messageId = newId('cm');
    let turn: ChatTurn;
    if (queued) {
      const triggers = JSON.parse(queued.trigger_json) as unknown[];
      const first = triggers[0];
      const turnRole =
        first &&
        typeof first === 'object' &&
        'chat_role' in first &&
        typeof first.chat_role === 'string'
          ? first.chat_role
          : current.role;
      triggers.push({ type: 'owner_message', message_id: messageId, chat_role: turnRole });
      w.update('chat_turns', queued.id, { trigger_json: JSON.stringify(triggers) });
      turn = { ...queued, trigger_json: JSON.stringify(triggers), version: queued.version + 1 };
    } else {
      turn = {
        id: newId('ct'),
        chat_id: id,
        trigger_json: JSON.stringify([
          { type: 'owner_message', message_id: messageId, chat_role: current.role },
        ]),
        agent,
        model,
        state: 'queued',
        wait_reason: null,
        lease_until: null,
        mcp_session_id: null,
        agent_session_id: null,
        usage_json: null,
        cost_usd: null,
        started_at: null,
        ended_at: null,
        version: 1,
      };
      w.insert('chat_turns', { ...turn });
    }
    w.insert('chat_messages', {
      id: messageId,
      chat_id: id,
      author: 'owner',
      turn_id: turn.id,
      kind: 'text',
      body,
      ref_json: mentions.length ? JSON.stringify(mentions) : null,
    });
    const attached = attachments?.attach(w, id, messageId, attachmentIds, agent, turn.id) ?? [];
    if (current.status !== 'empty') w.update('chats', id, { status: 'queued', role: current.role });
    changed(
      w,
      current,
      'Owner sent a chat message',
      { old: null, new: { id: messageId, turn_id: turn.id } },
      { old: queued ? snapshotTurn(queued) : null, new: snapshotTurn(turn) },
    );
    return {
      chat: readableChat(r, id),
      message: {
        ...(w.require('chat_messages', messageId) as unknown as ChatMessage),
        attachments: attached,
      },
      turn,
    };
  },
  deleteQueued(
    w: WriteContext,
    id: string,
    messageId: string,
    expectedVersion: number,
    attachments?: ReturnType<typeof createChatAttachmentsService>,
  ) {
    requireOwner(w);
    const r: ReadContext = { db: w.db, actor: w.actor, now: w.now };
    const current = chat(r, id);
    checkChatVersion(w, current, expectedVersion);
    const message = w.db.sqlite
      .prepare('SELECT * FROM chat_messages WHERE id = ? AND chat_id = ?')
      .get(messageId, id) as ChatMessage | undefined;
    if (!message) throw new ToolError('not_found', 'No message with that ID in this chat.');
    const turn = message.turn_id
      ? (w.db.sqlite.prepare('SELECT * FROM chat_turns WHERE id = ?').get(message.turn_id) as
          ChatTurn | undefined)
      : undefined;
    if (message.author !== 'owner' || !turn || turn.state !== 'queued')
      throw new ToolError('conflict', 'This message has already been sent to the runner.');
    const released = attachments?.release(w, messageId) ?? [];
    w.remove('chat_messages', messageId);
    const triggers = (
      JSON.parse(turn.trigger_json) as { type: string; message_id?: string }[]
    ).filter((t) => t.message_id !== messageId);
    if (triggers.length === 0) {
      w.remove('chat_turns', turn.id);
    } else w.update('chat_turns', turn.id, { trigger_json: JSON.stringify(triggers) });
    const remaining = w.db.sqlite
      .prepare(
        "SELECT state FROM chat_turns WHERE chat_id = ? AND state IN ('queued','running','waiting') ORDER BY CASE state WHEN 'queued' THEN 0 WHEN 'running' THEN 1 ELSE 2 END LIMIT 1",
      )
      .get(id) as { state: string } | undefined;
    const settled = remaining
      ? null
      : (w.db.sqlite
          .prepare(
            "SELECT state FROM chat_turns WHERE chat_id = ? AND state IN ('done','failed','interrupted') ORDER BY rowid DESC LIMIT 1",
          )
          .get(id) as { state: string } | undefined);
    w.update('chats', id, { status: remaining?.state ?? settled?.state ?? 'idle' });
    const afterTurn =
      triggers.length === 0 ? null : (w.require('chat_turns', turn.id) as unknown as ChatTurn);
    changed(
      w,
      current,
      'Owner removed a queued chat message',
      { old: { id: messageId, turn_id: turn.id }, new: null },
      { old: snapshotTurn(turn), new: afterTurn ? snapshotTurn(afterTurn) : null },
    );
    return { deleted: true as const, message_id: messageId, attachments: released };
  },
  stop(w: WriteContext, id: string, expectedVersion: number) {
    requireOwner(w);
    const r: ReadContext = { db: w.db, actor: w.actor, now: w.now };
    const current = chat(r, id);
    checkChatVersion(w, current, expectedVersion);
    const turn = w.db.sqlite
      .prepare(
        "SELECT * FROM chat_turns WHERE chat_id = ? AND state IN ('running', 'queued') ORDER BY CASE state WHEN 'running' THEN 0 ELSE 1 END LIMIT 1",
      )
      .get(id) as ChatTurn | undefined;
    if (!turn) throw new ToolError('conflict', 'No turn is running or queued in this chat.');
    w.update('chat_turns', turn.id, { state: 'interrupted', ended_at: w.now, lease_until: null });
    unregisterChatSession(w.db, turn.mcp_session_id, w.now);
    const nextQueued = w.db.sqlite
      .prepare("SELECT 1 FROM chat_turns WHERE chat_id = ? AND state = 'queued'")
      .get(id);
    w.update('chats', id, { status: nextQueued ? 'queued' : 'interrupted' });
    const afterTurn = w.require('chat_turns', turn.id) as unknown as ChatTurn;
    changed(
      w,
      current,
      'Owner stopped a chat turn',
      { old: null, new: null },
      { old: snapshotTurn(turn), new: snapshotTurn(afterTurn) },
    );
    return { turn: afterTurn };
  },
  /** Called by the host output adapter after sanitizing its write-path arguments. */
  appendAgentText(w: WriteContext, id: string, turnId: string, text: string) {
    const r: ReadContext = { db: w.db, actor: w.actor, now: w.now };
    const current = chat(r, id);
    const turn = w.db.sqlite
      .prepare('SELECT state FROM chat_turns WHERE id = ? AND chat_id = ?')
      .get(turnId, id) as { state: string } | undefined;
    if (!turn) throw new ToolError('not_found', 'No turn with that ID in this chat.');
    if (turn.state !== 'running') throw new ToolError('conflict', 'This turn is not running.');
    const messageId = newId('cm');
    w.insert('chat_messages', {
      id: messageId,
      chat_id: id,
      author: 'agent',
      turn_id: turnId,
      kind: 'text',
      body: sanitizeAgentText(text, (value) => w.maskAgentText(value)),
      ref_json: null,
    });
    w.update('chats', id, { status: current.status });
    changed(
      w,
      current,
      'Agent replied in chat',
      { old: null, new: { id: messageId, turn_id: turnId } },
      {
        old: snapshotTurn(w.require('chat_turns', turnId) as unknown as ChatTurn),
        new: snapshotTurn(w.require('chat_turns', turnId) as unknown as ChatTurn),
      },
    );
    return w.require('chat_messages', messageId) as unknown as ChatMessage;
  },
};
