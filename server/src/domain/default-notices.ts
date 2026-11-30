/**
 * DKT-60 FR-202, FR-209 (DKT-75): what a project's Workflow notes and
 * constitution say about Docket's default, for the digest and Agent files.
 *
 * - **No notes:** agents get Docket's default notes (agent-files.ts
 *   `effectiveNotes`), with owner-only switches until the owner approves the
 *   kit (workflow-switches.ts).
 * - **Not based on a default:** notes whose versions record no
 *   `default_version` (projects onboarded before the kit, such as GF). An
 *   info line naming the reconciliation ticket, never a Problem.
 * - **The default changed:** Docket's default notes (`template:workflow`) or
 *   starter constitution (`template:constitution`) are newer than the ones the
 *   project's copy was based on. The producer takes the change in by a notes
 *   proposal or a constitution amendment PR; Docket never writes either.
 *
 * The constitution's "based on Docket starter X" line comes from the host
 * helper's read-only git pass (install-main.ts `readMainConstitution`); with
 * no fresh read it says nothing.
 */
import type { Db } from '../db/client.js';
import { defaultIsNewer, effectiveNotes, templateDefault, versionNewer } from './agent-files.js';
import { readMainConstitution } from './install-main.js';

/** The reconciliation ticket's title, from `template:reconciliation` (DKT-56 §3.3). */
const RECONCILIATION_TITLE = /^Reconcile .+'s existing workflow with Docket's default$/;

/**
 * The project's reconciliation ticket, newest first and not canceled: the
 * Design ticket Docket creates in existing mode (DKT-77), marked
 * `type_info.kind: 'reconciliation'`, else named by its fixed title.
 */
export function reconciliationTicket(db: Db, project: string): string | null {
  const rows = db.sqlite
    .prepare(
      `SELECT id, title, type_info FROM items
       WHERE project_key = ? AND status <> 'canceled' AND archived_at IS NULL AND type = 'Design'
       ORDER BY created_at DESC, id DESC`,
    )
    .all(project) as { id: string; title: string; type_info: string | null }[];
  const kindOf = (raw: string | null): unknown => {
    if (!raw) return null;
    try {
      return (JSON.parse(raw) as { kind?: unknown } | null)?.kind ?? null;
    } catch {
      return null;
    }
  };
  const marked = rows.find((r) => kindOf(r.type_info) === 'reconciliation');
  return (marked ?? rows.find((r) => RECONCILIATION_TITLE.test(r.title)))?.id ?? null;
}

/** "Docket default 1.0" → "1.0"; "starter 1.0.0" → "1.0.0". */
const bare = (label: string) => label.replace(/^(Docket default|starter) /, '');

export interface NotesNotice {
  /** `default`: no notes of its own; `project`: its own notes; `none`: neither (no default loaded). */
  source: 'default' | 'project' | 'none';
  /** The current default's label, "Docket default 1.1"; null when none is loaded. */
  current: string | null;
  /** The default the project's notes were based on; null when none (or no notes). */
  based_on: string | null;
  /** The current default is newer than `based_on`. */
  changed: boolean;
  /** Own notes that aren't based on Docket's default. */
  not_based: boolean;
  /** For `not_based`: the reconciliation ticket, when there is one. */
  reconciliation: string | null;
}

export function notesNotice(db: Db, project: string): NotesNotice {
  const current = templateDefault(db, 'template:workflow')?.label ?? null;
  const eff = effectiveNotes(db, project);
  if (!eff) {
    return {
      source: 'none',
      current,
      based_on: null,
      changed: false,
      not_based: false,
      reconciliation: null,
    };
  }
  if (eff.source === 'default') {
    return {
      source: 'default',
      current,
      based_on: null,
      changed: false,
      not_based: false,
      reconciliation: null,
    };
  }
  const not_based = eff.default_version === null;
  return {
    source: 'project',
    current,
    based_on: eff.default_version,
    changed: defaultIsNewer(current, eff.default_version),
    not_based,
    reconciliation: not_based ? reconciliationTicket(db, project) : null,
  };
}

export interface ConstitutionNotice {
  /** The path on main that holds it. */
  path: string;
  /** The starter it says it's based on, "1.0.0"; null when it names none. */
  based_on: string | null;
  /** The current starter, "1.1.0", from `template:constitution`; null when none is loaded. */
  current: string | null;
  changed: boolean;
}

/** The constitution on main and its starter; null when Docket hasn't read it (or there is none). */
export function constitutionNotice(
  db: Db,
  project: string,
  now: string,
): ConstitutionNotice | null {
  const row = db.sqlite
    .prepare('SELECT key, repo_path, main_branch FROM projects WHERE key = ?')
    .get(project) as { key: string; repo_path: string | null; main_branch: string } | undefined;
  if (!row) return null;
  const main = readMainConstitution(db, row, now);
  if (main.state !== 'present') return null;
  const label = templateDefault(db, 'template:constitution')?.label ?? null;
  const current = label ? bare(label) : null;
  return {
    path: main.path,
    based_on: main.starter,
    current,
    changed: !!current && !!main.starter && versionNewer(current, main.starter),
  };
}

/**
 * The digest's `workflow` and `workflow_default_update` lines (MCP_SPEC
 * §5.18), for coordinators and producers: no notes, notes not based on the
 * default, and a newer default notes or starter to take in.
 */
export function digestWorkflowLines(
  db: Db,
  project: string,
  now: string,
): { workflow?: string; workflow_default_update?: string } {
  const notes = notesNotice(db, project);
  const out: { workflow?: string; workflow_default_update?: string } = {};
  if (notes.source === 'default') {
    out.workflow = `${project} has no Workflow notes; agents use Docket's default${notes.current ? ` ${bare(notes.current)}` : ''}, with owner-only switches until the owner approves the kit (Problems)`;
  } else if (notes.source === 'none') {
    out.workflow = `${project} has no Workflow notes; owner-only defaults apply (Problems)`;
  } else if (notes.not_based) {
    out.workflow = `${project}'s notes aren't based on Docket's default; ${notes.reconciliation ? `reconciliation ${notes.reconciliation}` : 'no reconciliation ticket yet'}`;
  }
  const updates: string[] = [];
  if (notes.changed && notes.current && notes.based_on) {
    updates.push(
      `${notes.current} is out; ${project}'s notes are based on ${bare(notes.based_on)}: propose only its change (propose_agent_file_change file workflow)`,
    );
  }
  const constitution = constitutionNotice(db, project, now);
  if (constitution?.changed) {
    updates.push(
      `starter ${constitution.current} is out; ${project}'s constitution (${constitution.path}) is based on ${constitution.based_on}: take it in by an amendment PR`,
    );
  }
  if (updates.length > 0) out.workflow_default_update = updates.join(' · ');
  return out;
}
