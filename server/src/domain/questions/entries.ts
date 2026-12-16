/**
 * One entry per epic for Needs you, the headers and the counts (DKT-306;
 * DKT-659): what is needed now (each counts), what can wait and what is being
 * discussed, questions and reviews (listed, not counted), and the saved
 * answers the agent doesn't have yet (*Send these now*).
 *
 * Every place that shows or counts the owner's questions reads this, and only
 * `state.ts` decides whether a question is needed now. With several questions
 * off it says what is shown today: every open question is needed, and each
 * item is its own entry.
 */
import { WAITS_FOR_LATER, type QuestionGroup } from '@docket/shared';
import type { ReadContext, ServiceDeps } from '../contracts.js';
import { several } from './rules.js';
import { factsOf, kindOf, stateOf, type StoredQuestion } from './state.js';
import { allPacketTalks } from '../packet-talk.js';

type Row = StoredQuestion & {
  /** The epic, or the item itself without one (switched off: always the item). */
  top_id: string;
  top_title: string;
  top_project: string;
  top_type: string;
};

/** Which entries to read: one project or all of them, the one entry of an item, or named epics. */
type Where = { project: string | null } | { item: string } | { tops: readonly string[] };

/** The words of a review the owner is discussing. */
export const discussedReviewText = (title: string) => `Review of ${title}`;

function read(r: ReadContext, deps: Pick<ServiceDeps, 'config'>, where: Where): QuestionGroup[] {
  const on = several(deps);
  const sql = r.db.sqlite;
  // The epic of a ticket, or the item itself. Off: each item is its own entry, as today.
  const top = on
    ? `CASE WHEN i.type <> 'Epic' AND i.epic_id IS NOT NULL THEN i.epic_id ELSE i.id END`
    : 'i.id';
  const scope =
    'item' in where
      ? `${top} = (SELECT CASE WHEN x.type <> 'Epic' AND x.epic_id IS NOT NULL AND ${on ? 1 : 0} = 1
                    THEN x.epic_id ELSE x.id END FROM items x WHERE x.id = @item)`
      : 'tops' in where
        ? `${top} IN (SELECT value FROM json_each(@tops))`
        : '(@project IS NULL OR i.project_key = @project)';
  const params =
    'item' in where
      ? { item: where.item }
      : 'tops' in where
        ? { tops: JSON.stringify(where.tops) }
        : { project: where.project };
  const rows = sql
    .prepare(
      `SELECT q.*, t.id AS top_id, t.title AS top_title, t.project_key AS top_project,
              t.type AS top_type
       FROM questions q JOIN items i ON i.id = q.item_id JOIN items t ON t.id = ${top}
       WHERE q.withdrawn_at IS NULL AND i.archived_at IS NULL
         AND i.status NOT IN ('done', 'canceled') AND ${scope}
         AND (q.answered_at IS NULL
              OR (${on ? 1 : 0} = 1 AND q.read_by_agent_at IS NULL AND q.answer_ready_at IS NULL))
       ORDER BY q.created_at, q.id`,
    )
    .all(params) as Row[];
  const groups = new Map<string, QuestionGroup>();
  const groupOf = (id: string, title: string, project: string, type: string) => {
    let group = groups.get(id);
    if (!group) {
      group = {
        item_id: id,
        title,
        project,
        epic: type === 'Epic',
        needed: [],
        waiting: [],
        discussion: [],
        unsent: 0,
      };
      groups.set(id, group);
    }
    return group;
  };
  const titles = new Map<string, string | null>();
  const titleOf = (id: string) => {
    if (!titles.has(id))
      titles.set(
        id,
        (
          sql.prepare('SELECT title FROM items WHERE id = ?').get(id) as
            { title: string } | undefined
        )?.title ?? null,
      );
    return titles.get(id)!;
  };
  for (const q of rows) {
    const group = groupOf(q.top_id, q.top_title, q.top_project, q.top_type);
    if (q.answered_at !== null) {
      group.unsent++;
      continue;
    }
    // Off, every open question holds its item, as today. On, most questions wait
    // for nothing and aren't discussed: needed, without reading more. A discussed
    // one is discussed whatever it waits for (`stateOf`), so it needs no facts either.
    const status =
      !on || (q.waits_for === null && q.discussion_at === null)
        ? { state: 'needed' as const, reason: null }
        : q.discussion_at !== null
          ? { state: 'discussion' as const, reason: null }
          : stateOf(q, factsOf(r, q), r.now);
    const line = {
      id: q.id,
      item_id: q.item_id,
      text: q.text,
      asked_by: q.asked_by,
      asked_at: q.created_at,
    };
    const waitsFor = () =>
      q.waits_for === null || q.waits_for === WAITS_FOR_LATER
        ? { item_id: null, title: null }
        : { item_id: q.waits_for, title: titleOf(q.waits_for) };
    if (status.state === 'needed')
      group.needed.push({
        ...line,
        kind: kindOf(q),
        reach: q.reach,
        needed_reason: status.reason,
        // DKT-655: "This could wait until RCP-19 Print a list." names the ticket it waited for.
        ...(status.reason ? { waits_for: waitsFor() } : {}),
      });
    else if (status.state === 'waiting') group.waiting.push({ ...line, waits_for: waitsFor() });
    else if (status.state === 'discussion')
      group.discussion.push({
        kind: 'question',
        id: q.id,
        item_id: q.item_id,
        text: q.text,
        started_at: q.discussion_at!,
      });
  }
  if (on) {
    // A review the owner is discussing is listed with the questions, and not counted.
    // The talks come from packet-talk.ts; this file reads their items only.
    const talks = allPacketTalks(r.db);
    const items = new Map(
      (
        sql
          .prepare(
            `SELECT i.id AS item_id, i.title, t.id AS top_id, t.title AS top_title,
                    t.project_key AS top_project, t.type AS top_type
             FROM items i JOIN items t ON t.id = ${top}
             WHERE i.id IN (SELECT value FROM json_each(@talk_items)) AND i.archived_at IS NULL
               AND ${scope}`,
          )
          .all({ ...params, talk_items: JSON.stringify(talks.map((t) => t.item_id)) }) as {
          item_id: string;
          title: string;
          top_id: string;
          top_title: string;
          top_project: string;
          top_type: string;
        }[]
      ).map((row) => [row.item_id, row]),
    );
    for (const talk of talks) {
      const p = items.get(talk.item_id);
      if (!p) continue;
      groupOf(p.top_id, p.top_title, p.top_project, p.top_type).discussion.push({
        kind: 'packet',
        id: talk.packet_id,
        item_id: talk.item_id,
        text: discussedReviewText(p.title),
        started_at: talk.started_at,
      });
    }
  }
  // Saved answers alone don't make an entry: they go by themselves.
  return [...groups.values()].filter(
    (g) => g.needed.length + g.waiting.length + g.discussion.length > 0,
  );
}

/** Every entry of `project`, or of every project for null, in the order first asked. */
export function questionEntries(
  r: ReadContext,
  deps: Pick<ServiceDeps, 'config'>,
  project: string | null,
): QuestionGroup[] {
  return read(r, deps, { project });
}

/** The entries of the named epics (or items without an epic), in the order first asked. */
export function questionEntriesOf(
  r: ReadContext,
  deps: Pick<ServiceDeps, 'config'>,
  tops: readonly string[],
): QuestionGroup[] {
  return tops.length === 0 ? [] : read(r, deps, { tops });
}

/** The one entry `itemId` belongs to: its epic's, or its own without one. Null when it has none. */
export function questionEntryOf(
  r: ReadContext,
  deps: Pick<ServiceDeps, 'config'>,
  itemId: string,
): QuestionGroup | null {
  return read(r, deps, { item: itemId })[0] ?? null;
}

/** How many questions an entry counts: each one needed now. */
export const entryCount = (group: Pick<QuestionGroup, 'needed'>): number => group.needed.length;

/**
 * The entry's words where one line fits (the epic header and the item banner):
 * "3 questions for you", or "2 questions left, 1 answered" with saved answers.
 */
export function entryWords(group: Pick<QuestionGroup, 'needed' | 'unsent'>): {
  text: string;
  action: 'Answer' | 'Continue';
} {
  const n = entryCount(group);
  const questions = `${n} ${n === 1 ? 'question' : 'questions'}`;
  return group.unsent > 0
    ? { text: `${questions} left, ${group.unsent} answered`, action: 'Continue' }
    : { text: `${questions} for you`, action: 'Answer' };
}
