/** Derived retirement of temporary product decisions (BUILD_SPEC §5.14). */
import type { Db } from '../db/client.js';
import { APP_COMMIT, APP_VERSION } from '../version.js';

export type BuildState =
  'waiting_for_ticket' | 'waiting_for_deploy' | 'waiting_for_approval' | 'retired';
export type BuildKind = 'code' | 'agent_file';

interface MergedPr {
  repo: string;
  merged_at: string | null;
  merged_sha: string | null;
}

/** Only a Done ticket and observed delivery can retire a decision. */
export function decisionBuildState(
  db: Db,
  ticketId: string | null,
  kind: BuildKind | null,
  buildCommit: string | null = APP_COMMIT,
  buildVersion: string = APP_VERSION,
): { state: BuildState | null; retired_by: string | null } {
  if (!ticketId || !kind) return { state: null, retired_by: null };
  const ticket = db.sqlite.prepare('SELECT status FROM items WHERE id = ?').get(ticketId) as
    { status: string } | undefined;
  if (ticket?.status !== 'done') return { state: 'waiting_for_ticket', retired_by: null };

  if (kind === 'agent_file') {
    const approved = db.sqlite
      .prepare(
        `SELECT p.id FROM agent_file_proposals p JOIN runs r ON r.id = p.run_id
         WHERE r.item_id = ? AND p.state = 'approved' ORDER BY p.decided_at DESC, p.id DESC LIMIT 1`,
      )
      .get(ticketId) as { id: string } | undefined;
    return approved
      ? { state: 'retired', retired_by: `agent-file proposal ${approved.id}` }
      : { state: 'waiting_for_approval', retired_by: null };
  }

  // A running image without an exact commit, or a commit absent from synced main
  // merge facts, proves no ancestry. A linked PR alone is never deployment proof.
  if (!buildCommit || !/^[0-9a-f]{40}$/.test(buildCommit)) {
    return { state: 'waiting_for_deploy', retired_by: null };
  }
  const built = db.sqlite
    .prepare(
      `SELECT repo, merged_at, merged_sha FROM github_prs
       WHERE lower(merged_sha) = ? AND state = 'merged' AND merged_at IS NOT NULL`,
    )
    .all(buildCommit) as MergedPr[];
  const linked = db.sqlite
    .prepare(
      `SELECT p.repo, p.merged_at, p.merged_sha FROM github_prs p
       JOIN github_pr_links l ON l.pr_id = p.id
       WHERE l.item_id = ? AND l.kind = 'primary' AND p.state = 'merged'
         AND p.merged_at IS NOT NULL AND p.merged_sha IS NOT NULL`,
    )
    .all(ticketId) as MergedPr[];
  const included = linked.some((pr) =>
    built.some(
      (head) =>
        head.repo.toLowerCase() === pr.repo.toLowerCase() &&
        Date.parse(pr.merged_at!) <= Date.parse(head.merged_at!) &&
        Number.isFinite(Date.parse(pr.merged_at!)) &&
        Number.isFinite(Date.parse(head.merged_at!)),
    ),
  );
  return included
    ? { state: 'retired', retired_by: `running build ${buildVersion} (${buildCommit})` }
    : { state: 'waiting_for_deploy', retired_by: null };
}
