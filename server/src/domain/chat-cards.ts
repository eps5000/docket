/** Record cards projected from events attributed to a chat turn. */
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
  project_key: string | null;
  data: string;
  turn_id: string;
}

const itemHref = (id: string) => `/items/${encodeURIComponent(id)}`;
const decisionHref = (project: string, id: string) =>
  `/projects/${encodeURIComponent(project)}/decisions?decision=${encodeURIComponent(id)}`;

function card(
  r: ReadContext,
  row: TaggedEvent,
): Omit<ChatCard, 'source_message_id' | 'turn_id' | 'event_seq'> | null {
  const data = JSON.parse(row.data) as Record<string, unknown>;
  const id = (key: string) => (typeof data[key] === 'string' ? (data[key] as string) : null);
  if (row.type === 'decision.published' && id('decision_id') && row.project_key) {
    const decisionId = id('decision_id')!;
    const decision = r.db.sqlite
      .prepare('SELECT title FROM decision_records WHERE id = ?')
      .get(decisionId) as { title: string } | undefined;
    return {
      kind: 'decision',
      record_id: decisionId,
      title: decision?.title ?? row.summary,
      href: decisionHref(row.project_key, decisionId),
    };
  }
  if (row.type === 'question.asked' && id('question_id') && row.item_id) {
    const questionId = id('question_id')!;
    const question = r.db.sqlite
      .prepare('SELECT text, form FROM questions WHERE id = ?')
      .get(questionId) as { text: string; form: string | null } | undefined;
    const form = question?.form
      ? (JSON.parse(question.form) as { form?: { kind?: string } })
      : null;
    return {
      kind:
        form?.form?.kind === 'confirm_outcomes' || form?.form?.kind === 'approve_planning_set'
          ? 'planning_form'
          : 'question',
      record_id: questionId,
      title: question?.text ?? row.summary,
      href: itemHref(row.item_id),
    };
  }
  if (row.type === 'document.added' && id('document_id')) {
    const documentId = id('document_id')!;
    const document = r.db.sqlite
      .prepare('SELECT name FROM documents WHERE id = ?')
      .get(documentId) as { name: string } | undefined;
    const versionId = id('document_version_id');
    const href = versionId
      ? `/documents/${encodeURIComponent(versionId)}/view?name=${encodeURIComponent(document?.name ?? 'Document')}`
      : row.item_id
        ? itemHref(row.item_id)
        : '/';
    return { kind: 'document', record_id: documentId, title: document?.name ?? row.summary, href };
  }
  if (row.type === 'link.added' && id('link_id')) {
    const linkId = id('link_id')!;
    const from = id('from');
    const to = id('to');
    return {
      kind: 'link',
      record_id: linkId,
      title: from && to ? `${from} → ${to}` : row.summary,
      href: to ? itemHref(to) : row.item_id ? itemHref(row.item_id) : '/',
    };
  }
  if (row.type === 'item.updated' && row.item_id) {
    const changed = data.changed as Record<string, unknown> | undefined;
    if (changed && 'owner_steps' in changed)
      return {
        kind: 'owner_step',
        record_id: row.item_id,
        title: `Owner step on ${row.item_id}`,
        href: itemHref(row.item_id),
      };
  }
  if ((row.type === 'item.created' || row.type === 'item.updated') && row.item_id) {
    const item = r.db.sqlite.prepare('SELECT title FROM items WHERE id = ?').get(row.item_id) as
      { title: string } | undefined;
    return {
      kind: 'item',
      record_id: row.item_id,
      title: item?.title ?? row.summary,
      href: itemHref(row.item_id),
    };
  }
  return null;
}

/** Cards for the turns visible on this page, in audit order; one per record. */
export function cardsForMessages(
  r: ReadContext,
  chatId: string,
  messages: ChatMessage[],
): ChatCard[] {
  const turns = [
    ...new Set(messages.map((message) => message.turn_id).filter((id): id is string => !!id)),
  ];
  if (turns.length === 0) return [];
  const chat = r.db.sqlite.prepare('SELECT project_key FROM chats WHERE id = ?').get(chatId) as
    { project_key: string } | undefined;
  if (!chat) return [];
  const rows = r.db.sqlite
    .prepare(
      `SELECT e.seq, e.type, e.summary, e.item_id, e.project_key, e.data,
       json_extract(e.data, '$.chat_turn') AS turn_id
     FROM events e JOIN chat_turns t ON t.id = json_extract(e.data, '$.chat_turn')
     WHERE e.project_key = ? AND t.chat_id = ? AND t.id IN (SELECT value FROM json_each(?))
       AND e.type IN ('decision.published', 'question.asked', 'document.added',
         'item.created', 'item.updated', 'link.added')
     ORDER BY e.seq`,
    )
    .all(chat.project_key, chatId, JSON.stringify(turns)) as TaggedEvent[];
  const byRecord = new Map<string, ChatCard>();
  for (const row of rows) {
    const record = card(r, row);
    if (!record) continue;
    const data = JSON.parse(row.data) as { chat_message?: unknown };
    const sourceMessage = typeof data.chat_message === 'string' ? data.chat_message : null;
    const result = {
      ...record,
      source_message_id: sourceMessage,
      turn_id: row.turn_id,
      event_seq: row.seq,
    };
    byRecord.set(`${row.turn_id}:${record.kind}:${record.record_id}`, result);
  }
  return [...byRecord.values()].sort((a, b) => a.event_seq - b.event_seq);
}
