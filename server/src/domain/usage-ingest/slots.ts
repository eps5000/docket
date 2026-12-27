import type { Db } from '../../db/client.js';
import type { UsageQuarterHandoff, UsageService } from '../usage.js';
import { rebuildQuarter, slotWriter, rebuildChatSession } from '../usage-slots.js';

function collect(db: Db, now: string, observe?: UsageQuarterHandoff): UsageQuarterHandoff {
  return (touches) => {
    const chat = db.sqlite
      .prepare(
        `SELECT id FROM chat_turns WHERE agent_session_id=? OR mcp_session_id=? ORDER BY ended_at DESC LIMIT 1`,
      )
      .pluck();
    const reconciled = new Set<string>();
    const quarters = new Map<string, Set<string>>();
    for (const { quarter_start, session_id } of touches) {
      if (reconciled.has(session_id)) continue;
      const id = chat.get(session_id, session_id) as string | undefined;
      if (id && rebuildChatSession(db, now, id)) {
        reconciled.add(session_id);
        continue;
      }
      const sessions = quarters.get(quarter_start) ?? new Set<string>();
      sessions.add(session_id);
      quarters.set(quarter_start, sessions);
    }
    const write = slotWriter(db, now);
    for (const [start, sessions] of quarters) rebuildQuarter(db, start, write, sessions);
    observe?.(touches);
  };
}

/** Both callbacks execute inside the existing usage transaction. */
export function withUsageSlots(usage: UsageService): UsageService {
  return {
    ...usage,
    ingest(r, body, observe, onFinished) {
      return usage.ingest(r, body, collect(r.db, r.now, observe), onFinished);
    },
    setSettings(w, input, observe) {
      return usage.setSettings(w, input, collect(w.db, w.now, observe));
    },
  };
}
