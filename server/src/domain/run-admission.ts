/** DKT-60 FR-407/408: one source of truth for claim admission and digest limits. */
import type { Db } from '../db/client.js';
import type { Config } from '../config.js';
import { resolveSwitches } from './workflow-switches.js';

export interface RunAdmission {
  global: number;
  per_epic: number;
  active_global: number;
  active_epic: number;
  source: 'workflow_notes' | 'config';
  global_source: 'settings' | 'config';
}

export function runAdmission(
  db: Db,
  config: Config,
  project: string,
  epic: string | null,
): RunAdmission {
  const reading = resolveSwitches(db, project, { epicRunCap: config.epicRunCap }).epic_run_cap;
  // An unreadable switch takes the parser's strict default, not the host override.
  const source =
    reading.source === 'notes' || reading.source === 'unreadable' ? 'workflow_notes' : 'config';
  const per_epic = source === 'workflow_notes' ? reading.value : config.epicRunCap;
  const sql = db.sqlite;
  const saved = sql
    .prepare('SELECT total_workers FROM worker_settings WHERE project_key = ?')
    .get(project) as { total_workers: number | null } | undefined;
  const global = saved?.total_workers ?? config.runAdmission;
  const global_source = saved?.total_workers == null ? 'config' : 'settings';
  // DKT-783: a lead run on a Done or Canceled ticket never counts, whatever it stored.
  const active_global = (
    sql
      .prepare(
        `SELECT count(*) AS n FROM runs r JOIN items i ON i.id = r.item_id
         WHERE r.is_lead = 1 AND r.state IN ('open', 'needs_input') AND i.type != 'Epic'
           AND i.status NOT IN ('done', 'canceled')
           AND json_extract(r.orchestrator, '$.dispatch_id') IS NOT NULL
           AND (? = 'config' OR i.project_key = ?)`,
      )
      .get(global_source, project) as { n: number }
  ).n;
  const active_epic = epic
    ? (
        sql
          .prepare(
            `SELECT count(*) AS n FROM runs r JOIN items i ON i.id = r.item_id
             WHERE r.is_lead = 1 AND r.state IN ('open', 'needs_input')
               AND i.type != 'Epic' AND i.status NOT IN ('done', 'canceled') AND i.epic_id = ?`,
          )
          .get(epic) as { n: number }
      ).n
    : 0;
  return { global, per_epic, active_global, active_epic, source, global_source };
}
