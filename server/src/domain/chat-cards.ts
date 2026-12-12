/** Bounded record cards projected from events attributed to a chat turn. */
import type { ReadContext } from './contracts.js';
import type { ChatMessage } from './chats.js';

export interface ChatCard {
  kind: 'decision' | 'question' | 'planning_form' | 'owner_step' | 'document' | 'item' | 'link';
  record_id: string;
  title: string;
  href: string;
  source_message_id: string | null;
  turn_id: string;
  event_seq: number;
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
const decisionHref = (project: string, id: string) =>
  `/projects/${encodeURIComponent(project)}/decisions?decision=${encodeURIComponent(id)}`;

type Meta = { id: string; title: string; project_key: string };
type QuestionMeta = { id: string; title: string; item_id: string; form: string | null };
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

/** One bounded event page, with metadata fetched in a fixed number of queries. */
export function cardsForMessages(
  r: ReadContext,
  chatId: string,
  messages: ChatMessage[],
  after = 0,
): { cards: ChatCard[]; cards_next_after: number | null } {
  const turns = new Set(
    messages.map((message) => message.turn_id).filter((id): id is string => !!id),
  );
  // An event-triggered turn may write records before posting any chat output.
  const current = r.db.sqlite
    .prepare('SELECT id FROM chat_turns WHERE chat_id = ? ORDER BY rowid DESC LIMIT 1')
    .get(chatId) as { id: string } | undefined;
  if (current) turns.add(current.id);
  if (!turns.size) return { cards: [], cards_next_after: null };

  const rows = r.db.sqlite
    .prepare(
      `SELECT e.seq, e.type, e.summary, e.item_id, e.data,
       json_extract(e.data, '$.chat_turn') AS turn_id
     FROM events e JOIN chat_turns t ON t.id = json_extract(e.data, '$.chat_turn')
     WHERE e.seq > ? AND t.chat_id = ? AND t.id IN (SELECT value FROM json_each(?))
       AND e.type IN ('decision.published', 'question.asked', 'document.added',
         'item.created', 'item.updated', 'link.added')
     ORDER BY e.seq LIMIT ?`,
    )
    .all(after, chatId, JSON.stringify([...turns]), PAGE + 1) as TaggedEvent[];
  const page = rows.slice(0, PAGE);
  const next = rows.length > PAGE ? page[PAGE - 1]!.seq : null;
  if (!page.length) return { cards: [], cards_next_after: null };

  const decisions = mapRows(
    r.db.sqlite
      .prepare(
        `SELECT d.id, d.title, d.project_key FROM decision_records d
     JOIN projects p ON p.key = d.project_key AND p.deleted_at IS NULL
     WHERE d.id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(ids(page, 'decision.published', 'decision_id'))) as Meta[],
  );
  const questions = mapRows(
    r.db.sqlite
      .prepare(
        `SELECT q.id, q.text AS title, q.item_id, q.form FROM questions q
     JOIN items i ON i.id = q.item_id JOIN projects p ON p.key = i.project_key
     WHERE p.deleted_at IS NULL AND q.id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(ids(page, 'question.asked', 'question_id'))) as QuestionMeta[],
  );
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
        href: decisionHref(decision.project_key, decision.id),
      };
    else if (row.type === 'question.asked' && question) {
      const form = question.form
        ? (JSON.parse(question.form) as { form?: { kind?: string } })
        : null;
      card = {
        ...base,
        kind:
          form?.form?.kind === 'confirm_outcomes' || form?.form?.kind === 'approve_planning_set'
            ? 'planning_form'
            : 'question',
        record_id: question.id,
        title: question.title,
        href: itemHref(question.item_id),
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
