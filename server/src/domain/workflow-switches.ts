/**
 * Workflow switches for one project (DKT-60 FR-101, FR-102, FR-103; BUILD_SPEC
 * §5.48): the shared parser (`@docket/shared` workflow-switches) applied to the
 * project's saved Workflow notes. Only saved notes count: a pending proposal
 * changes nothing until the owner approves it.
 *
 * DKT-75: a project without notes works from Docket's default notes text, but
 * its switches stay owner-only (owner, off, the configured cap) until the
 * owner approves the kit; the rules line says so.
 *
 * DKT-63 (the slice-1 contract) adds the resolver; the guardrails that read
 * it (Ready authority, solo mode, the epic run cap) and the Problems that
 * report it are built by the tickets that own them.
 */
import {
  parseSwitches,
  rulesLine,
  type ParsedSwitches,
  type ProductionUpdates,
} from '@docket/shared';
import type { Db } from '../db/client.js';
import { templateDefault } from './agent-files.js';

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

/** The hot read path needs only this switch, not the default-kit label and rules line. */
export function productionUpdateMode(db: Db, project: string): ProductionUpdates {
  const row = db.sqlite
    .prepare(
      `SELECT content_md FROM project_workflows WHERE project_key = ?
       ORDER BY version_no DESC LIMIT 1`,
    )
    .get(project) as { content_md: string } | undefined;
  return parseSwitches(row?.content_md ?? null).production_updates.value;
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
  // DKT-60 FR-202: with no notes, agents get Docket's default text, but never its switches:
  // they stay owner-only until the owner approves the kit (saved notes are the approval).
  const dflt = content === null ? templateDefault(db, 'template:workflow') : null;
  const rules =
    dflt && dflt.content.trim() !== ''
      ? defaultRulesLine(parsed, dflt.label, kitApproved(db, project))
      : rulesLine(parsed, notes_version);
  return { ...parsed, project, notes_version, rules };
}

function kitApproved(db: Db, project: string): boolean {
  const row = db.sqlite
    .prepare('SELECT kit_approved_at FROM projects WHERE key = ?')
    .get(project) as { kit_approved_at: string | null } | undefined;
  return !!row?.kit_approved_at;
}

/**
 * The `rules:` text while a project works from Docket's default notes: the
 * label, why the switches are owner-only, then the switches as always, e.g.
 * `Docket default 1.0 (no notes of its own) · owner-only until the kit is
 * approved · Ready by owner · solo off · epic run cap 4`.
 */
export function defaultRulesLine(
  p: ParsedSwitches,
  label: string | null,
  approved = false,
): string {
  return [
    `${label ?? "Docket's default"} (no notes of its own)`,
    approved ? 'owner-only until the project has notes' : 'owner-only until the kit is approved',
    `Ready by ${p.ready_authority.value}`,
    `solo ${p.solo_mode.value}`,
    `epic run cap ${p.epic_run_cap.value}`,
    `production updates ${p.production_updates.value}`,
  ].join(' · ');
}
