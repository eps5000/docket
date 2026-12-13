import { performance } from 'node:perf_hooks';
import { afterAll, describe, expect, it } from 'vitest';
import { OWNER_ACTOR, SYSTEM_ACTOR } from '../../src/domain/write.js';
import { createTestServer } from './harness.js';

describe('DKT-507 Agent files first request at canonical project scale', () => {
  const server = createTestServer();

  afterAll(() => server.cleanup());

  it('bounds first-request database work for 20 projects and returns customization metadata', async () => {
    const db = server.runtime.db.sqlite;
    const now = server.clock.now().toISOString();
    const insertProject = db.prepare(
      `INSERT INTO projects (id, key, name, short_name, color, next_seq, default_satisfied_when, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, '#3b5bdb', 1, 'done', 1, ?, ?)`,
    );
    const keys = Array.from({ length: 20 }, (_, i) => `Q${String.fromCharCode(65 + i)}X`);
    for (const key of keys) insertProject.run(`prj_${key}`, key, key, key, now, now);
    server.runtime.write.run({ actor: SYSTEM_ACTOR, operation: 'test_bundle', args: {} }, (w) =>
      server.runtime.services.agentFiles.syncBundled(w, {
        files: Array.from({ length: 32 }, (_, i) => ({
          key: `skill:perf-${i}`,
          content: `# Skill ${i}\n${'Guide. '.repeat(100)}`,
        })),
      }),
    );
    for (const project of keys) {
      server.runtime.write.run(
        { actor: OWNER_ACTOR, operation: 'test_copy', args: { project } },
        (w) =>
          server.runtime.services.agentFiles.put(w, {
            key: 'skill:perf-0',
            layer: 'project',
            project,
            content: `# ${project} copy`,
            expected_version: 0,
          }),
      );
    }

    const prepare = db.prepare.bind(db);
    let agentFileQueries = 0;
    Object.defineProperty(db, 'prepare', {
      configurable: true,
      value: (sql: string) => {
        if (/\b(?:agent_files|agent_file_versions)\b/.test(sql)) agentFileQueries++;
        return prepare(sql);
      },
    });
    const started = performance.now();
    let response: Awaited<ReturnType<typeof server.request>>;
    try {
      response = await server.request('/api/agent-files');
    } finally {
      Reflect.deleteProperty(db, 'prepare');
    }
    const body = (await response.json()) as {
      files: { key: string }[];
      customized_in?: Record<string, string[]>;
    };
    const elapsed = performance.now() - started;
    expect(response.status).toBe(200);
    // The old list prepared a layer/version query per file even on the all-projects route.
    // Two list reads are expected; four allows a bounded future metadata read.
    expect(agentFileQueries).toBeLessThanOrEqual(4);
    expect(elapsed).toBeLessThan(1_000);
    expect(body.files).toHaveLength(32);
    expect(body.customized_in?.['skill:perf-0']).toEqual(keys);

    const steady = performance.now();
    expect((await server.request('/api/agent-files')).status).toBe(200);
    const steadyMs = performance.now() - steady;
    expect(steadyMs).toBeLessThan(1_000);
    const scoped = performance.now();
    expect((await server.request('/api/agent-files?project=QAX')).status).toBe(200);
    const scopedMs = performance.now() - scoped;
    if (process.env.DKT507_PROFILE)
      console.info(
        `DKT-507 API ms: first=${elapsed.toFixed(1)} steady=${steadyMs.toFixed(1)} scoped=${scopedMs.toFixed(1)}`,
      );
  });
});
