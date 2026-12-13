import { afterEach, beforeEach, expect, it } from 'vitest';
import { loadSampleSeed } from '../../src/db/seed/loader.js';
import { planningDocumentLinks } from '../../src/domain/planning-document-links.js';
import { createTestServer, type TestServer } from './harness.js';

let server: TestServer;
let epicId: string;

beforeEach(() => {
  server = createTestServer();
  loadSampleSeed(server.runtime.db, {
    now: server.clock.now(),
    docsDir: server.runtime.config.paths.docs,
  });
  epicId = (
    server.runtime.db.sqlite.prepare("SELECT id FROM items WHERE type = 'Epic' LIMIT 1").get() as {
      id: string;
    }
  ).id;
});

afterEach(async () => server.cleanup());

function addDocument(name: string, versionIds: string[]) {
  const db = server.runtime.db.sqlite;
  const project = (
    db.prepare('SELECT project_key FROM items WHERE id = ?').get(epicId) as {
      project_key: string;
    }
  ).project_key;
  const id = `doc_${name.replace(/\W/g, '')}`;
  db.prepare(
    "INSERT INTO documents (id, project_key, item_id, name, kind, created_at, updated_at) VALUES (?, ?, ?, ?, 'planning', ?, ?)",
  ).run(
    id,
    project,
    epicId,
    name,
    server.clock.now().toISOString(),
    server.clock.now().toISOString(),
  );
  versionIds.forEach((versionId, index) => {
    db.prepare(
      'INSERT INTO document_versions (id, document_id, version_no, mime, size, sha256, path, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      versionId,
      id,
      index + 1,
      'text/markdown',
      1,
      'a'.repeat(64),
      `${id}/v${index + 1}/${name}`,
      'test',
      server.clock.now().toISOString(),
      server.clock.now().toISOString(),
    );
  });
}

function addQuestion(id: string, form: object | null = null, itemId = epicId) {
  server.runtime.db.sqlite
    .prepare(
      'INSERT INTO questions (id, item_id, text, asked_by, form, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      id,
      itemId,
      'Review these documents?',
      'test',
      form ? JSON.stringify(form) : null,
      server.clock.now().toISOString(),
      server.clock.now().toISOString(),
    );
}

it('pins the exact planning-set versions even when newer documents exist', () => {
  addDocument('prototype.html', ['dv_proto1', 'dv_proto2']);
  addDocument('spec.md', ['dv_spec1', 'dv_spec2']);
  addDocument('plan.md', ['dv_plan1', 'dv_plan2']);
  addQuestion('q_pinned', {
    form: {
      kind: 'approve_planning_set',
      documents: [
        { name: 'plan.md', document_version_id: 'dv_plan1' },
        { name: 'spec.md', document_version_id: 'dv_spec1' },
        { name: 'prototype.html', document_version_id: 'dv_proto1' },
      ],
    },
  });
  expect(
    planningDocumentLinks(server.runtime.db, [{ itemId: epicId, questionId: 'q_pinned' }]).get(
      'q_pinned',
    ),
  ).toEqual([
    { name: 'prototype.html', document_version_id: 'dv_proto1', role: 'prototype' },
    { name: 'spec.md', document_version_id: 'dv_spec1', role: 'spec' },
    { name: 'plan.md', document_version_id: 'dv_plan1', role: 'plan' },
  ]);
});

it('shows at most four newest planning documents, prototype first, and no empty links', () => {
  addDocument('plan.md', ['dv_plan1', 'dv_plan2']);
  addDocument('notes.md', ['dv_notes1']);
  addDocument('spec.md', ['dv_spec1', 'dv_spec2']);
  addDocument('prototype-b.html', ['dv_protob1']);
  addDocument('prototype-a.html', ['dv_protoa1']);
  addQuestion('q_latest');
  const links = planningDocumentLinks(server.runtime.db, [
    { itemId: epicId, questionId: 'q_latest' },
  ]).get('q_latest');
  expect(links?.map((link) => [link.name, link.document_version_id, link.role])).toEqual([
    ['prototype-a.html', 'dv_protoa1', 'prototype'],
    ['prototype-b.html', 'dv_protob1', 'prototype'],
    ['spec.md', 'dv_spec2', 'spec'],
    ['plan.md', 'dv_plan2', 'plan'],
  ]);
  expect(links).toHaveLength(4);
});

it('returns no link line for an epic without planning documents or a ticket question', () => {
  server.runtime.db.sqlite.prepare('DELETE FROM documents WHERE item_id = ?').run(epicId);
  addQuestion('q_empty');
  const ticket = server.runtime.db.sqlite
    .prepare(
      "SELECT i.id FROM items i LEFT JOIN questions q ON q.item_id = i.id WHERE i.type != 'Epic' AND q.id IS NULL LIMIT 1",
    )
    .get() as { id: string };
  addQuestion('q_ticket', null, ticket.id);
  const links = planningDocumentLinks(server.runtime.db, [
    { itemId: epicId, questionId: 'q_empty' },
    { itemId: ticket.id, questionId: 'q_ticket' },
  ]);
  expect(links.has('q_empty')).toBe(false);
  expect(links.has('q_ticket')).toBe(false);
});
