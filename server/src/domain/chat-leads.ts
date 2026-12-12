/** Epic chat role is derived from the epic, not from a status-change hook. */
import { ToolError } from '@docket/shared';
import type { Db } from '../db/client.js';
import { newId } from './ids.js';
import type { ChatRow } from './chats.js';
import type { WriteContext } from './write.js';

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
