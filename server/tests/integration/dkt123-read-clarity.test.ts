import { itemActivityPageResponse, itemDetailResponse, workflowSchema } from '@docket/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadSampleSeed } from '../../src/db/seed/loader.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { syncBundledFiles } from '../../src/jobs/bundled.js';
import { createTestServer, type TestServer } from './harness.js';

let s: TestServer;

beforeEach(() => {
  s = createTestServer();
  loadSampleSeed(s.runtime.db, { now: s.clock.now(), docsDir: s.runtime.config.paths.docs });
  syncBundledFiles(s.runtime);
});
afterEach(async () => s.cleanup());

const read = async (path: string) => {
  const response = await s.request(path);
  expect(response.status).toBe(200);
  return response.json();
};

describe('DKT-123 read clarity', () => {
  it('reaches activity entry 201 in stable newest-first order while the first page stays usable', async () => {
    const insert = s.runtime.db.sqlite.prepare(
      `INSERT INTO events (at, actor_kind, project_key, item_id, type, summary, data, mutation_id)
       VALUES (?, 'agent', 'RCP', 'RCP-14', 'note.added', ?, '{}', ?)`,
    );
    for (let i = 1; i <= 220; i++)
      insert.run(s.clock.now().toISOString(), `history ${i}`, `history-${i}`);

    const first = itemDetailResponse.parse(await read('/api/items/RCP-14'));
    expect(first.activity).toHaveLength(200);
    expect(first.activity[0]?.summary).toBe('history 220');
    expect(first.activity[199]?.summary).toBe('history 21');

    // New events must not shift an already opened older page.
    insert.run(s.clock.now().toISOString(), 'history 221', 'history-221');
    const older = itemActivityPageResponse.parse(
      await read(`/api/items/RCP-14/activity?cursor=${first.activity[199]!.cursor}&limit=10`),
    );
    expect(older.activity.map((row) => row.summary)).toEqual(
      Array.from({ length: 10 }, (_, index) => `history ${20 - index}`),
    );
    expect(older.next_cursor).toBe(older.activity[9]?.cursor);
    const last = itemActivityPageResponse.parse(
      await read(`/api/items/RCP-14/activity?cursor=${older.next_cursor}&limit=20`),
    );
    expect(last.activity.some((row) => row.summary === 'history 1')).toBe(true);
    expect(last.next_cursor).toBeNull();

    const bad = await s.request('/api/items/RCP-14/activity?cursor=not-a-sequence');
    expect(bad.status).toBe(400);
    const missing = await s.request('/api/items/RCP-9999/activity');
    expect(missing.status).toBe(404);
  });

  it('names current default and each historical project basis separately', async () => {
    s.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
      s.runtime.services.agentFiles.putWorkflow(w, {
        key: 'RCP',
        content_md: '# Workflow (Docket default 1.0)\n\nProject notes.',
        expected_version: 0,
      }),
    );
    s.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
      s.runtime.services.agentFiles.put(w, {
        key: 'template:workflow',
        layer: 'service',
        content: '# Workflow (Docket default 1.1)\n\nNew default.',
        expected_version: 0,
      }),
    );

    const workflow = workflowSchema.parse(await read('/api/projects/RCP/workflow'));
    expect(workflow.default_version).toBe('Docket default 1.1');
    expect(workflow.current_default_version).toBe('Docket default 1.1');
    expect(workflow.versions[0]?.default_version).toBe('Docket default 1.0');
    expect(workflow.versions[0]?.based_on_version).toBe('Docket default 1.0');
  });
});
