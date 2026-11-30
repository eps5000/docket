/**
 * Workflow switches for one project (DKT-60 FR-101, FR-102, FR-103; BUILD_SPEC
 * §5.48): the shared parser (`@docket/shared` workflow-switches) applied to the
 * project's saved Workflow notes. Only saved notes count: a pending proposal
 * changes nothing until the owner approves it.
 *
 * DKT-63 (the slice-1 contract) adds the resolver; the guardrails that read
 * it (Ready authority, solo mode, the epic run cap) and the Problems that
 * report it are built by the tickets that own them.
 */
import { parseSwitches, rulesLine, type ParsedSwitches } from '@docket/shared';
import type { Db } from '../db/client.js';

export interface ResolvedSwitches extends ParsedSwitches {
  project: string;
  /** The saved notes version read; null when the project has no notes. */
  notes_version: number | null;
  /** The text after `rules: ` (get_context, the Workflow notes editor). */
  rules: string;
}

export interface ResolveSwitchesOptions {
  /** The configured epic run cap (`DOCKET_EPIC_RUN_CAP`), used only with no notes. Default 4. */
  epicRunCap?: number;
}

/** The project's switches, each with its source. Empty or whitespace-only notes count as none. */
export function resolveSwitches(
  db: Db,
  project: string,
  opts: ResolveSwitchesOptions = {},
): ResolvedSwitches {
  const row = db.sqlite
    .prepare(
      `SELECT version_no, content_md FROM project_workflows WHERE project_key = ?
       ORDER BY version_no DESC LIMIT 1`,
    )
    .get(project) as { version_no: number; content_md: string } | undefined;
  const content = row && row.content_md.trim() !== '' ? row.content_md : null;
  const parsed = parseSwitches(
    content,
    opts.epicRunCap === undefined ? {} : { epicRunCap: opts.epicRunCap },
  );
  const notes_version = content === null ? null : row!.version_no;
  return { ...parsed, project, notes_version, rules: rulesLine(parsed, notes_version) };
}
