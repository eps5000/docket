/** DKT-402: read-only production waits, never a status or release-gate writer. */
import { createHash } from 'node:crypto';
import type { Db } from '../db/client.js';
import { APP_COMMIT, APP_VERSION } from '../version.js';
import { productionUpdateMode } from './workflow-switches.js';
import { evaluateFacts } from './workflow/engine.js';
import { computeFacts } from './workflow/facts.js';
import { definitionFor } from './workflow/definition-for.js';

export interface ProductionWaiting {
  id: string;
  project: string;
  title: string;
  type: string;
  source: 'smoke' | 'revision';
  merged_sha?: string;
}
export interface ProductionProject {
  project: string;
  revision: string;
  waiting: ProductionWaiting[];
}

export const DOCKET_REPO = 'eps5000/docket';
const DEFER_TITLE = 'Production update deferred: ';
export const productionDeferTitle = (revision: string) => `${DEFER_TITLE}${revision}`;

/** A +g SHA identifies one PR; a tagged image uses its exact release commit. */
export function runningDocketRevision(db: Db, version = APP_VERSION, releaseCommit = APP_COMMIT) {
  const short = /\+g([0-9a-f]{7,40})$/i.exec(version)?.[1]?.toLowerCase();
  const exact =
    !short && releaseCommit && /^[0-9a-f]{40}$/i.test(releaseCommit)
      ? releaseCommit.toLowerCase()
      : null;
  if (!short && !exact)
    return {
      revision: null,
      merged_at: null,
      reason:
        'Unknown running revision: no +g SHA in APP_VERSION or valid release manifest commit.',
    };
  const rows = db.sqlite
    .prepare(
      `SELECT merged_sha, merged_at FROM github_prs
    WHERE lower(repo) = ? AND state = 'merged' AND merged_at IS NOT NULL
      AND base_branch = default_branch AND lower(merged_sha) ${short ? 'LIKE' : '='} ?
    ORDER BY julianday(merged_at) DESC`,
    )
    .all(DOCKET_REPO, short ? `${short}%` : exact) as { merged_sha: string; merged_at: string }[];
  if (short && rows.length !== 1)
    return {
      revision: null,
      merged_at: null,
      reason: 'Unknown running revision: SHA does not uniquely match a merged Docket PR.',
    };
  if (!short && rows.length === 0)
    return {
      revision: null,
      merged_at: null,
      reason:
        'Unknown running revision: release commit is not a merged Docket PR commit; Docket cannot determine its PR ancestry.',
    };
  if (!Number.isFinite(Date.parse(rows[0]!.merged_at)))
    return {
      revision: null,
      merged_at: null,
      reason: 'Unknown running revision: the matched PR has no usable merge time.',
    };
  return {
    revision: rows[0]!.merged_sha.toLowerCase(),
    merged_at: rows[0]!.merged_at,
    reason: null,
  };
}

/** One grouped action per project. A missing Docket build identity never guesses an ordering. */
export function productionPending(
  db: Db,
  scope: string,
  version = APP_VERSION,
  now = new Date().toISOString(),
  releaseCommit = APP_COMMIT,
) {
  const projects = db.sqlite
    .prepare(
      `SELECT p.key, lower(g.github_repo) AS repo
    FROM projects p LEFT JOIN project_git g ON g.project_key = p.key
    WHERE p.deleted_at IS NULL AND (? = 'all' OR p.key = ?)`,
    )
    .all(scope, scope) as { key: string; repo: string | null }[];
  const ownerProjects = projects.filter((p) => productionUpdateMode(db, p.key) === 'owner');
  const docketOwners = ownerProjects.filter((p) => p.repo === DOCKET_REPO);
  const docket =
    docketOwners.length === 1 ? runningDocketRevision(db, version, releaseCommit) : null;
  const groups: ProductionProject[] = [];
  for (const project of ownerProjects) {
    if (project.repo === DOCKET_REPO && (docketOwners.length !== 1 || !docket?.revision)) continue;
    const waiting: ProductionWaiting[] = [];
    // Production smoke is a Progress release check. Review epics are not a
    // production wait, even if a historical row lacks its review packet.
    // The common no-review path can be decided from one indexed batch. Keep
    // unusual packet, gap, mid-flight and smoke-evidence cases on the exact
    // workflow evaluator, without running it once for every finished epic.
    const epicRows = db.sqlite
      .prepare(
        `SELECT e.id, e.title, e.type, e.status,
          (e.known_gaps IS NOT NULL
           OR EXISTS (SELECT 1 FROM packets p WHERE p.item_id = e.id)
           OR EXISTS (SELECT 1 FROM hr_items h WHERE h.item_id = e.id)
           OR EXISTS (SELECT 1 FROM items rel WHERE rel.epic_id = e.id AND rel.type = 'Release'
             AND rel.archived_at IS NULL AND rel.status != 'canceled')
           OR EXISTS (SELECT 1 FROM work_steps s WHERE s.item_id = e.id AND s.state NOT IN ('done', 'skipped'))
           OR EXISTS (SELECT 1 FROM items child WHERE child.epic_id = e.id AND child.known_gaps IS NOT NULL)
           OR EXISTS (SELECT 1 FROM runs r WHERE r.item_id = e.id AND json_valid(r.exit_report)
             AND json_extract(r.exit_report, '$.outcome') = 'partial')
           OR EXISTS (SELECT 1 FROM items child JOIN runs r ON r.item_id = child.id
             WHERE child.epic_id = e.id AND json_valid(r.exit_report)
               AND json_extract(r.exit_report, '$.outcome') = 'partial')
           OR EXISTS (SELECT 1 FROM items child JOIN workflow_event_summary s ON s.item_id = child.id
             WHERE child.epic_id = e.id AND s.last_join_at IS NOT NULL)
           OR EXISTS (SELECT 1 FROM agent_checks c WHERE c.item_id = e.id
             AND c.state = 'pass' AND lower(c.text) LIKE 'production smoke%')
           OR EXISTS (SELECT 1 FROM agent_checks c WHERE c.item_id = e.id
             AND c.state NOT IN ('pass', 'skipped') AND c.after_review = 0)
          ) AS needs_exact_state
        FROM items e
      WHERE e.project_key = ? AND e.type = 'Epic' AND e.status = 'progress' AND e.archived_at IS NULL
        AND EXISTS (SELECT 1 FROM items child WHERE child.epic_id = e.id AND child.type NOT IN ('Epic', 'Release')
          AND child.status = 'done' AND child.archived_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM items child WHERE child.epic_id = e.id AND child.type NOT IN ('Epic', 'Release') AND child.status <> 'done' AND child.archived_at IS NULL)`,
      )
      .all(project.key) as {
      id: string;
      title: string;
      type: string;
      status: 'progress';
      needs_exact_state: number;
    }[];
    const definition = definitionFor(db, project.key);
    for (const epic of epicRows) {
      if (!epic.needs_exact_state) {
        waiting.push({
          id: epic.id,
          title: epic.title,
          type: epic.type,
          project: project.key,
          source: 'smoke',
        });
        continue;
      }
      const state = evaluateFacts(epic.id, epic.type, epic.status, computeFacts(db, epic.id, now), {
        definition,
      });
      if (
        state.substatus === 'release_checks' &&
        state.pending_steps?.some((s) => s.kind === 'production_smoke')
      )
        waiting.push({
          id: epic.id,
          title: epic.title,
          type: epic.type,
          project: project.key,
          source: 'smoke',
        });
    }
    if (project.repo === DOCKET_REPO && docket?.revision && docket.merged_at) {
      const waitingIds = new Set(waiting.map((row) => row.id));
      const rows = db.sqlite
        .prepare(
          `SELECT i.id, i.title, i.type, pr.merged_sha
        FROM items i JOIN github_pr_links l ON l.item_id = i.id AND l.kind = 'primary'
        JOIN github_prs pr ON pr.id = l.pr_id
        WHERE i.project_key = ? AND i.status = 'done' AND i.archived_at IS NULL
          AND lower(pr.repo) = ? AND pr.state = 'merged' AND pr.merged_at IS NOT NULL
          AND pr.base_branch = pr.default_branch AND pr.merged_sha IS NOT NULL
          AND julianday(pr.merged_at) > julianday(?)`,
        )
        .all(project.key, DOCKET_REPO, docket.merged_at) as (Omit<
        ProductionWaiting,
        'project' | 'source'
      > & { merged_sha: string })[];
      for (const row of rows) {
        if (!waitingIds.has(row.id)) {
          waiting.push({
            id: row.id,
            title: row.title,
            type: row.type,
            project: project.key,
            source: 'revision',
            merged_sha: row.merged_sha,
          });
          waitingIds.add(row.id);
        }
      }
    }
    if (!waiting.length) continue;
    waiting.sort((a, b) => a.id.localeCompare(b.id));
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify({
          running: docket?.revision ?? null,
          waiting: waiting.map((x) => [x.id, x.merged_sha ?? null]),
        }),
      )
      .digest('hex')
      .slice(0, 12);
    const revision = `${project.repo === DOCKET_REPO && docket?.revision ? docket.revision.slice(0, 12) : 'pending'}-${fingerprint}`;
    const deferred = db.sqlite
      .prepare(
        `SELECT 1 FROM decision_records WHERE project_key = ? AND scope_kind = 'project'
      AND authority = 'owner' AND status = 'active' AND title = ? LIMIT 1`,
      )
      .get(project.key, productionDeferTitle(revision));
    if (!deferred) groups.push({ project: project.key, revision, waiting });
  }
  return {
    projects: groups,
    waiting: groups.flatMap((g) => g.waiting),
    unknown_reason:
      docketOwners.length > 1
        ? 'Unknown running revision: more than one project points at the Docket repository.'
        : (docket?.reason ?? null),
  };
}
