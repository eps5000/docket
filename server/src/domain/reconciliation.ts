/**
 * The reconciliation ticket (DKT-60 FR-204–FR-206, FR-210; DKT-56 onboarding
 * modes §3.2–§3.4 and design note §2; BUILD_SPEC §5.49).
 *
 * - **The ticket.** An existing project gets one Design ticket from Docket,
 *   never from the agent, so its shape is always the same: the text of the
 *   bundled template `template:reconciliation` (the owner's edit, else
 *   Docket's version) with the project filled in. Standalone (no epic),
 *   priority 1, in Planning, with its acceptance, agent checks, the owner's
 *   human review, `shared: none` and the `reconciliation.md` skeleton as its
 *   planning document, and `type_info.kind: 'reconciliation'` (DKT-75 reads it).
 *   It is written as Docket (`docket`), so its creator never readies it: the
 *   owner's kit approval does.
 * - **Where from.** `finish_onboarding` in existing mode (`onboarding`), or the
 *   one-time startup step for a live project whose notes aren't based on a
 *   default (`upgrade`). Its `item.created` event carries `data.reconciliation`,
 *   the marker both read: a project gets at most one from the startup step,
 *   and an onboarding reuses one still open.
 * - **The Transition section.** Existing-mode notes proposed at onboarding get
 *   a short temporary section naming the ticket, filled in here because the
 *   ticket's key exists only now. `workflow_transition_stale` (problems.ts)
 *   reads the key back from the notes.
 */
import { LIMITS, TEXT_LIMITS, type OnboardingKitInput, type TemplateKey } from '@docket/shared';
import type { Db } from '../db/client.js';
import { effectiveNotes, templateDefault } from './agent-files.js';
import type { In, Services } from './contracts.js';
import { DOCKET_ACTOR } from './release-migration.js';
import type { TypeInfo } from './ticket-types.js';
import type { EventInput, WriteContext } from './write.js';

/** Why Docket made the ticket: at onboarding, or on upgrade (the startup step). */
export type ReconciliationSource = 'onboarding' | 'upgrade';

/** One workflow input, as the inventory lists it. */
export type ReconciliationInput = NonNullable<OnboardingKitInput['inputs']>[number];

/** The ticket's fields, read from the template's sections. */
export interface ReconciliationText {
  title: string;
  outcome: string;
  description: string;
  acceptance: string[];
  checks: string[];
  human_review: string[];
  /** The `reconciliation.md` skeleton; null when the template has none. */
  document: string | null;
}

const OPEN = "('done', 'canceled')";

/** The project's reconciliation tickets, newest first, with their status. */
export function reconciliationTickets(
  db: Db,
  project: string,
): { id: string; status: string; source: ReconciliationSource }[] {
  return db.sqlite
    .prepare(
      `SELECT i.id, i.status, json_extract(e.data, '$.reconciliation') AS source
         FROM events e JOIN items i ON i.id = e.item_id
        WHERE e.type = 'item.created' AND e.project_key = ?
          AND json_extract(e.data, '$.reconciliation') IS NOT NULL
        ORDER BY e.seq DESC`,
    )
    .all(project) as { id: string; status: string; source: ReconciliationSource }[];
}

/** The newest reconciliation ticket that isn't Done or canceled, or null. */
export function openReconciliation(db: Db, project: string): string | null {
  const row = db.sqlite
    .prepare(
      `SELECT i.id FROM events e JOIN items i ON i.id = e.item_id
        WHERE e.type = 'item.created' AND e.project_key = ?
          AND json_extract(e.data, '$.reconciliation') IS NOT NULL
          AND i.status NOT IN ${OPEN} AND i.archived_at IS NULL
        ORDER BY e.seq DESC LIMIT 1`,
    )
    .get(project) as { id: string } | undefined;
  return row?.id ?? null;
}

// ---- The template ----

/** The template's text without its leading HTML comment (the owner's notes about it). */
const withoutComment = (text: string): string => text.replace(/^\s*<!--[\s\S]*?-->\s*/, '');

/**
 * The ticket's fields from the template: the title is the first `#` heading,
 * each `##` section one field, and the fenced block under `## reconciliation.md`
 * the document's skeleton. Numbered or bulleted lines make the lists.
 */
export function parseReconciliationTemplate(content: string): ReconciliationText {
  const body = withoutComment(content).replace(/\r\n/g, '\n');
  const lines = body.split('\n');
  const title = (lines.find((l) => /^#\s+\S/.test(l)) ?? '').replace(/^#\s+/, '').trim();
  const sections = new Map<string, string>();
  let name: string | null = null;
  let buf: string[] = [];
  let fence: string | null = null;
  const flush = () => {
    if (name !== null) sections.set(name.toLowerCase(), buf.join('\n').trim());
  };
  for (const line of lines) {
    const f = /^(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (fence === null) fence = f[1]!;
      else if (line.trim() === fence) fence = null;
    }
    if (fence === null && /^##\s+\S/.test(line) && !/^###/.test(line)) {
      flush();
      name = line.replace(/^##\s+/, '').trim();
      buf = [];
      continue;
    }
    if (name !== null) buf.push(line);
  }
  flush();
  const list = (text: string | undefined): string[] =>
    (text ?? '')
      .split('\n')
      .map((l) => /^\s*(?:\d+[.)]|[-*])\s+(.*)$/.exec(l)?.[1]?.trim() ?? '')
      .filter((l) => l.length > 0);
  const doc = sections.get('reconciliation.md');
  const fenced = doc ? /^(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n\1\s*$/m.exec(doc) : null;
  return {
    title,
    outcome: sections.get('outcome') ?? '',
    description: sections.get('description') ?? '',
    acceptance: list(sections.get('acceptance')),
    checks: list(sections.get('agent checks')),
    human_review: list(sections.get('human review')),
    document: fenced ? `${fenced[2]!.trim()}\n` : null,
  };
}

/** What fills the template's `<…>` parts. */
export interface ReconciliationFill {
  project: string;
  inventory: string;
  notes_default: string;
  constitution_default: string;
  /** "onboarding onb_…" or the upgrade's own words. */
  source: string;
}

export function fillReconciliation(text: string, fill: ReconciliationFill): string {
  return text
    .replaceAll('onboarding <session id>', fill.source)
    .replaceAll('<session id>', fill.source)
    .replaceAll('<Project>', fill.project)
    .replaceAll('<inventory>', fill.inventory)
    .replaceAll('<notes default>', fill.notes_default)
    .replaceAll('<constitution default>', fill.constitution_default);
}

/** Inventory lines, `path · kind · version`, cut to fit `max` characters with a count of the rest. */
export function inventoryLines(inputs: readonly ReconciliationInput[], max: number): string {
  if (inputs.length === 0) return '- (none listed; list each input as you find it)';
  const lines = inputs.map(
    (i) => `- \`${i.path}\` · ${i.kind}${i.version ? ` · ${i.version}` : ''}`,
  );
  const out: string[] = [];
  let size = 0;
  for (const [n, line] of lines.entries()) {
    const rest = lines.length - n;
    if (size + line.length + 1 > max - 40) {
      out.push(`- and ${rest} more, listed at onboarding`);
      break;
    }
    out.push(line);
    size += line.length + 1;
  }
  return out.join('\n');
}

const label = (db: Db, key: TemplateKey, fallback: string): string =>
  templateDefault(db, key)?.label ?? fallback;

// ---- Creating it ----

/**
 * The same write, recorded as Docket, with the reconciliation marker on the
 * ticket's `item.created` event.
 */
function asDocket(w: WriteContext, source: ReconciliationSource): WriteContext {
  const docket = Object.create(w, {
    actor: { value: DOCKET_ACTOR },
    event: {
      value: (input: EventInput) =>
        w.event.call(
          docket,
          input.type === 'item.created'
            ? { ...input, data: { ...(input.data ?? {}), reconciliation: source } }
            : input,
        ),
    },
  }) as WriteContext;
  return docket;
}

/**
 * Create the project's reconciliation ticket from the template, in this
 * write, as Docket. Returns its ID, or null when the template isn't loaded
 * (it loads when Docket starts).
 */
export function createReconciliationTicket(
  w: WriteContext,
  services: Services,
  opts: {
    project: string;
    name: string;
    inputs: readonly ReconciliationInput[];
    source: ReconciliationSource;
    /** The words after "Source:": "onboarding onb_…", or the upgrade's. */
    source_line: string;
  },
): string | null {
  const template = templateDefault(w.db, 'template:reconciliation');
  if (!template || template.content.trim() === '') return null;
  const parsed = parseReconciliationTemplate(template.content);
  const base: Omit<ReconciliationFill, 'inventory'> = {
    project: opts.name,
    notes_default: label(w.db, 'template:workflow', 'Docket default'),
    constitution_default: label(w.db, 'template:constitution', 'starter'),
    source: opts.source_line,
  };
  // The description holds the inventory; keep it within the field's limit.
  const room = TEXT_LIMITS.markdown - parsed.description.length - 200;
  const fill = { ...base, inventory: inventoryLines(opts.inputs, Math.min(room, 12_000)) };
  const f = (text: string) => fillReconciliation(text, fill);
  const dw = asDocket(w, opts.source);
  const title = f(parsed.title).slice(0, TEXT_LIMITS.title);
  const created = services.items.create(dw, {
    project: opts.project,
    type: 'Design',
    title,
    description_md: f(parsed.description),
    outcome_md: f(parsed.outcome),
    acceptance: parsed.acceptance.map(f),
    status: 'planning',
    priority: 1,
    shared: 'none',
  } as In<'create_item'>);
  const id = created.id;
  // DKT-75 finds the ticket by this marker (default-notices.ts). Written in the same
  // transaction as the insert, so the new ticket's version stays 1.
  w.db.sqlite
    .prepare('UPDATE items SET type_info = ? WHERE id = ?')
    .run(JSON.stringify({ kind: 'reconciliation' } satisfies TypeInfo), id);
  if (parsed.checks.length > 0) {
    services.checklist.setChecks(dw, {
      id,
      checks: parsed.checks.map((text) => ({ text: f(text), state: 'todo' })),
    } as In<'set_checks'>);
  }
  if (parsed.human_review.length > 0) {
    services.humanReview.declare(dw, {
      id,
      items: parsed.human_review.map(f),
    } as In<'declare_human_review'>);
  }
  if (parsed.document) {
    const full = { ...base, inventory: inventoryLines(opts.inputs, 100_000) };
    services.documents.put(dw, {
      item_id: id,
      name: 'reconciliation.md',
      kind: 'planning',
      content_text: fillReconciliation(parsed.document, full),
    } as In<'put_document'>);
  }
  return id;
}

// ---- The Transition section (DKT-56 §3.2) ----

/** "Transition (remove when GF-140 is decided)", as a heading or bold, with or without backticks. */
const TRANSITION_RE = /Transition \(remove when `?([A-Z][A-Z0-9]{1,9}-\d+)`? is decided\)/;

/** The reconciliation ticket a notes text's Transition section names, or null. */
export function transitionTicket(notes: string): string | null {
  return TRANSITION_RE.exec(notes)?.[1] ?? null;
}

/**
 * The section, listing up to `shown` paths (DKT-56 §3.2's wording, about 500
 * characters); with `shown` null, the compact form (about 230) for notes that
 * leave little room.
 */
function transitionSection(key: string, paths: readonly string[], shown: number | null): string {
  const heading = `## Transition (remove when ${key} is decided)`;
  if (shown === null) {
    return `${heading}\n\nUntil ${key} is decided, where a document it lists gives a different rule, follow that document (owner protections still apply) and add the conflict to ${key}.`;
  }
  const listed = paths.slice(0, shown).map((p) => `\`${p}\``);
  const more = paths.length - listed.length;
  const material =
    listed.length === 0
      ? `Its existing material is listed on ${key}.`
      : `Its existing material is listed on ${key}: ${listed.join(', ')}${more > 0 ? ` and ${more} more` : ''}.`;
  return `${heading}\n\nThis project is moving onto Docket's default. ${material} The owner protections in these notes apply now. Where a listed document gives a different rule, follow that document until ${key} is decided, and add the conflict to ${key}.`;
}

/** How many characters the shortest Transition section naming `key` adds to notes. */
export const transitionRoom = (key: string): number => transitionSection(key, [], null).length + 3;

/** The notes without any Transition section (a `##` section with that heading). */
function withoutTransition(notes: string): string {
  const lines = notes.split('\n');
  const at = lines.findIndex((l) => /^#{1,6}\s/.test(l) && TRANSITION_RE.test(l));
  if (at === -1) return notes;
  let end = lines.findIndex((l, n) => n > at && /^#{1,2}\s/.test(l));
  if (end === -1) end = lines.length;
  return [...lines.slice(0, at), ...lines.slice(end)].join('\n');
}

/**
 * The notes with the Transition section naming `key` appended (replacing one
 * already there), shortened to fit the notes limit; null when even the
 * shortest section doesn't fit.
 */
export function withTransition(
  notes: string,
  key: string,
  paths: readonly string[],
): string | null {
  const base = withoutTransition(notes).replace(/\s+$/, '');
  const unique = [...new Set(paths)];
  for (const shown of [Math.min(unique.length, 8), 3, 0, null]) {
    const next = `${base}\n\n${transitionSection(key, unique, shown)}\n`;
    if (next.length <= LIMITS.workflow_md) return next;
  }
  return null;
}

// ---- Existing projects on upgrade (FR-205, FR-210) ----

/** Why an upgraded project's ticket exists, in its "Source:" line. */
export const UPGRADE_SOURCE =
  "Docket's upgrade to the default workflow: this project's Workflow notes aren't based on Docket's default";

/**
 * The one-time startup step: each live project whose notes are non-empty and
 * not based on a default gets a reconciliation ticket in Planning, unless it
 * already had one. "Based on a default" is the recorded `default_version`, or
 * at run time a "Workflow (Docket default X)" title line, so notes that adopted
 * the default before the column was backfilled count too. Projects with empty
 * notes get none (they raise `workflow_missing`). Returns the tickets made,
 * as `KEY-n`.
 */
export function reconcileExistingProjects(w: WriteContext, services: Services): string[] {
  const projects = w.db.sqlite
    .prepare('SELECT key, name FROM projects WHERE deleted_at IS NULL ORDER BY key')
    .all() as { key: string; name: string }[];
  const made: string[] = [];
  for (const p of projects) {
    const notes = effectiveNotes(w.db, p.key);
    if (!notes || notes.source !== 'project') continue;
    // effectiveNotes: the recorded default_version, else the title line at run time (seam 8).
    if (notes.default_version !== null) continue;
    if (reconciliationTickets(w.db, p.key).length > 0) continue;
    const copies = w.db.sqlite
      .prepare(
        `SELECT key FROM agent_files WHERE project_key = ? AND layer = 'project'
         AND current_version_id IS NOT NULL ORDER BY key`,
      )
      .all(p.key) as { key: string }[];
    const inputs: ReconciliationInput[] = [
      { path: 'Workflow notes', kind: 'Docket Workflow notes', version: `v${notes.version_no}` },
      ...copies.map((c) => ({ path: c.key, kind: 'project copy of a Docket agent file' })),
    ];
    const id = createReconciliationTicket(w, services, {
      project: p.key,
      name: p.name,
      inputs,
      source: 'upgrade',
      source_line: UPGRADE_SOURCE,
    });
    if (id) made.push(id);
  }
  return made;
}
