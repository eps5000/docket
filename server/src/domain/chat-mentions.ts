/** Project-scoped chat references. File names arrive from the host's chat checkout, never file bodies. */
import { createHash } from 'node:crypto';
import { isSensitiveChatFileName, ToolError } from '@docket/shared';
import type { ReadContext } from './contracts.js';
import type { WriteContext } from './write.js';

export type ChatMention = { kind: 'file' | 'ticket' | 'document'; id: string; token?: string };
type Suggestion = ChatMention & { label: string; description: string };
type Catalog = {
  active_json: string;
  active_snapshot: string | null;
  pending_json: string | null;
  pending_snapshot: string | null;
  pending_index: number;
};

/** Refuse paths outside the checkout and names that commonly hold credentials. */
export function safeMentionFile(path: string): boolean {
  if (
    !path ||
    path.length > 1000 ||
    path.includes('\\') ||
    [...path].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
    path.startsWith('/') ||
    /^[A-Za-z]:/.test(path)
  )
    return false;
  const parts = path.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) return false;
  return parts.every((part) => !isSensitiveChatFileName(part));
}

function chatProject(r: ReadContext, chatId: string): string {
  const stored = r.db.sqlite.prepare('SELECT project_key FROM chats WHERE id = ?').get(chatId) as
    { project_key: string } | undefined;
  if (stored) return stored.project_key;
  const advisor = /^ch_a_([A-Z]{2,5})$/.exec(chatId);
  if (advisor) {
    const project = r.db.sqlite
      .prepare('SELECT key FROM projects WHERE key = ? AND deleted_at IS NULL')
      .get(advisor[1]) as { key: string } | undefined;
    if (project) return project.key;
  }
  const epic = /^ch_e_([A-Z]{2,5}-[1-9][0-9]*)$/.exec(chatId);
  if (epic) {
    const item = r.db.sqlite
      .prepare(
        "SELECT i.project_key FROM items i JOIN projects p ON p.key = i.project_key WHERE i.id = ? AND i.type = 'Epic' AND p.deleted_at IS NULL",
      )
      .get(epic[1]) as { project_key: string } | undefined;
    if (item) return item.project_key;
  }
  throw new ToolError('not_found', 'No chat with that ID.');
}

function catalog(r: ReadContext, chatId: string): Catalog | undefined {
  return r.db.sqlite
    .prepare('SELECT * FROM chat_mention_catalogs WHERE chat_id = ?')
    .get(chatId) as Catalog | undefined;
}

/** A fresh chat can use the latest completed file list from its project. */
function fileCatalog(r: ReadContext, chatId: string, projectKey: string): Catalog | undefined {
  const own = catalog(r, chatId);
  if (own?.active_snapshot) return own;
  return r.db.sqlite
    .prepare(
      'SELECT m.* FROM chat_mention_catalogs m JOIN chats c ON c.id = m.chat_id WHERE c.project_key = ? AND m.active_snapshot IS NOT NULL ORDER BY m.updated_at DESC, m.rowid DESC LIMIT 1',
    )
    .get(projectKey) as Catalog | undefined;
}

const rank = (label: string, description: string, query: string) =>
  label.toLowerCase().startsWith(query)
    ? 0
    : label.toLowerCase().includes(query)
      ? 1
      : description.toLowerCase().includes(query)
        ? 2
        : 3;
const matching = (item: Suggestion, q: string) =>
  !q || `${item.label} ${item.description}`.toLowerCase().includes(q);

export function mentionSuggestions(r: ReadContext, chatId: string, query = '') {
  const projectKey = chatProject(r, chatId);
  const q = query.trim().toLowerCase().slice(0, 100);
  const current = fileCatalog(r, chatId, projectKey);
  const filePaths = current?.active_snapshot ? (JSON.parse(current.active_json) as string[]) : [];
  const files: Suggestion[] = filePaths.filter(safeMentionFile).map((path) => {
    const slash = path.lastIndexOf('/');
    return {
      kind: 'file',
      id: path,
      label: path.slice(slash + 1),
      description: slash < 0 ? 'project folder' : path.slice(0, slash),
    };
  });
  const tickets = r.db.sqlite
    .prepare("SELECT id, title FROM items WHERE project_key = ? AND status != 'canceled'")
    .all(projectKey) as { id: string; title: string }[];
  const documents = r.db.sqlite
    .prepare(
      `SELECT v.id, d.name, d.item_id, v.created_at FROM documents d JOIN document_versions v ON v.document_id = d.id AND v.version_no = (SELECT MAX(latest.version_no) FROM document_versions latest WHERE latest.document_id = d.id) WHERE d.project_key = ?`,
    )
    .all(projectKey) as { id: string; name: string; item_id: string | null; created_at: string }[];
  const choose = (items: Suggestion[], limit: number) =>
    items
      .filter((item) => matching(item, q))
      .sort(
        (a, b) =>
          rank(a.label, a.description, q) - rank(b.label, b.description, q) ||
          a.label.localeCompare(b.label),
      )
      .slice(0, limit);
  return {
    code_folder: !!current?.active_snapshot,
    files: choose(files, 5),
    tickets: choose(
      tickets.map((item) => ({
        kind: 'ticket',
        id: item.id,
        label: item.id,
        description: item.title,
      })),
      3,
    ),
    documents: choose(
      documents.map((doc) => ({
        kind: 'document',
        id: doc.id,
        label: doc.name,
        description: `${doc.item_id ?? projectKey}, saved ${new Date(doc.created_at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`,
      })),
      3,
    ),
  };
}

export function validateChatMentions(
  w: WriteContext,
  chatId: string,
  mentions: readonly ChatMention[],
): void {
  const r: ReadContext = { db: w.db, actor: w.actor, now: w.now };
  const projectKey = chatProject(r, chatId);
  const active = fileCatalog(r, chatId, projectKey);
  const files = new Set(
    active?.active_snapshot ? (JSON.parse(active.active_json) as string[]) : [],
  );
  for (const mention of mentions) {
    let exists = false;
    if (mention.kind === 'file') exists = safeMentionFile(mention.id) && files.has(mention.id);
    else if (mention.kind === 'ticket')
      exists = !!w.db.sqlite
        .prepare('SELECT 1 FROM items WHERE id = ? AND project_key = ?')
        .get(mention.id, projectKey);
    else if (mention.kind === 'document')
      exists = !!w.db.sqlite
        .prepare(
          'SELECT 1 FROM document_versions v JOIN documents d ON d.id = v.document_id WHERE v.id = ? AND d.project_key = ?',
        )
        .get(mention.id, projectKey);
    if (!exists)
      throw new ToolError(
        'validation',
        'A mentioned reference is no longer in this project. Choose it again.',
      );
  }
}

/** A turn lease binds catalog updates to the chat whose checkout was scanned. */
export function receiveMentionFiles(
  w: WriteContext,
  turnId: string,
  lease: string,
  input: { snapshot_id: string; chunk_index: number; paths: string[]; complete: boolean },
) {
  const turn = w.db.sqlite
    .prepare('SELECT chat_id, state, lease_token_hash, lease_until FROM chat_turns WHERE id = ?')
    .get(turnId) as
    | {
        chat_id: string;
        state: string;
        lease_token_hash: string | null;
        lease_until: string | null;
      }
    | undefined;
  if (
    !turn ||
    turn.state !== 'running' ||
    !turn.lease_until ||
    turn.lease_until <= w.now ||
    turn.lease_token_hash !== createHash('sha256').update(lease).digest('hex')
  )
    throw new ToolError('forbidden', 'A current turn lease is required.');
  const r: ReadContext = { db: w.db, actor: w.actor, now: w.now };
  const safePaths = input.paths.filter(safeMentionFile);
  const previous = catalog(r, turn.chat_id);
  if (previous?.active_snapshot === input.snapshot_id) return { accepted: true, complete: true };
  if (input.chunk_index === 0 && previous?.pending_snapshot !== input.snapshot_id) {
    w.db.sqlite
      .prepare(
        'INSERT INTO chat_mention_catalogs (chat_id,active_json,active_snapshot,pending_json,pending_snapshot,pending_index,updated_at) VALUES (?, ?, NULL, ?, ?, 0, ?) ON CONFLICT(chat_id) DO UPDATE SET pending_json = excluded.pending_json, pending_snapshot = excluded.pending_snapshot, pending_index = 0',
      )
      .run(turn.chat_id, previous?.active_json ?? '[]', '[]', input.snapshot_id, w.now);
  }
  const current = catalog(r, turn.chat_id)!;
  if (current.pending_snapshot !== input.snapshot_id)
    throw new ToolError('conflict', 'A newer file snapshot is being received.');
  if (input.chunk_index < current.pending_index) return { accepted: true, complete: false };
  if (input.chunk_index !== current.pending_index)
    throw new ToolError('conflict', 'The file snapshot chunk is out of order.');
  const collected = [...(JSON.parse(current.pending_json ?? '[]') as string[]), ...safePaths];
  if (input.complete) {
    w.db.sqlite
      .prepare(
        'UPDATE chat_mention_catalogs SET active_json = ?, active_snapshot = ?, pending_json = NULL, pending_snapshot = NULL, pending_index = ?, updated_at = ? WHERE chat_id = ?',
      )
      .run(
        JSON.stringify([...new Set(collected)]),
        input.snapshot_id,
        input.chunk_index + 1,
        w.now,
        turn.chat_id,
      );
  } else {
    w.db.sqlite
      .prepare(
        'UPDATE chat_mention_catalogs SET pending_json = ?, pending_index = ? WHERE chat_id = ?',
      )
      .run(JSON.stringify(collected), input.chunk_index + 1, turn.chat_id);
  }
  w.event({
    type: 'chat.mention_catalog',
    summary: input.complete ? 'Chat file names refreshed' : 'Chat file names received',
    project_key: chatProject(r, turn.chat_id),
    objects: [{ kind: 'chat', id: turn.chat_id }],
    data: {
      snapshot_id: input.snapshot_id,
      chunk_index: input.chunk_index,
      count: safePaths.length,
      complete: input.complete,
    },
  });
  return { accepted: true, complete: input.complete };
}
