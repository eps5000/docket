import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { observeTaskUsage } from '../../src/domain/usage.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { addProject, minutes, startDomain, type Domain } from '../us1-helpers.js';

const { collect } = await import(
  /* @vite-ignore */ pathToFileURL(
    join(process.cwd(), '..', 'tools', 'docket-sync', 'sources', 'usage.mjs'),
  ).href
);

const WORKSPACE = 'c:/work/dkt-282-task';
let d: Domain;

beforeEach(() => {
  d = startDomain({ seed: false });
  addProject(d, 'DKT');
});
afterEach(async () => {
  await d.cleanup();
});

function task(path: string | null = WORKSPACE) {
  const id = d.write(OWNER_ACTOR, (w, s) =>
    s.items.create(w, {
      project: 'DKT',
      type: 'Task',
      title: 'Task observation',
      priority: 2,
      status: 'planning',
    }),
  ).id;
  d.sql.prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(id);
  const run_id = d.write(d.agent('codex', { label: 'task-worker' }), (w, s) =>
    s.runs.claim(w, { id, agent_label: 'task-worker', ...(path ? { workspace: { path } } : {}) }),
  ).run_id;
  return { id, run_id };
}

const turnOn = () =>
  d.write(OWNER_ACTOR, (w, s) =>
    s.usage.setSettings(w, { enabled: true, coordinator_folders: [] }),
  );

function pass(coverage_complete = true) {
  d.services.usage.ingest(d.read(), {
    records: [],
    run: {
      ok: true,
      interval_ms: 300_000,
      coverage_complete,
      backlog_files: coverage_complete ? 0 : 1,
    },
  });
}

function turn(workspace = WORKSPACE, at = d.clock.now().toISOString()) {
  return {
    key: `codex:session:${at}:${workspace}`,
    client: 'codex' as const,
    session_id: 'session-1',
    at,
    workspace,
    model: 'gpt-6.2-sol',
    fresh_input: 120,
    cached_input: 300,
    cache_write: 0,
    cache_write_1h: 0,
    output: 40,
  };
}

const observe = (run_id: string) =>
  observeTaskUsage(d.read().db, { run_id, now: d.clock.now().toISOString() });

describe('attributed task observation', () => {
  it('returns cumulative counts, elapsed time, source age and measured collection lag', () => {
    const { run_id } = task();
    turnOn();
    pass(); // The source already covered this run before its first turn.
    d.clock.advance(minutes(2));
    const first = d.clock.now().toISOString();
    d.clock.advance(minutes(1));
    d.services.usage.ingest(d.read(), {
      records: [turn(WORKSPACE, first)],
      run: { ok: true, interval_ms: 300_000, coverage_complete: true, backlog_files: 0 },
    });
    d.clock.advance(minutes(1));
    const second = d.clock.now().toISOString();
    d.clock.advance(minutes(2));
    d.services.usage.ingest(d.read(), {
      records: [turn(WORKSPACE, second)],
      run: { ok: true, interval_ms: 300_000, coverage_complete: true, backlog_files: 0 },
    });
    const result = observe(run_id);
    expect(result).toMatchObject({
      status: 'complete',
      task_id: 'DKT-1',
      turns: 2,
      fresh_input: 240,
      cached_input: 600,
      output: 80,
      elapsed_ms: minutes(6),
      source_age_ms: 0,
    });
    expect(result.collection_lag_ms).toBeGreaterThanOrEqual(2 * minutes(1) - 2);
    expect(result.collection_lag_ms).toBeLessThanOrEqual(2 * minutes(1) + 2);
    expect(result.observed_at).toBe(d.clock.now().toISOString());
    expect(JSON.stringify(result)).not.toMatch(/prompt|conversation|workspace|session_id/);
  });

  it('distinguishes off, stale, incomplete and zero-turn from measured zero', () => {
    const { run_id } = task();
    expect(observe(run_id)).toMatchObject({ status: 'off', fresh_input: null, turns: null });
    turnOn();
    expect(observe(run_id)).toMatchObject({ status: 'incomplete', fresh_input: null });
    pass(false);
    expect(observe(run_id)).toMatchObject({ status: 'incomplete', fresh_input: null });
    pass();
    expect(observe(run_id)).toMatchObject({ status: 'zero_turn', fresh_input: null, turns: null });
    d.clock.advance(minutes(21));
    expect(observe(run_id)).toMatchObject({ status: 'stale', fresh_input: null });
  });

  it('reports unmatched when turns exist in the run workspace but cannot be attributed', () => {
    const { run_id } = task();
    const other = task(WORKSPACE);
    turnOn();
    pass();
    d.clock.advance(minutes(1));
    d.services.usage.ingest(d.read(), {
      records: [turn()],
      run: { ok: true, interval_ms: 300_000, coverage_complete: true, backlog_files: 0 },
    });
    expect(observe(run_id)).toMatchObject({ status: 'unmatched', fresh_input: null, turns: null });
    expect(observe(other.run_id)).toMatchObject({ status: 'unmatched', fresh_input: null });
  });

  it('keeps a counted turn unknown when source coverage began after the run', () => {
    const { run_id } = task();
    d.clock.advance(minutes(1));
    turnOn();
    d.clock.advance(minutes(1));
    d.services.usage.ingest(d.read(), {
      records: [turn()],
      run: { ok: true, interval_ms: 300_000, coverage_complete: true, backlog_files: 0 },
    });
    expect(observe(run_id)).toMatchObject({ status: 'incomplete', fresh_input: null, turns: null });
  });

  it('does not count turns before the run', () => {
    const { id, run_id } = task();
    turnOn();
    pass();
    const earlier = new Date(d.clock.now().getTime() - minutes(1)).toISOString();
    d.clock.advance(minutes(1));
    d.services.usage.ingest(d.read(), {
      records: [turn(WORKSPACE, earlier)],
      run: { ok: true, interval_ms: 300_000, coverage_complete: true, backlog_files: 0 },
    });
    expect(observe(run_id).status).toBe('zero_turn');
    expect(id).toBe('DKT-1');
  });
});
it('collects a bounded local session sample without retaining conversation content', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-usage-'));
  try {
    const claude = join(root, 'claude');
    mkdirSync(claude);
    const now = Date.now();
    const at = new Date(now - minutes(2)).toISOString();
    writeFileSync(
      join(claude, 'session.jsonl'),
      `${JSON.stringify({
        timestamp: at,
        sessionId: 'session-1',
        cwd: WORKSPACE,
        prompt: 'private conversation',
        message: {
          id: 'msg_1',
          model: 'claude-opus-5-5',
          content: 'private answer',
          usage: { input_tokens: 10, cache_read_input_tokens: 20, output_tokens: 3 },
        },
      })}\n`,
    );
    const result = await collect(
      { state: null, settings: { enabled: true, workspaces: [WORKSPACE] } },
      {
        roots: { codex: join(root, 'codex'), claude },
        now,
        limits: { maxBytes: 1024, maxMs: 1000, maxRecords: 10, maxFiles: 10 },
      },
    );
    expect(result).toMatchObject({
      sampled_at: new Date(now).toISOString(),
      max_collection_lag_ms: minutes(2),
      coverage_complete: true,
    });
    expect(result.records).toHaveLength(1);
    expect(result.records[0]).toMatchObject({ fresh_input: 10, cached_input: 20, output: 3 });
    expect(JSON.stringify(result)).not.toMatch(
      /private conversation|private answer|prompt|content/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
