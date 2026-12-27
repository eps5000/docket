import { mkdirSync, mkdtempSync, rmSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { listNotices } from '../../src/domain/notices/service.js';
import type { UsageSyncBody } from '@docket/shared';
import { rule } from '../../src/domain/notices/rule.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { addProject, startDomain } from '../us1-helpers.js';

const helper = (name: string) =>
  import(
    /* @vite-ignore */ new URL(
      '../../../tools/docket-sync/sources/' + name + '.mjs',
      import.meta.url,
    ).href
  );
const usage = await helper('usage');
const { createDocket } = await helper('../lib/docket');
const { createRunner } = await helper('../lib/runner');
const { openStore } = await helper('../lib/store');
const { registry } = await helper('usage-outside');
const cwd = '/home/figment/orchard/plum';
const workspaces = [
  ...Array.from({ length: 675 }, (_, i) => 'C:/orchard/tree-' + i),
  cwd,
  ...Array.from({ length: 27 }, (_, i) => '/workspaces/grove-' + i),
];

it('finishes reading mixed registrations and checks notices after a full coverage window', async ({
  onTestFinished,
}) => {
  const d = startDomain({ seed: false });
  addProject(d, 'FR');
  onTestFinished(() => d.cleanup());
  d.write(OWNER_ACTOR, (w, s) =>
    s.usage.setSettings(w, {
      enabled: true,
      coordinator_folders: workspaces.map((path) => ({ project: 'FR', path })),
    }),
  );
  const temp = mkdtempSync(join(tmpdir(), 'orchard-'));
  onTestFinished(() => rmSync(temp, { recursive: true, force: true }));
  const roots = { claude: join(temp, 'claude'), codex: join(temp, 'codex') };
  for (const dir of Object.values(roots)) mkdirSync(dir);
  const observe = () =>
    appendFileSync(
      join(roots.claude, 'fruit.jsonl'),
      JSON.stringify({
        type: 'assistant',
        timestamp: d.clock.now().toISOString(),
        cwd,
        sessionId: 'plum-secret',
        message: {
          id: 'fruit-secret-' + d.clock.now().getTime(),
          usage: { input_tokens: 10, output_tokens: 2 },
        },
      }) + '\n',
    );
  const log = vi.fn();
  const posts: UsageSyncBody[] = [];
  const docket = createDocket({
    baseUrl: 'http://fixture.invalid',
    fetchImpl: (url: string, init: RequestInit) => {
      if (init.body) posts.push(JSON.parse(String(init.body)));
      return d.server.request(new URL(url).pathname, init);
    },
  });
  const runner = createRunner({
    docket,
    log,
    store: openStore(join(temp, 'state')),
    now: () => d.clock.now().getTime(),
    sources: [
      {
        ...usage,
        collect: (ctx: unknown) =>
          usage.collect(ctx, {
            roots,
            now: d.clock.now().getTime(),
            orcaReply: { ok: true, result: { truncated: false, worktrees: [] } },
          }),
      },
    ],
  });
  const health = () => listNotices(d.read(OWNER_ACTOR), { scope: 'all', limit: 50 }).health;
  const { settings } = await docket.readSource('usage');
  expect(settings.workspaces).toHaveLength(703);
  expect(settings.session_check).toBeNull();
  expect(registry(settings.workspaces).ambiguous).toBe(false);
  for (let elapsed = 0; elapsed <= rule.span + rule.quarter; elapsed += usage.intervalMs) {
    if (elapsed) d.clock.advance(usage.intervalMs);
    if (elapsed % rule.quarter === 0) observe();
    expect(await runner.once()).toEqual({ usage: 'ran' });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const pass = posts.at(-1)!;
    expect(pass.run).toMatchObject({ coverage_complete: true, backlog_files: 0 });
    expect(pass.inventory).toMatchObject({ attempt: posts.length });
    if (!elapsed) {
      expect(health().state).toBe('unknown');
      expect(pass).toMatchObject({ records: [], outside_totals: [{ responses: 1, output: 2 }] });
    }
  }
  expect(JSON.stringify([posts, log.mock.calls])).not.toMatch(/plum|fruit|orchard/);
  expect(log).not.toHaveBeenCalledWith('usage_registration_ambiguous', {});
  expect(health().checked_at).not.toBeNull();
  expect(health().state).toBe('learn');
});

it('requires a later attempt against the current registration and inventory snapshot', ({
  onTestFinished,
}) => {
  const d = startDomain({ seed: false });
  onTestFinished(() => d.cleanup());
  addProject(d, 'FR');
  const configure = (paths: string[]) =>
    d.write(OWNER_ACTOR, (w, s) =>
      s.usage.setSettings(w, {
        enabled: true,
        coordinator_folders: paths.map((path) => ({ project: 'FR', path })),
      }),
    );
  configure([]);
  const snapshot = () => d.services.usage.syncConfig(d.read()).settings.inventory!;
  const next = (generation = 'a') => ({
    basis: snapshot().basis,
    attempt: snapshot().floor + 1,
    generation: generation.repeat(64),
  });
  const post = (
    inventory?: UsageSyncBody['inventory'],
    change: Partial<UsageSyncBody['run']> = {},
  ) => {
    d.services.usage.ingest(d.read(), {
      records: [],
      outside_totals: [],
      inventory,
      run: { ok: true, interval_ms: 300000, coverage_complete: true, backlog_files: 0, ...change },
    });
    return d.row<{ state: string }>(
      "SELECT json_extract(value,'$.state') AS state FROM settings WHERE key='usage_helper_pass'",
    ).state;
  };
  const beforeGap = next();
  expect(post()).toBe('partial');
  expect(post(beforeGap)).toBe('partial');
  for (const failure of [
    { ok: false },
    { partial: true },
    { coverage_complete: false },
    { backlog_files: 1 },
  ]) {
    const failed = next();
    expect(post(failed, failure)).not.toBe('complete');
    expect(post(failed)).toBe('partial');
    expect(snapshot().floor).toBe(failed.attempt);
  }
  const stale = next();
  configure([cwd]);
  expect(post(stale)).toBe('partial');
  const first = next('b');
  const later = { ...first, attempt: first.attempt + 1 };
  expect(post(later)).toBe('complete');
  expect(post(first)).toBe('partial');
  expect(post({ ...first, basis: snapshot().basis })).toBe('partial');
  expect(post({ ...stale, attempt: later.attempt + 1 })).toBe('partial');
  expect(snapshot().floor).toBe(later.attempt);
  expect(post(next('b'))).toBe('complete');
});

const repo = '11111111-1111-1111-1111-111111111111';
const child = 'C:/orchard/dkt-7-review';
const tree = { id: repo + '::' + child, path: child, branch: null };
it.each([
  ['conflicting embedded root', { worktrees: [{ ...tree, id: repo + '::C:/grove' }] }],
  ['invalid repository', { worktrees: [{ ...tree, id: 'invalid' }] }],
  [
    'over-limit path',
    { worktrees: [{ ...tree, path: child.repeat(30), id: repo + '::' + child.repeat(30) }] },
  ],
  ['invalid branch', { worktrees: [{ ...tree, branch: 42 }] }],
  ['malformed list', { worktrees: {} }],
  ['truncated list', { worktrees: [], truncated: true }],
  ['omitted host', { worktrees: [], hostScope: { omittedHostIds: ['orchard'] } }],
  ['over-limit list', { worktrees: Array(5001).fill(tree) }],
] as const)('blocks coverage for an Orca %s', (_, result) => {
  const known = registry([child, cwd], {
    reply: { ok: true, result: { truncated: false, ...result } },
  });
  expect(known.ambiguous).toBe(true);
  expect(known.worktrees).toEqual([]);
});
