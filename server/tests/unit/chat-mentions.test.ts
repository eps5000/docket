import { afterEach, beforeEach, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { receiveMentionFiles, safeMentionFile } from '../../src/domain/chat-mentions.js';
import { addProject, startDomain, type Domain } from '../us1-helpers.js';
import { OWNER_ACTOR, SYSTEM_ACTOR } from '../../src/domain/write.js';

let d: Domain;
beforeEach(() => {
  d = startDomain({ seed: false });
  addProject(d, 'TST');
  addProject(d, 'OTH');
});
afterEach(() => d.cleanup());

it('never suggests tracked names that can hold credentials', () => {
  for (const path of [
    '.env',
    '.env.local',
    'apps/web/.env.production',
    'private/server.pem',
    'tls.key',
    'certs/client.pfx',
    'certs/client.p12',
    'keys/id_rsa',
    'keys/id_rsa.pub',
    'keys/id_ed25519',
    'config/credentials.json',
    'secrets-prod.yaml',
    '.npmrc',
    '.pypirc',
    '.netrc',
    '.git-credentials',
    'service-account.json',
    'my_private_key.txt',
    'src/key.ts',
    'config/passwords.txt',
    'docs/tokens.json',
  ])
    expect(safeMentionFile(path), path).toBe(false);
  for (const path of ['README.md', 'docs/.environment.md', 'src/keyboard.ts'])
    expect(safeMentionFile(path), path).toBe(true);
});

it('suggests only the current project and sends identifiers without document or file contents', () => {
  const ours = d.write(OWNER_ACTOR, (w, s) =>
    s.items.create(w, {
      project: 'TST',
      type: 'Implementation',
      title: 'Our ticket',
      priority: 2,
      status: 'planning',
    }),
  );
  const foreign = d.write(OWNER_ACTOR, (w, s) =>
    s.items.create(w, {
      project: 'OTH',
      type: 'Implementation',
      title: 'Foreign ticket',
      priority: 2,
      status: 'planning',
    }),
  );
  const first = d.write(OWNER_ACTOR, (w, s) => s.chats.send(w, 'ch_a_TST', 'Start chat', 0));
  const now = d.clock.now().toISOString();
  d.sql
    .prepare(
      "INSERT INTO chat_mention_catalogs (chat_id,active_json,active_snapshot,updated_at) VALUES ('ch_a_TST', ?, 'snapshot', ?)",
    )
    .run(JSON.stringify(['README.md', 'docs/UI_SPEC.md', '.env', '../outside.txt']), now);
  d.sql
    .prepare(
      "INSERT INTO documents (id,project_key,item_id,name,kind,created_at,updated_at) VALUES ('doc_ours','TST',?,'spec.md','other',?,?),('doc_foreign','OTH',?,'secret.md','other',?,?)",
    )
    .run(ours.id, now, now, foreign.id, now, now);
  d.sql
    .prepare(
      "INSERT INTO document_versions (id,document_id,version_no,mime,size,sha256,path,created_by,created_at,updated_at) VALUES ('dv_ours','doc_ours',1,'text/markdown',14,'hash','TST/doc_ours/v1/spec.md','test',?,?),('dv_foreign','doc_foreign',1,'text/markdown',20,'hash','OTH/doc_foreign/v1/secret.md','test',?,?)",
    )
    .run(now, now, now, now);

  const suggestions = d.services.chats.mentions(d.read(OWNER_ACTOR), 'ch_a_TST');
  expect(suggestions.files.map((file) => file.id)).toEqual(['README.md', 'docs/UI_SPEC.md']);
  expect(suggestions.tickets.map((ticket) => ticket.id)).toContain(ours.id);
  expect(suggestions.tickets.map((ticket) => ticket.id)).not.toContain(foreign.id);
  expect(suggestions.documents.map((document) => document.id)).toEqual(['dv_ours']);
  expect(() =>
    d.write(OWNER_ACTOR, (w, s) =>
      s.chats.send(w, 'ch_a_TST', '@foreign', first.chat.version, {
        mentions: [{ kind: 'ticket', id: foreign.id }],
      }),
    ),
  ).toThrow();
  const sent = d.write(OWNER_ACTOR, (w, s) =>
    s.chats.send(w, 'ch_a_TST', '@docs/UI_SPEC.md @spec.md', first.chat.version, {
      mentions: [
        { kind: 'file', id: 'docs/UI_SPEC.md' },
        { kind: 'document', id: 'dv_ours' },
      ],
    }),
  );
  expect(JSON.parse(sent.message.ref_json!)).toEqual([
    { kind: 'file', id: 'docs/UI_SPEC.md' },
    { kind: 'document', id: 'dv_ours' },
  ]);
  expect(sent.message.body).not.toContain('hash');
  expect(sent.message.body).not.toContain('doc_ours');
});

it('offers and accepts a project file in a new chat before its first turn', () => {
  const epic = d.write(OWNER_ACTOR, (w, s) =>
    s.items.create(w, {
      project: 'TST',
      type: 'Epic',
      title: 'Earlier chat',
      priority: 2,
      status: 'planning',
    }),
  );
  const earlierChat = `ch_e_${epic.id}`;
  d.write(OWNER_ACTOR, (w, s) => s.chats.send(w, earlierChat, 'Start chat', 0));
  d.sql
    .prepare(
      'INSERT INTO chat_mention_catalogs (chat_id,active_json,active_snapshot,updated_at) VALUES (?, ?, ?, ?)',
    )
    .run(
      earlierChat,
      JSON.stringify(['README.md']),
      'complete-snapshot',
      d.clock.now().toISOString(),
    );

  const suggestions = d.services.chats.mentions(d.read(OWNER_ACTOR), 'ch_a_TST', 'README');
  expect(suggestions.code_folder).toBe(true);
  expect(suggestions.files.map((file) => file.id)).toEqual(['README.md']);
  const sent = d.write(OWNER_ACTOR, (w, s) =>
    s.chats.send(w, 'ch_a_TST', 'Read @README.md', 0, {
      mentions: [{ kind: 'file', id: 'README.md' }],
    }),
  );
  expect(JSON.parse(sent.message.ref_json!)).toEqual([{ kind: 'file', id: 'README.md' }]);
});

it('keeps Files absent when no chat in the project has a complete file list', () => {
  d.write(OWNER_ACTOR, (w, s) => s.chats.send(w, 'ch_a_OTH', 'Start chat', 0));
  d.sql
    .prepare(
      "INSERT INTO chat_mention_catalogs (chat_id,active_json,active_snapshot,updated_at) VALUES ('ch_a_OTH', ?, 'complete', ?)",
    )
    .run(JSON.stringify(['README.md']), d.clock.now().toISOString());
  const epic = d.write(OWNER_ACTOR, (w, s) =>
    s.items.create(w, {
      project: 'TST',
      type: 'Epic',
      title: 'Pending file scan',
      priority: 2,
      status: 'planning',
    }),
  );
  const earlierChat = `ch_e_${epic.id}`;
  d.write(OWNER_ACTOR, (w, s) => s.chats.send(w, earlierChat, 'Start chat', 0));
  const now = d.clock.now().toISOString();
  d.sql
    .prepare(
      'INSERT INTO chat_mention_catalogs (chat_id,active_json,active_snapshot,pending_json,pending_snapshot,updated_at) VALUES (?, ?, NULL, ?, ?, ?)',
    )
    .run(earlierChat, '[]', JSON.stringify(['README.md']), 'pending', now);

  const suggestions = d.services.chats.mentions(d.read(OWNER_ACTOR), 'ch_a_TST', 'README');
  expect(suggestions.code_folder).toBe(false);
  expect(suggestions.files).toEqual([]);
});

it('uses the newest complete project list until the chat publishes its own', () => {
  for (const [title, file, updatedAt] of [
    ['Old chat', 'old.md', '2026-01-01T00:00:00.000Z'],
    ['New chat', 'new.md', '2026-01-02T00:00:00.000Z'],
  ] as const) {
    const epic = d.write(OWNER_ACTOR, (w, s) =>
      s.items.create(w, { project: 'TST', type: 'Epic', title, priority: 2, status: 'planning' }),
    );
    const chatId = `ch_e_${epic.id}`;
    d.write(OWNER_ACTOR, (w, s) => s.chats.send(w, chatId, 'Start chat', 0));
    d.sql
      .prepare(
        'INSERT INTO chat_mention_catalogs (chat_id,active_json,active_snapshot,updated_at) VALUES (?, ?, ?, ?)',
      )
      .run(chatId, JSON.stringify([file]), title, updatedAt);
  }
  const readFiles = () =>
    d.services.chats.mentions(d.read(OWNER_ACTOR), 'ch_a_TST').files.map((file) => file.id);
  expect(readFiles()).toEqual(['new.md']);
  d.write(OWNER_ACTOR, (w, s) => s.chats.send(w, 'ch_a_TST', 'Start chat', 0));
  d.sql
    .prepare(
      "INSERT INTO chat_mention_catalogs (chat_id,active_json,active_snapshot,updated_at) VALUES ('ch_a_TST', ?, 'own', ?)",
    )
    .run(JSON.stringify(['own.md']), '2025-01-01T00:00:00.000Z');
  expect(readFiles()).toEqual(['own.md']);
});

it('activates only a complete lease-bound tracked-name snapshot and drops denied names', () => {
  const first = d.write(OWNER_ACTOR, (w, s) => s.chats.send(w, 'ch_a_TST', 'Start chat', 0));
  const token = 'a'.repeat(64);
  d.sql
    .prepare(
      "UPDATE chat_turns SET state='running', lease_token_hash=?, lease_until='2099-01-01T00:00:00.000Z' WHERE id=?",
    )
    .run(createHash('sha256').update(token).digest('hex'), first.turn.id);
  const snapshot_id = '7075ad6d-f5e5-4f71-9d0a-439b244152d1';
  const chunk = (chunk_index: number, paths: string[], complete: boolean, lease = token) =>
    d.write(SYSTEM_ACTOR, (w) =>
      receiveMentionFiles(w, first.turn.id, lease, { snapshot_id, chunk_index, paths, complete }),
    );
  chunk(0, ['README.md', '.env', 'id_ed25519', '../outside.txt'], false);
  expect(d.services.chats.mentions(d.read(OWNER_ACTOR), 'ch_a_TST').code_folder).toBe(false);
  expect(() => chunk(1, ['docs/UI_SPEC.md'], true, 'b'.repeat(64))).toThrow();
  chunk(1, ['docs/UI_SPEC.md'], true);
  expect(
    d.services.chats.mentions(d.read(OWNER_ACTOR), 'ch_a_TST').files.map((file) => file.id),
  ).toEqual(['README.md', 'docs/UI_SPEC.md']);
  expect(chunk(1, ['docs/UI_SPEC.md'], true)).toEqual({ accepted: true, complete: true });
});

it('rejects absolute, parent-traversing and ambiguous paths', () => {
  for (const path of [
    '../secret.txt',
    'docs/../../secret.txt',
    '/etc/passwd',
    'C:/secret.txt',
    'docs\\file.ts',
    'docs//file.ts',
  ])
    expect(safeMentionFile(path), path).toBe(false);
});
