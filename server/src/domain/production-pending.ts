/** Identify the running Docket release for passive Update context. */
import type { Db } from '../db/client.js';
import { APP_COMMIT, APP_VERSION } from '../version.js';

export const DOCKET_REPO = 'eps5000/docket';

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
