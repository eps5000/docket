import type { Db } from '../../db/client.js';
import type { UsageQuarterHandoff, UsageService } from '../usage.js';
import { rebuildQuarter, slotWriter } from '../usage-slots.js';

function collect(db: Db, now: string, observe?: UsageQuarterHandoff): UsageQuarterHandoff {
  return (touches) => {
    const quarters = new Map<string, Set<string>>();
    for (const { quarter_start, session_id } of touches) {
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
    ingest(r, body, observe) {
      return usage.ingest(r, body, collect(r.db, r.now, observe));
    },
    setSettings(w, input, observe) {
      return usage.setSettings(w, input, collect(w.db, w.now, observe));
    },
  };
}
