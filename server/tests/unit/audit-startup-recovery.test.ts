import Database from 'better-sqlite3';
import { afterEach, expect, it, vi } from 'vitest';

const modules = [
  '@hono/node-server',
  '../../src/app.js',
  '../../src/runtime.js',
  '../../src/domain/contracts.js',
  '../../src/jobs/backup.js',
  '../../src/jobs/bundled.js',
  '../../src/jobs/startup.js',
  '../../src/jobs/sweeper.js',
];

afterEach(() => {
  for (const module of modules) vi.doUnmock(module);
  vi.resetModules();
});

it('releases a failed-startup audit cutover only after the nightly backup restores cleanly', async () => {
  vi.resetModules();
  const sqlite = new Database(':memory:');
  sqlite.exec(
    'CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT); CREATE TABLE events (seq INTEGER PRIMARY KEY, type TEXT, data TEXT)',
  );
  const logs: string[] = [];
  const saved = { archive_path: 'nightly.tar.gz' };
  const runNow = vi.fn(async () => saved);
  const restore = vi.fn(async () => ({ archive_sha256: 'a'.repeat(64) }));
  let nightly: (() => Promise<unknown>) | undefined;
  const runtime = {
    db: { sqlite },
    config: { seed: 'none', port: 7420, paths: { docs: 'docs' } },
    clock: () => new Date('2026-12-02T00:00:00Z'),
    log: (line: string) => logs.push(line),
    services: { backup: { runNow } },
    close: vi.fn(async () => {}),
  };
  const termBefore = new Set(process.listeners('SIGTERM'));
  const intBefore = new Set(process.listeners('SIGINT'));
  vi.doMock('../../src/runtime.js', () => ({ createRuntime: () => runtime }));
  vi.doMock('../../src/domain/contracts.js', () => ({ readContext: () => ({}) }));
  vi.doMock('../../src/app.js', () => ({ createApp: () => ({ fetch: vi.fn() }) }));
  vi.doMock('@hono/node-server', () => ({ serve: () => ({ close: vi.fn() }) }));
  vi.doMock('../../src/jobs/backup.js', async (original) => ({
    ...(await original<typeof import('../../src/jobs/backup.js')>()),
    runBackup: vi.fn(async () => {
      throw new Error('startup disk full');
    }),
    verifyIsolatedRestore: restore,
    holdServerLock: () => ({ stop: vi.fn() }),
    startBackupJob: (opts: { backup: () => Promise<unknown> }) => {
      nightly = opts.backup;
      return { stop: vi.fn() };
    },
  }));
  vi.doMock('../../src/jobs/bundled.js', () => ({ syncBundledFiles: () => ({ added: [] }) }));
  vi.doMock('../../src/jobs/startup.js', () => ({
    startupHousekeeping: async () => ({
      staged: 0,
      removed: [],
      switches: [],
      reconciliations: [],
    }),
  }));
  const worker = () => ({ stop: vi.fn() });
  vi.doMock('../../src/jobs/sweeper.js', () => ({
    restartSweep: () => ({ kept: [], ended: [], unparked: [] }),
    classifyLegacyOverlapsOnce: vi.fn(),
    startSweeper: worker,
    startDriftCheck: worker,
    startRadar: worker,
    startRunActivity: worker,
  }));
  try {
    await import('../../src/index.js');
    const { isAuditCutoverBlocked } = await import('../../src/domain/audit-evidence-lifecycle.js');
    expect(isAuditCutoverBlocked(sqlite)).toBe(true);
    expect(logs).toContain('Orca audit cutover held: startup disk full');
    expect(nightly).toBeTypeOf('function');
    expect(await nightly!()).toBe(saved);
    expect(runNow).toHaveBeenCalledOnce();
    expect(restore).toHaveBeenCalledWith(runtime.config, saved.archive_path);
    expect(isAuditCutoverBlocked(sqlite)).toBe(false);
    expect(logs.some((line) => line.includes('cutover released after nightly backup'))).toBe(true);
  } finally {
    for (const listener of process.listeners('SIGTERM'))
      if (!termBefore.has(listener)) process.removeListener('SIGTERM', listener);
    for (const listener of process.listeners('SIGINT'))
      if (!intBefore.has(listener)) process.removeListener('SIGINT', listener);
    sqlite.close();
  }
});
