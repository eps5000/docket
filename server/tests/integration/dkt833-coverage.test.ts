import {
  readFileSync,
  renameSync,
  truncateSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  appendFileSync,
} from 'node:fs';
import { open, opendir, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi, type TestContext } from 'vitest';
import { listNotices } from '../../src/domain/notices/service.js';
import {
  healthWords,
  overviewHealthWords,
  overviewNoticeWords,
  type UsageSyncBody,
} from '@docket/shared';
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

it('finishes reading mixed registrations and checks notices after a full coverage window', (ctx) =>
  fullWindow(ctx));
const damageCases = ['truncation', 'wrong version', 'broken sibling'] as const;
it.for(damageCases)('recovers notice coverage after %s', (damage, ctx) => fullWindow(ctx, damage));

it('F1 shows a source gap from the last verified pass after unread deletion (322137)', (ctx) =>
  fullWindow(ctx, 'deleted'));
async function fullWindow(
  { onTestFinished }: TestContext,
  damage?: (typeof damageCases)[number] | 'deleted',
) {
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
  // DKT-836. Sparse historical files exceed both the real cap and the entire
  // simulated notice window. Only the live file can supply the expected fact.
  for (let i = 0; i < 4; i++) {
    const old = join(roots.claude, 'old-' + i + '.jsonl');
    writeFileSync(old, '');
    truncateSync(old, 70 * 1024 * 1024);
    appendFileSync(old, '\n');
  }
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
  let failScan = false;
  let clock = 0;
  let listingMs = 0;
  const options = {
    docket,
    log,
    now: () => d.clock.now().getTime(),
    sources: [
      {
        ...usage,
        collect: async (ctx: unknown) => {
          const result = await usage.collect(ctx, {
            roots,
            limits: { maxBytes: 65536 },
            io: {
              open,
              stat,
              opendir(path: string) {
                if (path === roots.claude) clock += listingMs;
                return opendir(path);
              },
            },
            now: d.clock.now().getTime(),
            orcaReply: {
              ok: true,
              result: {
                truncated: false,
                worktrees: [],
                hostScope: { hostIds: ['local'], omittedHostIds: [] },
              },
            },
          });
          if (failScan) throw Error('scan_failed');
          return result;
        },
      },
    ],
  };
  const home = join(temp, 'state');
  const startRunner = () => createRunner({ ...options, store: openStore(home) });
  const runner = startRunner();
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
    expect(pass.inventory).toMatchObject({ attempt: elapsed / usage.intervalMs + 1 });
    expect(posts.at(-3)?.reservation).toEqual(pass.inventory);
    expect(posts.at(-2)).toMatchObject({
      inventory: pass.inventory,
      batch: { index: 0, total: 1 },
    });
    if (!elapsed) {
      expect(health().state).toBe('unknown');
      expect(posts.at(-2)).toMatchObject({
        records: [],
        outside_totals: [{ responses: 1, output: 2 }],
      });
    }
  }
  expect(JSON.stringify([posts, log.mock.calls])).not.toMatch(/plum|fruit|orchard/);
  expect(log).not.toHaveBeenCalledWith('usage_registration_ambiguous', {});
  expect(health().checked_at).not.toBeNull();
  expect(health().state).toBe('learn');
  if (damage === 'deleted') {
    const start = async () => (await docket.readSource('usage')).settings.coverage_start_at;
    const prior = await start();
    // Historical backfill is still outstanding. Pruning it is safe.
    rmSync(join(roots.claude, 'old-0.jsonl'));
    d.clock.advance(usage.intervalMs);
    await runner.once();
    expect(await start()).toBe(prior);
    expect(posts.at(-1)?.run.coverage_complete).toBe(true);
    const verified = d.clock.now();
    const live = join(roots.claude, 'fruit.jsonl');
    appendFileSync(live, 'unfinished');
    d.clock.advance(usage.intervalMs);
    await runner.once();
    expect(posts.at(-1)?.run.coverage_complete).toBe(false);
    rmSync(live);
    d.clock.advance(30000);
    const fresh = d.clock.now().toISOString();
    await startRunner().once();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(posts.at(-1)?.run.coverage_complete).toBe(false);
    expect(await start()).toBe(fresh);
    expect(health()).toMatchObject({ state: 'miss', attempted_at: verified.toISOString() });
    const readTime = verified
      .toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
      .toLowerCase();
    const gap = listNotices(d.read(OWNER_ACTOR), { scope: 'all', limit: 50 }).notices.find(
      (n) => n.kind === 'missing' && !n.ended_at,
    );
    expect(gap?.started_at).toBe(verified.toISOString());
    expect(overviewNoticeWords(gap!, 'all').title).toBe(`Usage isn’t known since ${readTime}.`);
    expect(overviewHealthWords(health(), d.clock.now().getTime())).toBe(
      healthWords('miss', { readTime }),
    );
    d.clock.advance(30000);
    await startRunner().once();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(posts.at(-1)?.run.coverage_complete).toBe(true);
    expect(await start()).toBe(fresh);
    expect(health().state).not.toBe('miss');
    return;
  }
  if (damage) {
    const start = async () => (await docket.readSource('usage')).settings.coverage_start_at;
    const previous = await start();
    expect(previous).not.toBeNull();
    const path = join(home, 'state.json');
    if (damage === 'truncation') truncateSync(path, 1);
    else {
      const state = JSON.parse(readFileSync(path, 'utf8'));
      if (damage === 'wrong version') state.version++;
      else state.sources.other = { state: null };
      const replacement = join(home, 'replacement.json');
      writeFileSync(replacement, JSON.stringify(state));
      renameSync(replacement, path);
    }
    const restarted = startRunner();
    d.clock.advance(usage.intervalMs);
    const fresh = d.clock.now().toISOString();
    expect(fresh).not.toBe(previous);
    const preserved = damage === 'broken sibling';
    for (const delay of [0, 30000]) {
      d.clock.advance(delay);
      expect(await restarted.once()).toEqual({ usage: 'ran' });
      expect(await start()).toBe(preserved ? previous : fresh);
      expect(posts.at(-1)?.run).toMatchObject({
        coverage_complete: preserved || delay > 0,
        backlog_files: 0,
      });
      if (preserved) expect(health().state).toBe('learn');
      else {
        const line = overviewHealthWords(health(), d.clock.now().getTime());
        expect(line).toMatch(/^Usage check unavailable/);
        expect(line).not.toMatch(/checked/i);
      }
    }
    return;
  }
  // A successful sweep can still starve the reader. A previous check
  // timestamp must never turn the stalled pass into a checked health line.
  const checked = health().checked_at;
  clock = Date.now();
  const timer = vi.spyOn(Date, 'now').mockImplementation(() => clock);
  try {
    listingMs = 5700;
    d.clock.advance(usage.intervalMs);
    observe();
    for (let i = 0; i < 2; i++) {
      expect(await runner.once()).toEqual({ usage: 'ran' });
      expect(posts.at(-1)?.run).toMatchObject({
        ok: true,
        coverage_complete: false,
        backlog_files: 1,
      });
      expect(health()).toMatchObject({ state: 'unknown', checked_at: checked });
      const line = overviewHealthWords(health(), d.clock.now().getTime());
      expect(line).toMatch(/^Usage check unavailable/);
      expect(line).not.toMatch(/checked/i);
      d.clock.advance(30000);
    }
  } finally {
    timer.mockRestore();
    listingMs = 0;
  }
  failScan = true;
  expect(await runner.once()).toEqual({ usage: 'failed' });
  const reservation = posts.at(-2)?.reservation;
  expect(reservation).toBeDefined();
  expect(posts.at(-1)).toMatchObject({
    inventory: reservation,
    outside_totals: [],
    run: { ok: false },
  });
  await docket.post('usage', {
    records: [],
    inventory: reservation,
    outside_totals: [],
    run: { ok: true, coverage_complete: true, backlog_files: 0, interval_ms: 300000 },
  });
  expect(health().state).toBe('unknown');
}

// DKT-833 round 3: the runner posts every batch before its save confirmation.
function receipt(
  d: ReturnType<typeof startDomain>,
  inventory: NonNullable<UsageSyncBody['inventory']>,
) {
  d.services.usage.ingest(d.read(), {
    records: [],
    inventory,
    batch: { index: 0, total: 1 },
    outside_totals: [],
    run: { ok: false, partial: true, interval_ms: 300000 },
  });
}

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
    if (inventory) receipt(d, inventory);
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
  const reserve = (reservation: NonNullable<UsageSyncBody['inventory']>) =>
    d.services.usage.ingest(d.read(), {
      records: [],
      reservation,
      run: { ok: false, partial: true, interval_ms: 300000 },
    });
  const beforeGap = next();
  reserve(beforeGap);
  expect(post()).toBe('partial');
  expect(post(beforeGap)).toBe('partial');
  for (const failure of [
    { ok: false },
    { partial: true },
    { coverage_complete: false },
    { backlog_files: 1 },
  ]) {
    const failed = next();
    reserve(failed);
    expect(post(failed, failure)).not.toBe('complete');
    // DKT-833 Q4: a rejected replay preserves the failed or partial state.
    expect(post(failed)).not.toBe('complete');
    expect(snapshot().floor).toBe(failed.attempt);
  }
  const stale = next();
  reserve(stale);
  configure([cwd]);
  expect(post(stale)).toBe('partial');
  const first = next('b');
  const later = { ...first, attempt: first.attempt + 1 };
  reserve(first);
  reserve(later);
  expect(post(later)).toBe('complete');
  // DKT-833 Q4: stale arrivals cannot overwrite a newer complete pass.
  expect(post(first)).toBe('complete');
  expect(post({ ...first, basis: snapshot().basis })).toBe('complete');
  expect(post({ ...stale, attempt: later.attempt + 1 })).toBe('complete');
  expect(snapshot().floor).toBe(later.attempt);
  const fresh = next('b');
  reserve(fresh);
  expect(post(fresh)).toBe('complete');
});

const repo = '11111111-1111-1111-1111-111111111111';
const child = 'C:/orchard/dkt-7-review';
const tree = { id: repo + '::' + child, path: child, branch: null, hostId: 'local' };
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
  [
    'omitted host',
    { worktrees: [], hostScope: { hostIds: ['local'], omittedHostIds: ['orchard'] } },
  ],
  ['over-limit list', { worktrees: Array(5001).fill(tree) }],
] as const)('blocks coverage for an Orca %s', (_, result) => {
  const known = registry([child, cwd], {
    reply: {
      ok: true,
      result: {
        truncated: false,
        hostScope: { hostIds: ['local'], omittedHostIds: [] },
        ...result,
      },
    },
  });
  expect(known.ambiguous).toBe(true);
  expect(known.worktrees).toEqual([]);
});

// The server sees reservations before the corresponding completions. Use the
// same GET snapshot for concurrent scans, as in the independent review.
function inventoryFixture(cleanup: (fn: () => Promise<void>) => void) {
  const d = startDomain({ seed: false });
  cleanup(() => d.cleanup());
  d.write(OWNER_ACTOR, (w, s) => s.usage.setSettings(w, { enabled: true }));
  const snapshot = () => d.services.usage.syncConfig(d.read()).settings.inventory!;
  const witness = (attempt: number, generation = 'a') => ({
    basis: snapshot().basis,
    attempt,
    generation: generation.repeat(64),
  });
  type Witness = ReturnType<typeof witness>;
  const reserve = (reservation: Witness) => {
    const body = {
      reservation,
      records: [],
      run: { ok: false, partial: true, interval_ms: 300000 },
    };
    d.services.usage.ingest(d.read(), body);
  };
  const post = (inventory?: Witness, ok = true) => {
    if (inventory) receipt(d, inventory);
    d.services.usage.ingest(d.read(), {
      inventory,
      records: [],
      outside_totals: [],
      run: { ok, coverage_complete: true, backlog_files: 0, interval_ms: 300000 },
    });
  };
  const result = () => ({
    floor: snapshot().floor,
    resolved:
      d.row<{ state: string }>(
        "SELECT json_extract(value,'$.state') AS state FROM settings WHERE key='usage_helper_pass'",
      ).state === 'complete',
  });
  const start = () => d.services.usage.syncConfig(d.read()).settings.coverage_start_at;
  const forward = (generation: string, predecessor: string | null = null) => {
    const { floor, basis } = snapshot();
    return {
      attempt: floor + 1,
      generation: generation.repeat(64),
      basis: createHash('sha256')
        .update(JSON.stringify(['forward', basis, floor, start(), predecessor]))
        .digest('hex'),
    };
  };
  return { reserve, witness, post, result, forward, start, clock: d.clock };
}

it('Q3 A rejects a delayed success when an unwitnessed pass follows its reservation between gaps', ({
  onTestFinished,
}) => {
  const { post, reserve, witness, result } = inventoryFixture(onTestFinished);
  post();
  const pending = witness(1);
  reserve(pending);
  post();
  post(pending);
  expect(result()).toEqual({ floor: 1, resolved: false });
});

it('Q3 B cannot refresh a failed generation after an older success changes the snapshot', ({
  onTestFinished,
}) => {
  const { post, reserve, witness, result } = inventoryFixture(onTestFinished);
  const old = witness(2),
    newer = witness(3, 'b');
  reserve(old);
  reserve(newer);
  post(old);
  post(newer, false);
  expect.soft(result()).toEqual({ floor: 3, resolved: false });
  post(witness(3, 'b'));
  expect(result()).toEqual({ floor: 3, resolved: false });
});

it('Q3 requires a reservation for the exact reported generation', ({ onTestFinished }) => {
  const { post, reserve, witness, result } = inventoryFixture(onTestFinished);
  reserve(witness(1));
  post(witness(1, 'b'));
  expect(result().resolved).toBe(false);
  post(witness(2));
  expect(result().resolved).toBe(false);
});

it.for(['12', '21'])(
  'Q4 two successes on one snapshot select attempt 2 in order %s',
  (order, { onTestFinished }) => {
    const { post, reserve, witness, result } = inventoryFixture(onTestFinished);
    const scans = [witness(1), witness(2)];
    scans.forEach(reserve);
    for (const index of order) post(scans[Number(index) - 1]);
    expect(result()).toEqual({ floor: 2, resolved: true });
  },
);

it.for(['123', '132', '213', '231', '312', '321'])(
  'Q4 mixed outcomes respect the latest generation in order %s',
  (order, { onTestFinished }) => {
    const { post, reserve, witness, result } = inventoryFixture(onTestFinished);
    for (const latestFails of [false, true]) {
      const offset = latestFails ? 3 : 0;
      const scans = [witness(offset + 1), witness(offset + 2), witness(offset + 3, 'b')];
      scans.forEach(reserve);
      for (const index of order)
        post(
          scans[Number(index) - 1],
          index === '1' || (index === '3' ? !latestFails : latestFails),
        );
      expect.soft(result()).toEqual({ floor: offset + 3, resolved: !latestFails });
    }
  },
);

it.for(['ab', 'ba'])(
  'Q4 conflicting reservations for the same attempt fail closed in order %s',
  (order, { onTestFinished }) => {
    const { post, reserve, witness, result } = inventoryFixture(onTestFinished);
    for (const generation of order) reserve(witness(1, generation));
    for (const generation of order) post(witness(1, generation));
    expect(result()).toEqual({ floor: 1, resolved: false });
  },
);

it.for([true, false])(
  'Q4 failure dominates a matching success even with success first = %s',
  (first, { onTestFinished }) => {
    const { post, reserve, witness, result } = inventoryFixture(onTestFinished);
    const scan = witness(1);
    reserve(scan);
    post(scan, first);
    reserve(scan);
    post(scan, !first);
    expect(result()).toEqual({ floor: 1, resolved: false });
  },
);

it.for([42, false, null, '', {}, { length: 0 }, undefined, ['grove']])(
  'Q1 rejects omittedHostIds %j',
  (omittedHostIds) => {
    const result = {
      truncated: false,
      worktrees: [],
      hostScope: { hostIds: ['local'], omittedHostIds },
    };
    expect(registry([child], { reply: { ok: true, result } }).ambiguous).toBe(true);
  },
);

it.for([null, 0, undefined, 'false', true])(
  'Q1 requires literal false for truncated, received %j',
  (truncated) => {
    const result = {
      truncated,
      worktrees: [],
      hostScope: { hostIds: ['local'], omittedHostIds: [] },
    };
    expect(registry([child], { reply: { ok: true, result } }).ambiguous).toBe(true);
  },
);

it('DKT-833 ruling 307571 allows complete empty inventories with or without host scope', () => {
  const result = { truncated: false, worktrees: [] };
  expect(registry([child], { reply: { ok: true, result } }).ambiguous).toBe(false);
  expect(
    registry([child], {
      reply: {
        ok: true,
        result: { ...result, hostScope: { hostIds: ['local'], omittedHostIds: [] } },
      },
    }).ambiguous,
  ).toBe(false);
});

it.for(['saved', 'save error', 'persistent error', 'missing batch', 'missing confirmation'])(
  'round 3 Q7 sends 201 placed records in two bound batches and confirms only after save: %s',
  async (mode, { onTestFinished }) => {
    const d = startDomain({ seed: false });
    onTestFinished(() => d.cleanup());
    addProject(d, 'FR');
    const path = 'C:/orchard';
    d.write(OWNER_ACTOR, (w, s) =>
      s.usage.setSettings(w, { enabled: true, coordinator_folders: [{ path, project: 'FR' }] }),
    );
    const temp = mkdtempSync(join(tmpdir(), 'grove-'));
    onTestFinished(() => rmSync(temp, { recursive: true, force: true }));
    const roots = { claude: join(temp, 'claude'), codex: join(temp, 'codex') };
    for (const dir of Object.values(roots)) mkdirSync(dir);
    for (let i = 0; i < 201; i++)
      appendFileSync(
        join(roots.claude, 'tree.jsonl'),
        JSON.stringify({
          type: 'assistant',
          timestamp: d.clock.now().toISOString(),
          cwd: path,
          sessionId: 'tree',
          message: { id: 'fruit-' + i, usage: { input_tokens: 10, output_tokens: 2 } },
        }) + '\n',
      );
    const store = openStore(join(temp, 'state'));
    const save = store.save;
    let saves = 0;
    store.save = (options: unknown) => {
      saves++;
      if ((mode === 'save error' && saves === 2) || (mode === 'persistent error' && saves >= 2))
        throw Error('disk');
      save(options);
    };
    const uploads: UsageSyncBody[] = [];
    const docket = createDocket({
      baseUrl: 'http://fixture.invalid',
      fetchImpl: (url: string, init: RequestInit) => {
        if (init.body) {
          const body: UsageSyncBody = JSON.parse(String(init.body));
          uploads.push(body);
          if (
            (mode === 'missing batch' && body.batch?.index === 1) ||
            (mode === 'missing confirmation' && body.run.ok)
          )
            throw Error('offline');
        }
        return d.server.request(new URL(url).pathname, init);
      },
    });
    const runner = createRunner({
      docket,
      log: vi.fn(),
      store,
      sources: [
        {
          ...usage,
          collect: (ctx: unknown) =>
            usage.collect(ctx, {
              roots,
              now: d.clock.now().getTime(),
              orcaReply: {
                ok: true,
                result: {
                  truncated: false,
                  hostScope: { hostIds: ['local'], omittedHostIds: [] },
                  worktrees: [],
                },
              },
            }),
        },
      ],
    });
    const ok = mode === 'saved';
    expect(await runner.once()).toEqual({ usage: ok ? 'ran' : 'failed' });
    const reserved = uploads[0]?.reservation;
    expect(reserved).toBeDefined();
    expect(
      uploads.slice(1, 3).map((p) => [p.inventory, p.batch, p.records.length, p.run.partial]),
    ).toEqual([
      [reserved, { index: 0, total: 2 }, 200, true],
      [reserved, { index: 1, total: 2 }, 1, true],
    ]);
    expect(uploads.at(-1)).toMatchObject({ inventory: reserved, records: [], run: { ok } });
    if (mode.includes('error')) expect(uploads.some((p) => p.run.ok)).toBe(false);
    const pass = d.row<{ state: string }>(
      "SELECT json_extract(value,'$.state') AS state FROM settings WHERE key='usage_helper_pass'",
    );
    expect(pass.state === 'complete').toBe(ok);
    await new Promise<void>((resolve) => setImmediate(resolve));
  },
);

const paired = [1, 2, 3].map((i) => 'runtime:00000000-0000-4000-8000-00000000000' + i);
const hostScope = {
  hostIds: ['local'],
  omittedHostIds: paired,
  omittedHostSelectors: paired.map((hostId, i) => ({ hostId, selector: '--environment box-' + i })),
};
const localTrees = Array.from({ length: 201 }, (_, i) => {
  const path = 'C:/orchard/tree-' + i;
  return { id: repo + '::' + path, path, branch: null, hostId: 'local' };
});

it('round 4 covers 201 local trees with omitted paired environments and excludes their placements', () => {
  const result = {
    truncated: false,
    hostScope,
    worktrees: [...localTrees, { ...tree, hostId: 'local' }],
  };
  const read = () => registry(workspaces, { reply: { ok: true, result } });
  expect(read().ambiguous).toBe(false);
  expect(read().worktrees).toContain(child.toLowerCase());
  result.worktrees[201]!.hostId = paired[0]!;
  expect(read().worktrees).not.toContain(child.toLowerCase());
  result.worktrees = [
    { ...localTrees[0]!, hostId: paired[1]! },
    { ...tree, hostId: 'local' },
  ];
  expect(read().worktrees).toEqual([]);
});

it.for(['local', 'ssh:orchard', 'runtime:', 'runtime:unresolved-owner', 'runtime:bad|id', 1, null])(
  'round 4 refuses mixed omissions including %j',
  (host) => {
    const scope = { ...hostScope, omittedHostIds: [...paired, host] };
    const result = { truncated: false, hostScope: scope, worktrees: localTrees };
    expect(registry(workspaces, { reply: { ok: true, result } }).ambiguous).toBe(true);
  },
);

it.skipIf(process.platform === 'win32')(
  'round 4 requests the full Orca page',
  async ({ onTestFinished }) => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-page-'));
    const cli = join(dir, 'orca');
    onTestFinished(() => {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    });
    const reply = {
      ok: true,
      result: { totalCount: localTrees.length, truncated: false, hostScope, worktrees: localTrees },
    };
    writeFileSync(
      cli,
      `#!/bin/sh
[ "$*" = "worktree list --json --limit 5000" ] || exit 1
echo '${JSON.stringify(reply)}'
`,
      { mode: 0o700 },
    );
    vi.stubEnv('DOCKET_SYNC_ORCA', cli);
    const log = vi.fn();
    await usage.collect(
      { settings: { enabled: true, workspaces, orca_worktrees: true }, log },
      { roots: { codex: dir, claude: dir } },
    );
    expect(log).not.toHaveBeenCalledWith('usage_registration_ambiguous', {});
  },
);

it.for([undefined, null, false, 'local', {}, [null]])(
  'round 4 refuses malformed hostIds %j',
  (hostIds) => {
    const result = { truncated: false, hostScope: { hostIds, omittedHostIds: [] }, worktrees: [] };
    expect(registry(workspaces, { reply: { ok: true, result } }).ambiguous).toBe(true);
  },
);

const parent = 'c:/orchard';
const nested = parent + '/fr-123';
const localRow = (path: string) => ({
  path,
  id: repo + '::' + path,
  branch: null,
  hostId: 'local',
});
const seed = localRow(parent);
const leaf = localRow(nested);
const conflicting = { ...leaf, identity: { executionHostId: paired[0] } };
const fullPage = { hostScope, truncated: false, totalCount: 2, worktrees: [seed, leaf] };

it.for([
  ['complete', {}],
  [
    'B never substitutes the parent',
    { hostScope: { hostIds: ['local'], omittedHostIds: [] }, worktrees: [seed, conflicting] },
  ],
  ['truncated', { truncated: true, worktrees: [seed] }],
  ['row claims without scope', { hostScope: undefined }],
  [
    'mixed hostless and local rows',
    { hostScope: {}, worktrees: [{ ...seed, hostId: undefined }, leaf] },
  ],
  [
    'identity in otherwise hostless inventory',
    {
      hostScope: {},
      worktrees: [
        { ...seed, hostId: undefined },
        { ...leaf, hostId: undefined, identity: { executionHostId: 'local' } },
      ],
    },
  ],
  ['malformed legacy row', { hostScope: {}, worktrees: [null], totalCount: 1 }],
  ['overlapping host claims', { hostScope: { ...hostScope, hostIds: ['local', paired[0]] } }],
  [
    'inconsistent selector',
    { hostScope: { ...hostScope, omittedHostSelectors: [{ hostId: 'local', selector: null }] } },
  ],
  ['missing child', { worktrees: [seed] }],
  ['undercount', { totalCount: 1 }],
  ['string count', { totalCount: '2' }],
  ['null count', { totalCount: null }],
  ['failed CLI', null],
  [
    'contradictory child',
    { hostScope: { hostIds: ['local'], omittedHostIds: [] }, worktrees: [seed, conflicting] },
  ],
  [
    'contradictory seed',
    { worktrees: [{ ...seed, hostId: paired[0], identity: { executionHostId: 'local' } }, leaf] },
  ],
  [
    'non-string execution host',
    { worktrees: [seed, { ...leaf, identity: { executionHostId: 42 } }] },
  ],
  [
    'malformed grandchild',
    {
      totalCount: 3,
      worktrees: [
        seed,
        leaf,
        { ...localRow(nested + '/fr-456'), identity: { executionHostId: 42 } },
      ],
    },
  ],
  ['missing host', { worktrees: [seed, { ...leaf, hostId: undefined }] }],
  [
    'execution host alone',
    { worktrees: [seed, { ...leaf, hostId: undefined, identity: { executionHostId: paired[0] } }] },
  ],
  ['missing execution host', { worktrees: [seed, { ...leaf, identity: {} }] }],
  [
    'disagreeing paired hosts',
    { worktrees: [seed, { ...leaf, hostId: paired[0], identity: { executionHostId: paired[1] } }] },
  ],
  ['malformed identity', { worktrees: [seed, { ...leaf, identity: null }] }],
  [
    'undeclared execution host',
    {
      worktrees: [
        seed,
        { ...leaf, hostId: undefined, identity: { executionHostId: 'ssh:missing' } },
      ],
    },
  ],
] as const)('round 4 nested worktree POST with %s', async ([name, patch], { onTestFinished }) => {
  const { posts, log } = await usagePost(onTestFinished, nested + '/fr-456/src', patch);
  // Base could prove the child. The stricter rule below requires anonymity
  // for contradictions. Neither interpretation may charge the parent.
  if (name === 'B never substitutes the parent') {
    expect(posts[0]?.records.map((r) => r.workspace)).toEqual(
      posts[0]?.records.length ? [nested] : [],
    );
    expect(posts[0]?.outside_totals).toHaveLength(posts[0]?.records.length ? 0 : 1);
    return;
  }
  if (name === 'complete') {
    expect(posts[0]).toMatchObject({
      records: [{ workspace: nested }],
      outside_totals: [],
      run: { coverage_complete: true },
    });
  } else {
    expect(posts[0]).toMatchObject({
      records: [],
      outside_totals: [{ responses: 1, output: 5 }],
      run: { coverage_complete: false },
    });
    expect(log).toHaveBeenCalledWith('usage_registration_ambiguous', {});
    expect(JSON.stringify([posts, log.mock.calls])).not.toMatch(/orchard|private-fixture|runtime:/);
  }
});

it.for([false, true])(
  'round 5 excludes an unequivocal paired child, identity present = %s',
  (withIdentity) => {
    const hostId = paired[0];
    const remote = {
      ...leaf,
      hostId,
      ...(withIdentity ? { identity: { executionHostId: hostId } } : {}),
    };
    const result = { ...fullPage, worktrees: [seed, remote] };
    const known = registry([parent], { reply: { ok: true, result } });
    expect(known.ambiguous).toBe(false);
    expect(known.worktrees).toEqual([]);
  },
);

async function usagePost(
  onTestFinished: (cleanup: () => void) => void,
  cwd: string,
  patch: object | null,
) {
  const temp = mkdtempSync(join(tmpdir(), 'nested-'));
  onTestFinished(() => rmSync(temp, { recursive: true, force: true }));
  const roots = { claude: join(temp, 'claude'), codex: join(temp, 'codex') };
  for (const dir of Object.values(roots)) mkdirSync(dir);
  writeFileSync(
    join(roots.claude, 'usage.jsonl'),
    JSON.stringify({
      type: 'assistant',
      sessionId: 'private-fixture',
      timestamp: new Date().toISOString(),
      cwd,
      message: { id: 'turn', usage: { input_tokens: 3, output_tokens: 5 } },
    }) + '\n',
  );
  const settings = {
    enabled: true,
    workspaces: [parent],
    orca_worktrees: true,
    session_check: null,
  };
  const log = vi.fn();
  const result = await usage.collect(
    { settings, log },
    { roots, orcaReply: patch ? { ok: true, result: { ...fullPage, ...patch } } : { ok: false } },
  );
  const { deliver, deliveryKey } = await helper('usage-outside');
  const posts: UsageSyncBody[] = [];
  await deliver({
    source: usage,
    key: deliveryKey(usage, result),
    settings,
    size: 200,
    capabilities: { usageRunMetadata: true },
    docket: { post: (_: string, body: UsageSyncBody) => posts.push(body) },
  });
  expect(posts).toHaveLength(1);
  return { posts, log };
}

const ssh = 'ssh:orchard';
const remoteRow = (path: string) => ({
  ...localRow(path),
  hostId: ssh,
  identity: { executionHostId: ssh },
});
const elsewhere = 'c:/elsewhere/fr-123';
const remoteSeed = remoteRow(parent);
const remoteChild = remoteRow(elsewhere);
const independent = {
  ...seed,
  id: 'bbbbbbbb-bbbb-4000-8000-bbbbbbbbbbbb::' + parent,
  identity: { executionHostId: 'local' },
};

it.for([
  ['separate repositories', [independent, remoteSeed, remoteChild]],
  ['SSH seed only', [remoteSeed, localRow(elsewhere)]],
  ['SSH child only', [seed, remoteChild]],
  ['SSH rows only', [remoteSeed, remoteChild]],
] as const)(
  'covered SSH cannot place local usage: %s',
  async ([, worktrees], { onTestFinished }) => {
    const { posts, log } = await usagePost(onTestFinished, elsewhere + '/src', {
      hostScope: { ...hostScope, hostIds: ['local', ssh] },
      worktrees,
      totalCount: worktrees.length,
    });
    expect(posts[0]).toMatchObject({
      records: [],
      outside_totals: [{ responses: 1, output: 5 }],
      run: { coverage_complete: true },
    });
    expect(JSON.stringify([posts, log.mock.calls])).not.toMatch(
      /orchard|elsewhere|private-fixture|ssh:|runtime:/,
    );
  },
);

// DKT-833 ruling 307571: hostless legacy pages count usage anonymously.
it.for([undefined, {}])(
  'DKT-833 legacy scope %j grants no placement',
  async (scope, { onTestFinished }) => {
    const worktrees = [parent, nested].map((path) => ({
      id: repo + '::' + path,
      path,
      branch: null,
    }));
    const { posts, log } = await usagePost(onTestFinished, nested + '/src', {
      hostScope: scope,
      worktrees,
    });
    expect(posts).toMatchObject([
      {
        records: [],
        outside_totals: [{ responses: 1, output: 5 }],
        run: { coverage_complete: true },
      },
    ]);
    expect(log).not.toHaveBeenCalledWith('usage_registration_ambiguous', {});
  },
);

const legacySeed = { id: seed.id, path: parent, branch: null };
it.for([undefined, {}])(
  'M1 hostless scope %j never places exact usage',
  async (scope, { onTestFinished }) => {
    for (const patch of [{}, { truncated: true }, { totalCount: 2 }]) {
      const { posts } = await usagePost(onTestFinished, parent, {
        hostScope: scope,
        worktrees: [legacySeed],
        totalCount: 1,
        ...patch,
      });
      expect.soft(posts[0]).toMatchObject({
        records: [],
        outside_totals: [{ responses: 1, output: 5 }],
        run: { coverage_complete: !Object.keys(patch).length },
      });
    }
  },
);

it('M1 scoped exact local match survives truncation', async ({ onTestFinished }) => {
  const { posts } = await usagePost(onTestFinished, parent, { truncated: true, worktrees: [seed] });
  expect.soft(posts[0]).toMatchObject({
    records: [{ workspace: parent }],
    run: { coverage_complete: false },
  });
});

const covered = { hostIds: ['local', ssh, paired[0]], omittedHostIds: [] };
for (const [label, claims, scope] of [
  ['hostless', {}, {}],
  ['SSH', { hostId: ssh }, covered],
  ['paired', { hostId: paired[0] }, covered],
] as const) {
  it.for([
    ['bad ID', parent, 'not-a-worktree'],
    ['NUL', 'c:/bad\0path'],
    ['control', '/tmp/bad\npath'],
    ['relative', 'relative/path'],
  ] as const)(
    `M2 ${label} invalid %s blocks coverage`,
    async ([, path, id], { onTestFinished }) => {
      const { posts, log } = await usagePost(onTestFinished, elsewhere, {
        hostScope: scope,
        totalCount: 1,
        worktrees: [{ ...claims, path, branch: null, id: id ?? repo + '::' + path }],
      });
      expect.soft(posts[0]).toMatchObject({
        records: [],
        outside_totals: [{ responses: 1, output: 5 }],
        run: { coverage_complete: false },
      });
      expect(log).toHaveBeenCalledWith('usage_registration_ambiguous', {});
    },
  );
  it.for([
    ['POSIX mismatch', '/srv/project', '/srv/other', false],
    ['POSIX match', '/srv/project', '/srv/project', true],
    ['POSIX normalized', '/srv/project', '/srv/tmp/../project', true],
    ['UNC mismatch', '\\\\box\\share\\project', '\\\\box\\share\\other', false],
    ['UNC match', '\\\\box\\share\\project', '\\\\box\\share\\project', true],
    ['UNC normalized', '\\\\box\\share\\project', '\\\\box\\share\\tmp\\..\\PROJECT', true],
  ] as const)(
    `M2 ${label} embedded path %s`,
    async ([, path, embedded, complete], { onTestFinished }) => {
      const { posts, log } = await usagePost(onTestFinished, elsewhere, {
        hostScope: scope,
        totalCount: 1,
        worktrees: [{ ...claims, path, branch: null, id: repo + '::' + embedded }],
      });
      expect(posts).toMatchObject([
        {
          records: [],
          outside_totals: [{ responses: 1, output: 5 }],
          run: { coverage_complete: complete },
        },
      ]);
      expect(log.mock.calls.some(([event]) => event === 'usage_registration_ambiguous')).toBe(
        !complete,
      );
    },
  );
  it(`M2 ${label} accepts a POSIX path`, () => {
    const path = '/srv/project';
    const result = {
      hostScope: scope,
      truncated: false,
      worktrees: [{ ...claims, path, branch: null, id: repo + '::' + path }],
    };
    expect(registry([parent], { reply: { ok: true, result } }).ambiguous).toBe(false);
  });
}

it('M1 an SSH-only partial page cannot prove an exact local registration', async ({
  onTestFinished,
}) => {
  const { posts } = await usagePost(onTestFinished, parent, {
    hostScope: covered,
    worktrees: [remoteSeed],
    truncated: true,
  });
  expect(posts[0]).toMatchObject({
    records: [],
    outside_totals: [{ responses: 1 }],
    run: { coverage_complete: false },
  });
});

const localInstance = { ...leaf, identity: { executionHostId: 'local', instanceId: 'one' } };
it.for([
  ['same ID with a different path', { ...leaf, path: elsewhere }, false],
  ['path', { ...localInstance, ...localRow(elsewhere) }, true],
  ['repo in ID', { ...localInstance, id: independent.id.replace(parent, nested) }, true],
  ['explicit repo', { ...localInstance, repoId: independent.id.split('::')[0] }, true],
  ['host', { ...leaf, hostId: ssh }, true],
  ['paired host', { ...leaf, hostId: paired[0] }, true],
] as const)(
  'conflicting %s cannot fall through to a parent',
  async ([, other, complete], { onTestFinished }) => {
    const { posts } = await usagePost(onTestFinished, nested + '/src', {
      hostScope: covered,
      worktrees: [seed, localInstance, other],
      totalCount: 3,
    });
    expect(posts[0]).toMatchObject({
      records: [],
      outside_totals: [{ responses: 1 }],
      // DKT-833 note 310912: a mismatched embedded root invalidates even a shared ID.
      run: { coverage_complete: complete },
    });
  },
);

it('a paired child with a distinct worktree ID leaves the local child eligible', async ({
  onTestFinished,
}) => {
  const { posts } = await usagePost(onTestFinished, nested + '/src', {
    hostScope: covered,
    worktrees: [
      seed,
      leaf,
      { ...leaf, hostId: paired[0], id: independent.id.replace(parent, nested) },
    ],
    totalCount: 3,
  });
  expect(posts[0]).toMatchObject({
    records: [{ workspace: nested }],
    outside_totals: [],
    run: { coverage_complete: true },
  });
});

it('binds forward reservations to a single saved predecessor and GET', ({ onTestFinished }) => {
  const { reserve, post, result, forward, start, clock } = inventoryFixture(onTestFinished);
  const a = forward('a');
  reserve(a);
  post(a);
  const initial = start();
  expect(initial).toBeTruthy();
  clock.advance(60000);
  const b = forward('b', a.generation);
  const overlap = forward('c', a.generation);
  reserve(b);
  post(b);
  expect(start()).toBe(initial);
  reserve(overlap);
  post(overlap);
  expect(result().resolved).toBe(false);
  expect(start()).toBeNull();
  const fresh = forward('d');
  reserve(fresh);
  post(fresh);
  expect(start()).not.toBe(initial);
  expect(result().resolved).toBe(true);
  const stale = forward('e', a.generation);
  reserve(stale);
  post(stale);
  expect(result().resolved).toBe(false);
});
