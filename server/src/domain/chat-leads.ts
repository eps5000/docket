/** Epic chat role is derived from the epic, not from a status-change hook. */
import { ToolError } from '@docket/shared';
import type { Db } from '../db/client.js';
import { newId } from './ids.js';
import type { ChatRow } from './chats.js';
import type { InverseOp, WriteContext } from './write.js';

export type EpicChatRole = 'planner' | 'producer';

export function epicChatPhase(
  db: Db,
  itemId: string,
): {
  role: EpicChatRole;
  readOnly: boolean;
  reason: string | null;
} {
  const item = db.sqlite
    .prepare("SELECT status FROM items WHERE id = ? AND type = 'Epic'")
    .get(itemId) as { status: string } | undefined;
  if (!item) throw new ToolError('not_found', 'No epic has that chat.');
  const role = item.status === 'inbox' || item.status === 'planning' ? 'planner' : 'producer';
  const readOnly = item.status === 'done' || item.status === 'canceled';
  return {
    role,
    readOnly,
    reason: readOnly
      ? `This epic is ${item.status}; its chat is read-only. Reopen it to send a message.`
      : null,
  };
}

/**
 * The stored role remembers the last turn's role. On its next queue or claim,
 * a phase change gets one durable Docket line and updates that marker.
 */
export function syncEpicChatRole(w: WriteContext, chat: ChatRow): ChatRow {
  if (!chat.item_id) return chat;
  const phase = epicChatPhase(w.db, chat.item_id);
  if (chat.role === phase.role) return chat;
  const messageId = newId('cm');
  w.update('chats', chat.id, { role: phase.role });
  w.insert('chat_messages', {
    id: messageId,
    chat_id: chat.id,
    author: 'docket',
    turn_id: null,
    kind: 'line',
    body: `The ${phase.role} is now leading this chat.`,
    ref_json: null,
  });
  const after = w.require('chats', chat.id) as unknown as ChatRow;
  w.event({
    type: 'chat.updated',
    summary: `Epic chat lead changed to ${phase.role}`,
    project_key: chat.project_key,
    objects: [{ kind: 'chat', id: chat.id }],
    data: {
      chat: {
        old: { id: chat.id, role: chat.role, version: chat.version },
        new: { id: chat.id, role: phase.role, version: after.version },
      },
      message: { old: null, new: { id: messageId } },
      turn: { old: null, new: null },
    },
  });
  return after;
}

/** Withdraw only the unsent planning trigger; preserve owner messages sharing its turn. */
export function cancelQueuedPlanningTurn(w: WriteContext, epicId: string): void {
  const chatId = `ch_e_${epicId}`;
  const queued = w.db.sqlite
    .prepare("SELECT id, trigger_json FROM chat_turns WHERE chat_id = ? AND state = 'queued'")
    .get(chatId) as { id: string; trigger_json: string } | undefined;
  if (!queued) return;
  const triggers = JSON.parse(queued.trigger_json) as { type?: string }[];
  const remaining = triggers.filter((trigger) => trigger.type !== 'planning_request');
  if (remaining.length === triggers.length) return;
  const chat = w.require('chats', chatId) as unknown as ChatRow;
  const inverse: InverseOp[] = [];
  if (remaining.length) {
    inverse.push(w.update('chat_turns', queued.id, { trigger_json: JSON.stringify(remaining) }));
  } else {
    inverse.push(w.remove('chat_turns', queued.id));
    const active = w.db.sqlite
      .prepare(
        "SELECT state FROM chat_turns WHERE chat_id = ? AND state IN ('running','waiting') ORDER BY CASE state WHEN 'running' THEN 0 ELSE 1 END LIMIT 1",
      )
      .get(chatId) as { state: string } | undefined;
    inverse.push(w.update('chats', chatId, { status: active?.state ?? 'idle' }));
  }
  w.event({
    type: 'chat.updated',
    summary: 'Withdrawn planning turn canceled',
    project_key: chat.project_key,
    objects: [{ kind: 'chat', id: chatId }],
    data: {
      chat: { old: { id: chatId, version: chat.version }, new: { id: chatId } },
      turn: {
        old: { id: queued.id, state: 'queued' },
        new: remaining.length ? { id: queued.id, state: 'queued' } : null,
      },
      message: { old: null, new: null },
    },
    inverse,
  });
}
