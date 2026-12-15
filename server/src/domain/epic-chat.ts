/**
 * Whether an epic's lead works in the epic's Docket chat (DKT-430, DKT-436): a
 * chat of the epic whose turns ran in the MCP session of the epic's open lead
 * run. An Orca lead on an epic chat does not satisfy it. Chat wakes go only to
 * such a chat, and *Let's discuss* says the talk is there only then (DKT-608).
 */
import type { Db } from '../db/client.js';

export function epicChatHosted(db: Db, epicId: string): boolean {
  return !!db.sqlite
    .prepare(
      `SELECT 1 FROM chats c
       JOIN items e ON e.id = c.item_id AND e.status NOT IN ('done','canceled')
       JOIN runs r ON r.item_id = e.id AND r.is_lead = 1
         AND r.state IN ('open','needs_input','parked') AND r.session_id IS NOT NULL
       JOIN chat_turns t ON t.chat_id = c.id AND t.mcp_session_id = r.session_id
       WHERE c.item_id = ? AND c.scope = 'epic' LIMIT 1`,
    )
    .get(epicId);
}
