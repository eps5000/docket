/** Bounded shadow reconciliation outside the MCP/API read path. */
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { evaluate } from '../domain/workflow/engine.js';
import { recordShadowMismatch, shadowCompare } from '../domain/workflow/shadow.js';
import type { Runtime } from '../runtime.js';

export const SHADOW_BATCH_SIZE = 25;
export const SHADOW_INTERVAL_MS = 15_000;

export function reconcileWorkflowShadowBatch(
  db: Db,
  config: Config,
  now: string,
  cursor = '',
  limit = SHADOW_BATCH_SIZE,
): { nextCursor: string; processed: number; failed: number } {
  const select = db.sqlite.prepare(
    'SELECT id, project_key FROM items WHERE id > ? ORDER BY id LIMIT ?',
  );
  let rows = select.all(cursor, limit) as { id: string; project_key: string }[];
  if (rows.length === 0 && cursor !== '') rows = select.all('', limit) as typeof rows;
  let failed = 0;
  db.sqlite
    .transaction(() => {
      for (const row of rows) {
        try {
          const state = evaluate(db, row.id, now, { config });
          const mismatch = shadowCompare(db, row.id, now, state, { config });
          recordShadowMismatch(db, row.id, row.project_key, now, mismatch);
        } catch {
          failed++;
        }
      }
    })
    .immediate();
  return { nextCursor: rows.at(-1)?.id ?? '', processed: rows.length, failed };
}

export function startWorkflowShadow(runtime: Runtime): { stop(): void } {
  let cursor = '';
  const tick = () => {
    try {
      const result = reconcileWorkflowShadowBatch(
        runtime.db,
        runtime.config,
        runtime.clock().toISOString(),
        cursor,
      );
      cursor = result.nextCursor;
      if (result.failed > 0) runtime.log(`Workflow shadow pass skipped ${result.failed} item(s).`);
    } catch {
      runtime.log('Workflow shadow pass failed; retrying on the next tick.');
    }
  };
  const first = setTimeout(tick, 1_000);
  const interval = setInterval(tick, SHADOW_INTERVAL_MS);
  return {
    stop() {
      clearTimeout(first);
      clearInterval(interval);
    },
  };
}
