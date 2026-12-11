/** DKT-402: read-only production waits, never a status or release-gate writer. */
import { createHash } from 'node:crypto';
import type { Db } from '../db/client.js';
import { APP_VERSION } from '../version.js';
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

const DOCKET_REPO = 'eps5000/docket';
const DEFER_TITLE = 'Production update deferred: ';
export const productionDeferTitle = (revision: string) => `${DEFER_TITLE}${revision}`;

/** The +g short SHA must identify exactly one merged default-branch PR in Docket's repo. */
export function runningDocketRevision(db: Db, version = APP_VERSION) {
  const short = /\+g([0-9a-f]{7,40})$/i.exec(version)?.[1]?.toLowerCase();
  if (!short)
    return {
      revision: null,
      merged_at: null,
      reason: 'Unknown running revision: no +g SHA in APP_VERSION.',
    };
  const rows = db.sqlite
    .prepare(
      `SELECT merged_sha, merged_at FROM github_prs
    WHERE lower(repo) = ? AND state = 'merged' AND merged_at IS NOT NULL
      AND base_branch = default_branch AND lower(merged_sha) LIKE ?`,
    )
    .all(DOCKET_REPO, `${short}%`) as { merged_sha: string; merged_at: string }[];
  if (rows.length !== 1)
    return {
      revision: null,
      merged_at: null,
      reason: 'Unknown running revision: SHA does not uniquely match a merged Docket PR.',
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
  const docket = docketOwners.length === 1 ? runningDocketRevision(db, version) : null;
  const groups: ProductionProject[] = [];
  for (const project of ownerProjects) {
    if (project.repo === DOCKET_REPO && (docketOwners.length !== 1 || !docket?.revision)) continue;
    const waiting: ProductionWaiting[] = [];
    const epicRows = db.sqlite
      .prepare(
        `SELECT e.id, e.title, e.type, e.status FROM items e
      WHERE e.project_key = ? AND e.type = 'Epic' AND e.status IN ('progress', 'review') AND e.archived_at IS NULL
        AND EXISTS (SELECT 1 FROM items child WHERE child.epic_id = e.id AND child.type NOT IN ('Epic', 'Release'))
        AND NOT EXISTS (SELECT 1 FROM items child WHERE child.epic_id = e.id AND child.type NOT IN ('Epic', 'Release') AND child.status <> 'done' AND child.archived_at IS NULL)`,
      )
      .all(project.key) as {
      id: string;
      title: string;
      type: string;
      status: 'progress' | 'review';
    }[];
    for (const epic of epicRows) {
      const state = evaluateFacts(epic.id, epic.type, epic.status, computeFacts(db, epic.id, now), {
        definition: definitionFor(db, project.key),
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
      const rows = db.sqlite
        .prepare(
          `SELECT i.id, i.title, i.type, pr.merged_sha, pr.merged_at
        FROM items i JOIN github_pr_links l ON l.item_id = i.id AND l.kind = 'primary'
        JOIN github_prs pr ON pr.id = l.pr_id
        WHERE i.project_key = ? AND i.status = 'done' AND i.archived_at IS NULL
          AND lower(pr.repo) = ? AND pr.state = 'merged' AND pr.merged_at IS NOT NULL
          AND pr.base_branch = pr.default_branch AND pr.merged_sha IS NOT NULL`,
        )
        .all(project.key, DOCKET_REPO) as (Omit<ProductionWaiting, 'project' | 'source'> & {
        merged_at: string;
        merged_sha: string;
      })[];
      for (const row of rows) {
        const itemTime = Date.parse(row.merged_at);
        const runningTime = Date.parse(docket.merged_at);
        if (!Number.isFinite(itemTime) || !Number.isFinite(runningTime) || itemTime <= runningTime)
          continue;
        if (!waiting.some((x) => x.id === row.id))
          waiting.push({
            id: row.id,
            title: row.title,
            type: row.type,
            project: project.key,
            source: 'revision',
            merged_sha: row.merged_sha,
          });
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
