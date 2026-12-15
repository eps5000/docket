/** Project advisor memory is a versioned project document, never a second store. */
import { readFileSync } from 'node:fs';
import { assertNoSecrets, renderResult, ToolError } from '@docket/shared';
import type { ReadContext, ServiceDeps } from './contracts.js';
import type { WriteContext } from './write.js';

export const ADVISOR_MEMORY_NAME = 'advisor-memory.md';
const ENTRY = /^- (.+) \((.+), (\d{4}-\d{2}-\d{2})\)$/;
const ITEM = /\b[A-Z]{2,5}-[1-9][0-9]*\b/g;
const MARK_QUERY_BATCH = 500;

export interface AdvisorMemoryPage {
  content_md: string;
  version_no: number;
  document_version_id: string | null;
}

export function parseAdvisorEntries(content: string) {
  const lines = content.split(/\r?\n/).filter((line) => line.trim() !== '');
  return lines.map((entry) => {
    const match = ENTRY.exec(entry);
    if (
      !match ||
      !match[1]!.trim() ||
      !match[2]!.trim() ||
      !Number.isFinite(Date.parse(`${match[3]}T00:00:00.000Z`)) ||
      new Date(`${match[3]}T00:00:00.000Z`).toISOString().slice(0, 10) !== match[3]
    ) {
      throw new ToolError('validation', 'Each memory entry must be - <fact> (source, YYYY-MM-DD).');
    }
    return { entry, fact: match[1]!, source: match[2]!, date: match[3]! };
  });
}

export function validateAdvisorMemory(content: string): void {
  if (Buffer.byteLength(content, 'utf8') > 256 * 1024)
    throw new ToolError('validation', 'Advisor memory is limited to 256 KB.');
  assertNoSecrets(content);
  parseAdvisorEntries(content);
}

export function createAdvisorMemoryService(deps: ServiceDeps) {
  function read(r: ReadContext, project: string): AdvisorMemoryPage {
    const exists = r.db.sqlite
      .prepare('SELECT 1 FROM projects WHERE key = ? AND deleted_at IS NULL')
      .get(project);
    if (!exists) throw new ToolError('not_found', `No project ${project}.`);
    const row = r.db.sqlite
      .prepare(
        `
      SELECT v.id, v.version_no FROM documents d
      JOIN document_versions v ON v.document_id = d.id
      WHERE d.project_key = ? AND d.item_id IS NULL AND d.name = ?
      ORDER BY v.version_no DESC LIMIT 1`,
      )
      .get(project, ADVISOR_MEMORY_NAME) as { id: string; version_no: number } | undefined;
    if (!row) return { content_md: '', version_no: 0, document_version_id: null };
    const file = deps.services().documents.content(r, { version_id: row.id });
    return {
      content_md: readFileSync(file.path, 'utf8'),
      version_no: row.version_no,
      document_version_id: row.id,
    };
  }

  function marks(r: ReadContext, project: string, content: string) {
    const entries = parseAdvisorEntries(content);
    const ids = [...new Set(entries.flatMap((memory) => memory.entry.match(ITEM) ?? []))];
    if (ids.length === 0) return [];
    const statuses = new Map<string, string>();
    const latest = new Map<string, string>();
    for (let offset = 0; offset < ids.length; offset += MARK_QUERY_BATCH) {
      const batch = ids.slice(offset, offset + MARK_QUERY_BATCH);
      const placeholders = batch.map(() => '?').join(', ');
      const items = r.db.sqlite
        .prepare(`SELECT id, status FROM items WHERE project_key = ? AND id IN (${placeholders})`)
        .all(project, ...batch) as { id: string; status: string }[];
      for (const item of items) statuses.set(item.id, item.status);
      const changes = r.db.sqlite
        .prepare(
          `SELECT item_id, MAX(at) AS latest_at FROM events
           WHERE type = 'item.status_changed' AND item_id IN (${placeholders})
           GROUP BY item_id`,
        )
        .all(...batch) as { item_id: string; latest_at: string }[];
      for (const change of changes) latest.set(change.item_id, change.latest_at);
    }
    const result: { entry: string; item_id: string; live_status: string }[] = [];
    for (const memory of entries) {
      for (const id of new Set(memory.entry.match(ITEM) ?? [])) {
        const status = statuses.get(id);
        const changedAt = latest.get(id);
        if (status && changedAt && changedAt > `${memory.date}T23:59:59.999Z`)
          result.push({ entry: memory.entry, item_id: id, live_status: status });
      }
    }
    return result;
  }

  return {
    read,
    save(w: WriteContext, project: string, content: string, expectedVersion: number) {
      validateAdvisorMemory(content);
      if (w.actor.kind !== 'owner')
        throw new ToolError('forbidden', 'Only the owner can edit advisor memory here.');
      const r: ReadContext = { db: w.db, actor: w.actor, now: w.now };
      const current = read(r, project);
      if (current.version_no !== expectedVersion)
        throw new ToolError(
          'conflict',
          'Advisor memory changed since you read it. Reload and retry.',
          {
            current,
          },
        );
      const saved = deps.services().documents.put(w, {
        project,
        name: ADVISOR_MEMORY_NAME,
        kind: 'other',
        content_text: content,
      });
      return {
        content_md: content,
        version_no: current.version_no + 1,
        document_version_id: saved.document_version_id,
      };
    },
    seed(r: ReadContext, chatId: string) {
      const chat = r.db.sqlite
        .prepare('SELECT project_key, scope, role FROM chats WHERE id = ?')
        .get(chatId) as
        { project_key: string; scope: 'advisor' | 'epic'; role: string } | undefined;
      if (!chat) throw new ToolError('not_found', 'No stored chat with that ID.');
      const key =
        chat.scope === 'advisor'
          ? 'skill:docket-advisor'
          : chat.role === 'producer'
            ? 'skill:docket-producer'
            : 'skill:docket-planner';
      const skill = r.db.sqlite
        .prepare(
          `SELECT v.content FROM agent_files f
        JOIN agent_file_versions v ON v.id = f.current_version_id
        WHERE f.key = ? AND (f.project_key = ? OR f.project_key IS NULL)
        ORDER BY CASE f.layer WHEN 'project' THEN 0 WHEN 'service' THEN 1 ELSE 2 END LIMIT 1`,
        )
        .get(key, chat.project_key) as { content: string } | undefined;
      const memory = chat.scope === 'advisor' ? read(r, chat.project_key).content_md : '';
      const messages = (
        r.db.sqlite
          .prepare(
            `SELECT id, chat_id, author, turn_id, kind, body, ref_json, created_at
        FROM chat_messages WHERE chat_id = ? ORDER BY created_at DESC, id DESC LIMIT 30`,
          )
          .all(chatId) as {
          id: string;
          chat_id: string;
          author: string;
          turn_id: string | null;
          kind: string;
          body: string;
          ref_json: string | null;
          created_at: string;
        }[]
      ).reverse();
      const digest = deps.services().digest.get(r, { project: chat.project_key });
      return {
        role_skill_key: skill ? key : null,
        brief_md: `${
          skill
            ? ''
            : chat.scope === 'advisor'
              ? 'You are the Docket advisor for this project. Check memory against live Docket before relying on it. '
              : `You are the Docket ${chat.role} for this epic. Use live Docket records. `
        }Do not write run IDs in your replies.`,
        memory_md: memory,
        memory_marks: chat.scope === 'advisor' ? marks(r, chat.project_key, memory) : [],
        messages,
        digest_text: renderResult('get_digest', digest, {
          args: { project: chat.project_key },
          now: new Date(r.now),
        }),
      };
    },
  };
}
