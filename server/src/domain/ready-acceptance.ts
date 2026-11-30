/**
 * Acceptance set at Ready (DKT-60 FR-109–FR-111; DKT-57 guardrails G2c; BUILD_SPEC §5.48).
 *
 * Every move from Planning to Ready, by anyone, stores the acceptance lines in
 * `items.ready_acceptance` (`{ lines, by, at }`). After that:
 *
 * - **Agents can't drop or reword a stored line.** An agent's new acceptance
 *   list must still hold every stored line, compared without regard to case,
 *   spacing and trailing punctuation. Adding and reordering pass. The refusal
 *   is `acceptance_protected`, naming each missing line.
 * - **They move it instead.** `update_item { move_acceptance }` moves lines,
 *   with their stored copy, to another open ticket in the project; a split
 *   carries the moved lines' stored copy to the new ticket (split.ts).
 * - **The owner is free.** The owner's edits replace the stored lines, and the
 *   owner moving a ticket back to Planning clears them. An agent moving it
 *   back keeps them.
 * - **A note doesn't settle it.** A partial exit whose items are stored lines
 *   is settled by moving, linking, asking or closing, never by a note alone
 *   (exit-reports.ts).
 */
import { OPEN_STATUSES, ToolError, type ExitLeft } from '@docket/shared';
import type { Db } from '../db/client.js';
import { callerName, requireItem, type ItemRow } from './model.js';
import type { WriteContext } from './write.js';

/** What `items.ready_acceptance` holds. */
export interface ReadyAcceptance {
  lines: string[];
  /** Who moved it to Ready (`owner` or an agent's name). */
  by: string;
  at: string;
}

/** The refusal's ways forward (MCP_SPEC §6). */
export const PROTECTED_WAYS_FORWARD = ['move_acceptance', 'split', 'partial_exit', 'ask_owner'];

/** A line as compared: no case, no spacing, no trailing punctuation. */
export function normalLine(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[.,;:!?…]+$/u, '');
}

/** The item's stored lines, or null before it was first readied. */
export function readyAcceptanceOf(db: Db, id: string): ReadyAcceptance | null {
  const row = db.sqlite.prepare('SELECT ready_acceptance FROM items WHERE id = ?').get(id) as
    { ready_acceptance: string | null } | undefined;
  return parseStored(row?.ready_acceptance ?? null);
}

function parseStored(raw: unknown): ReadyAcceptance | null {
  if (!raw) return null;
  try {
    const value = (typeof raw === 'string' ? JSON.parse(raw) : raw) as ReadyAcceptance;
    return Array.isArray(value?.lines) ? value : null;
  } catch {
    return null;
  }
}

function linesOf(db: Db, id: string): string[] {
  return (
    db.sqlite
      .prepare('SELECT text FROM acceptance_criteria WHERE item_id = ? ORDER BY position, id')
      .all(id) as { text: string }[]
  ).map((r) => r.text);
}

/** The column to set on a move from Planning to Ready: the lines as they are now. */
export function readySnapshot(
  w: Pick<WriteContext, 'db' | 'actor' | 'now'>,
  id: string,
): { ready_acceptance: ReadyAcceptance } {
  const by = w.actor.kind === 'owner' ? 'owner' : callerName(w.db, w.actor);
  return { ready_acceptance: { lines: linesOf(w.db, id), by, at: w.now } };
}

/**
 * The column after the owner's edit or move, or undefined to leave it: the
 * owner readying stores the lines, moving it back to Planning clears them, and
 * editing the acceptance replaces stored lines. Call after the rows are written.
 */
export function ownerSnapshot(
  w: Pick<WriteContext, 'db' | 'now'>,
  id: string,
  how: { to?: string | null; edited: boolean },
): ReadyAcceptance | null | undefined {
  if (how.to === 'planning') return null;
  if (how.to === 'ready' || (how.edited && readyAcceptanceOf(w.db, id))) {
    return { lines: linesOf(w.db, id), by: 'owner', at: w.now };
  }
  return undefined;
}

/** Take `texts` out of `stored`, one stored line each: what's taken and what's left. */
export function takeLines(stored: readonly string[], texts: readonly string[]) {
  const left = [...stored];
  const taken: string[] = [];
  for (const text of texts) {
    const at = left.findIndex((s) => normalLine(s) === normalLine(text));
    if (at >= 0) taken.push(...left.splice(at, 1));
  }
  return { taken, left };
}

/** The stored lines `next` no longer holds. */
export function missingLines(stored: readonly string[], next: readonly string[]): string[] {
  const pool = next.map(normalLine);
  const missing: string[] = [];
  for (const line of stored) {
    const at = pool.indexOf(normalLine(line));
    if (at >= 0) pool.splice(at, 1);
    else missing.push(line);
  }
  return missing;
}

const quoted = (lines: string[]) =>
  lines.length <= 1
    ? `"${lines[0] ?? ''}"`
    : `${lines
        .slice(0, -1)
        .map((l) => `"${l}"`)
        .join(', ')} and "${lines.at(-1)!}"`;

/**
 * FR-109: an agent's new acceptance list must keep every line stored at Ready.
 * The owner's never is checked.
 */
export function assertAcceptanceKept(
  db: Db,
  actor: Pick<WriteContext['actor'], 'kind'>,
  id: string,
  next: readonly string[],
): void {
  if (actor.kind !== 'agent') return;
  const stored = readyAcceptanceOf(db, id);
  if (!stored) return;
  const missing = missingLines(stored.lines, next);
  if (missing.length === 0) return;
  const one = missing.length === 1;
  throw new ToolError(
    'acceptance_protected',
    `${id}'s acceptance ${one ? 'line' : 'lines'} ${quoted(missing)} ${one ? 'was' : 'were'} set when it was readied, so ${one ? 'it' : 'they'} can't be deleted. Move ${one ? 'it' : 'them'} to the ticket that will do ${one ? 'it' : 'them'} (move_acceptance or split), or report a partial exit.`,
    { details: { missing, ways_forward: PROTECTED_WAYS_FORWARD } },
  );
}

/** Does a partial exit name lines stored at Ready? Then a note alone doesn't settle it. */
export function namesStoredLines(db: Db, id: string, left: readonly ExitLeft[]): boolean {
  const stored = readyAcceptanceOf(db, id);
  if (!stored || stored.lines.length === 0) return false;
  const keys = stored.lines.map(normalLine).filter(Boolean);
  return left.some((x) => {
    const text = normalLine(x.text);
    return text !== '' && keys.some((k) => k === text || k.includes(text) || text.includes(k));
  });
}

const invalid = (message: string) =>
  new ToolError('validation', message, { details: { fields: { move_acceptance: message } } });

/** What `update_item` adds to its own write and event for a `move_acceptance`. */
export interface MovedAcceptance {
  set: { ready_acceptance?: ReadyAcceptance | null };
  changed: { old: string[]; new: string[] };
  data: { to: string; lines: string[] };
}

/**
 * FR-110: move the lines at the 1-based `lines` positions, and their stored
 * copy, to the end of `to`, another open ticket in the project. The rows keep
 * their IDs. The target is updated and gets its own `item.updated`; the source's
 * write and event are the caller's, so the move settles a partial exit as moved.
 */
export function moveAcceptance(
  w: WriteContext,
  source: ItemRow,
  input: { lines: number[]; to: string },
): MovedAcceptance {
  const rows = w.db.sqlite
    .prepare('SELECT id, text FROM acceptance_criteria WHERE item_id = ? ORDER BY position, id')
    .all(source.id) as { id: string; text: string }[];
  if (input.lines.length === 0) throw invalid('Name at least one line to move.');
  const bad = input.lines.find((n) => n < 1 || n > rows.length);
  if (bad !== undefined) {
    throw invalid(
      `There is no acceptance line ${bad}: ${source.id} has ${rows.length}. Read it again with get_item.`,
    );
  }
  if (new Set(input.lines).size !== input.lines.length) {
    throw invalid('Each line can be moved once: a position is listed twice.');
  }
  if (input.to === source.id) throw invalid(`Move the lines to another ticket, not ${source.id}.`);
  const target = requireItem(w.db, input.to);
  if (target.project_key !== source.project_key) {
    throw invalid(
      `${target.id} is in ${target.project_key}; move lines within ${source.project_key}.`,
    );
  }
  if (!(OPEN_STATUSES as readonly string[]).includes(target.status) || target.archived_at) {
    throw invalid(`${target.id} is ${target.status}: move the lines to an open ticket.`);
  }

  const moving = rows.filter((_, i) => input.lines.includes(i + 1));
  const staying = rows.filter((_, i) => !input.lines.includes(i + 1));
  const targetLines = linesOf(w.db, target.id);
  moving.forEach((row, k) => {
    w.update('acceptance_criteria', row.id, {
      item_id: target.id,
      position: targetLines.length + k,
    });
  });
  staying.forEach((row, position) => w.update('acceptance_criteria', row.id, { position }));

  // The stored copy goes with the lines.
  const who = callerName(w.db, w.actor);
  const stored = readyAcceptanceOf(w.db, source.id);
  const texts = moving.map((r) => r.text);
  const { taken, left } = takeLines(stored?.lines ?? [], texts);
  const set: MovedAcceptance['set'] = {};
  const targetSet: Record<string, unknown> = {};
  if (taken.length > 0) {
    set.ready_acceptance = { ...stored!, lines: left };
    const there = readyAcceptanceOf(w.db, target.id);
    targetSet.ready_acceptance = there
      ? { ...there, lines: [...there.lines, ...taken] }
      : { lines: taken, by: who, at: w.now };
  }
  w.update('items', target.id, targetSet);
  const n = moving.length;
  w.event({
    type: 'item.updated',
    summary: `${who} moved ${n} acceptance ${n === 1 ? 'line' : 'lines'} from ${source.id} to ${target.id}`,
    item_id: target.id,
    project_key: target.project_key,
    data: {
      changed: { acceptance: { old: targetLines, new: [...targetLines, ...texts] } },
      moved_acceptance: { from: source.id, lines: texts },
    },
    objects: [{ kind: 'item', id: source.id }],
  });
  return {
    set,
    changed: { old: rows.map((r) => r.text), new: staying.map((r) => r.text) },
    data: { to: target.id, lines: texts },
  };
}

/**
 * A split's share of the stored lines: what the new ticket stores and what the
 * original keeps, or null when the original has none of the moved lines.
 */
export function splitSnapshot(
  db: Db,
  sourceId: string,
  movedTexts: readonly string[],
): { source: ReadyAcceptance; created: ReadyAcceptance } | null {
  const stored = readyAcceptanceOf(db, sourceId);
  if (!stored) return null;
  const { taken, left } = takeLines(stored.lines, movedTexts);
  if (taken.length === 0) return null;
  return { source: { ...stored, lines: left }, created: { ...stored, lines: taken } };
}
