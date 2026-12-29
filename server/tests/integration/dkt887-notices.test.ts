import { setImmediate as drain } from 'node:timers/promises';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { scheduleNotices } from '../../src/domain/notices/service.js';
import { startDomain, type Domain, minutes } from '../us1-helpers.js';

let d: Domain;
function set(key: string, value: unknown) {
  const now = d.clock.now().toISOString();
  d.sql
    .prepare('INSERT OR REPLACE INTO settings(key,value,created_at,updated_at) VALUES(?,?,?,?)')
    .run(key, JSON.stringify(value), now, now);
}
beforeEach(() => {
  d = startDomain();
  set('usage_source', { enabled: true });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await d.cleanup();
});

function queue(attempt: number, lines = 1) {
  const at = d.clock.now().toISOString();
  set('usage_helper_seen_at', at);
  set('usage_helper_pass', {
    at,
    inventory_attempt: attempt,
    state: 'complete',
    coverage_start_at: at,
    backlog_files: 0,
    provider_scan: [
      { client: 'codex', logs_grew: 1, usage_lines: lines },
      { client: 'claude-code', logs_grew: 1, usage_lines: 22 },
    ],
  });
  scheduleNotices(d.read());
  return at;
}
function progress() {
  const row = d.sql
    .prepare("SELECT value FROM settings WHERE key='usage_notice_progress'")
    .pluck()
    .get();
  return typeof row === 'string' ? JSON.parse(row) : undefined;
}

it('records a rolled-back evaluation without leaking SQLite details and retries on the next pass', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  d.sql
    .exec(`CREATE TRIGGER fail_progress BEFORE INSERT ON settings WHEN NEW.key='usage_notice_progress'
    BEGIN SELECT RAISE(ABORT, 'private detail'); END`);
  const at = queue(1);
  await drain();
  expect(progress()).toBeUndefined();
  expect(warn).toHaveBeenCalledWith('usage_notice', {
    reason: 'evaluation_failed',
    at,
    attempt: 1,
  });
  d.sql.exec('DROP TRIGGER fail_progress');
  d.clock.advance(minutes(5));
  const next = queue(2);
  await drain();
  expect(progress().seen).toBe(next);
});

it('records the superseded pass and evaluates its replacement', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const at = queue(1);
  d.clock.advance(minutes(5));
  const next = queue(2);
  await drain();
  expect(progress().seen).toBe(next);
  expect(warn).toHaveBeenCalledWith('usage_notice', { reason: 'superseded', at, attempt: 1 });
});

it('advances every five minutes without a gap', async () => {
  for (let i = 1; i <= 5; i++) {
    const at = queue(i);
    await drain();
    expect(progress()).toMatchObject({ seen: at, gaps: [] });
    d.clock.advance(minutes(5));
  }
});

it.each(['unreadable', 'stale'])(
  'retains the %s cause even with identical closed endpoints',
  async (cause) => {
    const start = queue(1, cause === 'unreadable' ? 0 : 1);
    await drain();
    if (cause === 'unreadable') {
      expect(progress().gaps).toMatchObject([{ start, end: null }]);
      for (let i = 2; i <= 4; i++) {
        d.clock.advance(minutes(5));
        const at = queue(i, 0);
        await drain();
        expect(progress().seen).toBe(at);
      }
      d.clock.advance(minutes(5));
    } else d.clock.advance(minutes(20));
    const end = queue(5);
    await drain();
    expect(progress()).toMatchObject({ seen: end, gaps: [{ start, end, cause }] });
  },
);
