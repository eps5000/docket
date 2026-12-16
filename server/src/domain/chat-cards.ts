/** Bounded record cards projected from events attributed to a chat turn. */
import type { chatCardQuestionSchema } from '@docket/shared';
import type { z } from 'zod';
import type { ReadContext } from './contracts.js';
import { QuestionFactsCache, factsOf, stateOf, type StoredQuestion } from './questions/state.js';
import { severalOn } from './questions/switch.js';

type ChatCardQuestion = z.infer<typeof chatCardQuestionSchema>;

export interface ChatCard {
  kind: 'decision' | 'question' | 'planning_form' | 'owner_step' | 'document' | 'item' | 'link';
  record_id: string;
  title: string;
  href: string;
  source_message_id: string | null;
  turn_id: string;
  event_seq: number;
  state?: 'open' | 'answered' | 'withdrawn' | 'active' | 'superseded';
  answer?: string | null;
  /** DKT-660: the questions asked in one turn for one epic, each with its state now. */
  questions?: ChatCardQuestion[];
}

interface TaggedEvent {
  seq: number;
  type: string;
  summary: string;
  item_id: string | null;
  data: string;
  turn_id: string;
}

const PAGE = 50;
const itemHref = (id: string) => `/items/${encodeURIComponent(id)}`;
const decisionHref = (decision: DecisionMeta) => {
  const scope = decision.scope_id;
  if ((decision.scope_kind === 'epic' || decision.scope_kind === 'item') && scope)
    return `${itemHref(scope)}?tab=details`;
  if (decision.scope_kind === 'label' && scope)
    return `/labels/${encodeURIComponent(decision.project_key)}/${encodeURIComponent(scope)}?decision=${encodeURIComponent(decision.id)}`;
  return `/projects/${encodeURIComponent(decision.project_key)}/decisions?decision=${encodeURIComponent(decision.id)}`;
};

type Meta = { id: string; title: string; project_key: string };
type DecisionMeta = Meta & {
  scope_kind: string;
  scope_id: string | null;
  status: 'active' | 'superseded' | 'withdrawn';
};
type QuestionMeta = StoredQuestion & {
  title: string;
  /** The epic of the item that asked; the item itself when it has none. */
  epic: string;
};
type DocumentMeta = { id: string; title: string; item_id: string | null };

function ids(rows: TaggedEvent[], type: string, key: string): string[] {
  const values = rows
    .filter((row) => row.type === type)
    .map((row) => {
      const data = JSON.parse(row.data) as Record<string, unknown>;
      return typeof data[key] === 'string' ? data[key] : null;
    });
  return [...new Set(values.filter((value): value is string => value !== null))];
}

function mapRows<T extends { id: string }>(rows: T[]): Map<string, T> {
  return new Map(rows.map((row) => [row.id, row]));
}

function isPlanningForm(question: Pick<StoredQuestion, 'form'>): boolean {
  const form = question.form ? (JSON.parse(question.form) as { form?: { kind?: string } }) : null;
  return form?.form?.kind === 'confirm_outcomes' || form?.form?.kind === 'approve_planning_set';
}

/** The answer as a card shows it: the option picked, else the stored text; null while unanswered. */
function answerOf(question: Pick<StoredQuestion, 'answered_at' | 'answer' | 'answer_choice'>) {
  if (!question.answered_at) return null;
  try {
    const choice = JSON.parse(question.answer_choice ?? 'null') as { option?: string } | null;
    return choice?.option ?? question.answer;
  } catch {
    return question.answer;
  }
}

interface TurnMate {
  /** The group stored when it was asked (DKT-660): the chat turn, only while several questions were on. */
  ask_group: string;
  seq: number;
  question_id: string;
}

/**
 * Every question asked together with one on this page: the questions whose
 * `question.asked` event stores the same group, on any page, so a group is the
 * same whichever page a read starts from. A question asked before the update,
 * or with several questions off, stores none and is never grouped (FR-034).
 */
function turnMates(r: ReadContext, chatId: string, page: readonly TaggedEvent[]): TurnMate[] {
  const groups = [
    ...new Set(
      page
        .filter((row) => row.type === 'question.asked')
        .map((row) => (JSON.parse(row.data) as { ask_group?: unknown }).ask_group)
        .filter((group): group is string => typeof group === 'string'),
    ),
  ];
  if (!groups.length) return [];
  return r.db.sqlite
    .prepare(
      `SELECT json_extract(e.data, '$.ask_group') AS ask_group, e.seq,
       json_extract(e.data, '$.question_id') AS question_id
     FROM chat_record_events c JOIN events e ON e.seq = c.event_seq
     WHERE c.chat_id = ? AND e.type = 'question.asked'
       AND json_extract(e.data, '$.ask_group') IN (SELECT value FROM json_each(?))
     ORDER BY e.seq`,
    )
    .all(chatId, JSON.stringify(groups))
    .filter((mate): mate is TurnMate => typeof (mate as TurnMate).question_id === 'string');
}

/**
 * Questions asked together (DKT-660; FR-032): two or more that store one group
 * and belong to one epic, by their first question's ID, in the order asked,
 * each with its state now from the stored question (`stateOf`), so a reload
 * reads the same. `questions` holds only those the chat may show, so a group
 * is never formed or counted from a question outside it. Planning forms keep
 * their own card.
 */
function groupsOf(
  r: ReadContext,
  mates: readonly TurnMate[],
  questions: ReadonlyMap<string, QuestionMeta>,
): Map<string, ChatCardQuestion[]> {
  const byGroup = new Map<string, QuestionMeta[]>();
  const seen = new Set<string>();
  for (const mate of mates) {
    const question = questions.get(mate.question_id);
    if (!question || isPlanningForm(question) || seen.has(question.id)) continue;
    seen.add(question.id);
    const key = `${mate.ask_group} ${question.epic}`;
    byGroup.set(key, [...(byGroup.get(key) ?? []), question]);
  }
  const read = { ...r, questionFacts: new QuestionFactsCache() };
  const groups = new Map<string, ChatCardQuestion[]>();
  for (const asked of byGroup.values()) {
    if (asked.length < 2) continue;
    const group = asked.map((question) => ({
      id: question.id,
      text: question.title,
      state: stateOf(question, factsOf(read, question), r.now).state,
      answer: answerOf(question),
    }));
    for (const question of asked) groups.set(question.id, group);
  }
  return groups;
}

/** One bounded event page, with metadata fetched in a fixed number of queries. */
export function cardsForChat(
  r: ReadContext,
  chatId: string,
  after = 0,
): { cards: ChatCard[]; cards_next_after: number | null } {
  const rows = r.db.sqlite
    .prepare(
      `SELECT e.seq, e.type, e.summary, e.item_id, e.data,
       c.turn_id
     FROM chat_record_events c JOIN events e ON e.seq = c.event_seq
     WHERE c.chat_id = ? AND c.event_seq > ?
     ORDER BY c.event_seq LIMIT ?`,
    )
    .all(chatId, after, PAGE + 1) as TaggedEvent[];
  const page = rows.slice(0, PAGE);
  const next = rows.length > PAGE ? page[PAGE - 1]!.seq : null;
  if (!page.length) return { cards: [], cards_next_after: null };

  const decisions = mapRows(
    r.db.sqlite
      .prepare(
        `SELECT d.id, d.title, d.project_key, d.scope_kind, d.scope_id, d.status FROM decision_records d
     JOIN projects p ON p.key = d.project_key AND p.deleted_at IS NULL
     WHERE d.id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(ids(page, 'decision.published', 'decision_id'))) as DecisionMeta[],
  );
  // A chat shows only questions in its scope (DKT-660): an epic's chat, the epic
  // and its tickets; the Advisor, its project. Read before grouping, so a
  // question outside it neither shows nor joins or counts in a group.
  const scope = r.db.sqlite
    .prepare('SELECT item_id, project_key FROM chats WHERE id = ?')
    .get(chatId) as { item_id: string | null; project_key: string };
  const together = severalOn(r.db) ? turnMates(r, chatId, page) : [];
  const questions = mapRows(
    r.db.sqlite
      .prepare(
        `SELECT q.*, q.text AS title,
       CASE WHEN i.type = 'Epic' THEN i.id ELSE coalesce(i.epic_id, i.id) END AS epic
     FROM questions q
     JOIN items i ON i.id = q.item_id JOIN projects p ON p.key = i.project_key
     WHERE p.deleted_at IS NULL AND q.id IN (SELECT value FROM json_each(?))
       AND (CASE WHEN ? IS NOT NULL THEN i.id = ? OR i.epic_id = ? ELSE i.project_key = ? END)`,
      )
      .all(
        JSON.stringify([
          ...ids(page, 'question.asked', 'question_id'),
          ...together.map((mate) => mate.question_id),
        ]),
        scope.item_id,
        scope.item_id,
        scope.item_id,
        scope.project_key,
      ) as QuestionMeta[],
  );
  const groups = groupsOf(r, together, questions);
  const documents = mapRows(
    r.db.sqlite
      .prepare(
        `SELECT d.id, d.name AS title, d.item_id FROM documents d
     JOIN projects p ON p.key = d.project_key AND p.deleted_at IS NULL
     WHERE d.id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(ids(page, 'document.added', 'document_id'))) as DocumentMeta[],
  );
  const itemIds = [
    ...new Set(
      page.flatMap((row) => {
        const data = JSON.parse(row.data) as Record<string, unknown>;
        const target = row.type === 'link.added' && typeof data.to === 'string' ? data.to : null;
        return [row.item_id, target].filter((id): id is string => !!id);
      }),
    ),
  ];
  const items = mapRows(
    r.db.sqlite
      .prepare(
        `SELECT i.id, i.title, i.project_key FROM items i
     JOIN projects p ON p.key = i.project_key AND p.deleted_at IS NULL
     WHERE i.id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(itemIds)) as Meta[],
  );

  const byRecord = new Map<string, ChatCard>();
  for (const row of page) {
    const data = JSON.parse(row.data) as Record<string, unknown>;
    const id = (key: string) => (typeof data[key] === 'string' ? (data[key] as string) : null);
    const source = id('chat_message');
    let card: ChatCard | null = null;
    const base = { source_message_id: source, turn_id: row.turn_id, event_seq: row.seq };
    const decision = decisions.get(id('decision_id') ?? '');
    const question = questions.get(id('question_id') ?? '');
    const document = documents.get(id('document_id') ?? '');
    const item = items.get(row.item_id ?? '');
    if (row.type === 'decision.published' && decision)
      card = {
        ...base,
        kind: 'decision',
        record_id: decision.id,
        title: decision.title,
        href: decisionHref(decision),
        state: decision.status,
      };
    else if (row.type === 'question.asked' && question) {
      const group = groups.get(question.id);
      if (group) {
        // The group's card stands where its first question was asked; the others have none.
        if (group[0]!.id === question.id)
          card = {
            ...base,
            kind: 'question',
            record_id: question.id,
            title: question.title,
            href: itemHref(question.epic),
            state: group.some((q) => q.state !== 'answered' && q.state !== 'closed')
              ? 'open'
              : group.every((q) => q.state === 'closed')
                ? 'withdrawn'
                : 'answered',
            answer: null,
            questions: group,
          };
      } else
        card = {
          ...base,
          kind: isPlanningForm(question) ? 'planning_form' : 'question',
          record_id: question.id,
          title: question.title,
          href: itemHref(question.item_id),
          state: question.withdrawn_at ? 'withdrawn' : question.answered_at ? 'answered' : 'open',
          answer: answerOf(question),
        };
    } else if (row.type === 'document.added' && document) {
      const version = id('document_version_id');
      card = {
        ...base,
        kind: 'document',
        record_id: document.id,
        title: document.title,
        href: version
          ? `/documents/${encodeURIComponent(version)}/view?name=${encodeURIComponent(document.title)}`
          : document.item_id
            ? itemHref(document.item_id)
            : '/',
      };
    } else if (row.type === 'link.added' && id('link_id')) {
      const from = id('from');
      const to = id('to');
      const target = items.get(to ?? '');
      if (target)
        card = {
          ...base,
          kind: 'link',
          record_id: id('link_id')!,
          title: from && to ? `${from} → ${to}` : row.summary,
          href: itemHref(target.id),
        };
    } else if (
      row.type === 'item.updated' &&
      item &&
      data.changed &&
      typeof data.changed === 'object' &&
      'owner_steps' in data.changed
    )
      card = {
        ...base,
        kind: 'owner_step',
        record_id: item.id,
        title: `Owner step on ${item.id}`,
        href: itemHref(item.id),
      };
    else if ((row.type === 'item.created' || row.type === 'item.updated') && item)
      card = {
        ...base,
        kind: 'item',
        record_id: item.id,
        title: item.title,
        href: itemHref(item.id),
      };
    if (card) byRecord.set(`${row.turn_id}:${card.kind}:${card.record_id}`, card);
  }
  return {
    cards: [...byRecord.values()].sort((a, b) => a.event_seq - b.event_seq),
    cards_next_after: next,
  };
}
