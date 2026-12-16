/**
 * DKT-779: the docket-sync GitHub source reports the GraphQL quota it already
 * reads, so Docket can hold worker starts near GitHub's limit. Fake `gh` only:
 * no test makes a GitHub call.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { githubRecord } from '@docket/shared';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const tool = (file: string) =>
  import(/* @vite-ignore */ pathToFileURL(join(root, 'tools/docket-sync/lib', file)).href);
const { collectWith, RATE_FLOOR } = await tool('github.mjs');
const { forServer } = await tool('runner.mjs');
const { createDocket } = await tool('docket.mjs');

const NOW = Date.parse('2026-12-16T01:00:00Z');
const repos = ['eps5000/docket', 'eps5000/gameflow-app'];
type Rate = { remaining?: unknown; resetAt?: unknown } | null;

/** Every gh call is counted; any call other than auth and GraphQL fails the test. */
function fakeGh(rates: Rate[]) {
  const calls: string[] = [];
  let clock = NOW;
  const gh = new Proxy(
    {},
    {
      get: (_target, name: string) => {
        if (name === 'then') return undefined;
        if (name === 'authStatus')
          return async () => {
            calls.push('authStatus');
          };
        if (name === 'graphql')
          return async () => {
            const rate = rates[calls.filter((c) => c === 'graphql').length] ?? rates.at(-1);
            calls.push('graphql');
            clock += 1_000;
            return {
              data: {
                ...(rate === null ? {} : { rateLimit: rate }),
                repository: {
                  defaultBranchRef: { name: 'main' },
                  pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                },
              },
            };
          };
        return async () => {
          calls.push(name);
          throw new Error(`unexpected gh.${name}`);
        };
      },
    },
  );
  return { gh, calls, now: () => clock };
}

const collect = async (rates: Rate[]) => {
  const fake = fakeGh(rates);
  const result = await collectWith(
    fake.gh,
    {
      state: {
        repos: Object.fromEntries(
          repos.map((repo) => [repo, { main_backfill: { version: 3, phase: 'done' } }]),
        ),
      },
      settings: {
        enabled: true,
        repos: repos.map((repo) => ({ repo, projects: ['DKT'], environments: [] })),
      },
      log: () => {},
      signal: undefined,
    },
    fake.now,
  );
  const rate = result.records.filter((r: { kind: string }) => r.kind === 'rate_limit');
  return { ...result, rate, calls: fake.calls, clock: fake.now() };
};

describe('DKT-779 GitHub quota record', () => {
  it('carries the last GraphQL rateLimit of the pass, with no extra GitHub request', async () => {
    const rates = [
      { remaining: 4990, resetAt: '2026-12-16T01:40:00Z' },
      { remaining: 4989, resetAt: '2026-12-16T01:40:00Z' },
      { remaining: 4988, resetAt: '2026-12-16T01:40:00Z' },
      { remaining: 4987, resetAt: '2026-12-16T01:40:00Z' },
    ];
    const out = await collect(rates);
    // One open and one changed page per repository: the reading rides them.
    expect(out.calls).toEqual(['authStatus', 'graphql', 'graphql', 'graphql', 'graphql']);
    expect(out.rate).toEqual([
      {
        key: 'rate:graphql',
        kind: 'rate_limit',
        remaining: 4987,
        reset_at: '2026-12-16T01:40:00Z',
        observed_at: new Date(out.clock).toISOString(),
      },
    ]);
    expect(githubRecord.safeParse(out.rate[0]).success).toBe(true);
    // Docket's half of "a report without resetAt is not stored".
    const noReset = { ...out.rate[0] };
    delete noReset.reset_at;
    expect(githubRecord.safeParse(noReset).success).toBe(false);
  });

  it('sends the reading from the pass that drops below the floor, then pauses', async () => {
    const out = await collect([
      { remaining: RATE_FLOOR + 1, resetAt: '2026-12-16T01:40:00Z' },
      { remaining: RATE_FLOOR - 1, resetAt: '2026-12-16T01:40:00Z' },
    ]);
    expect(out.calls.filter((c: string) => c === 'graphql')).toHaveLength(2);
    expect(out.rate).toEqual([expect.objectContaining({ remaining: RATE_FLOOR - 1 })]);
    expect(out.state.paused_until).toBe('2026-12-16T01:40:00Z');
  });

  it('sends no reading without resetAt, a whole-number remaining or any rateLimit', async () => {
    for (const rates of [
      [{ remaining: 4000 }],
      [{ remaining: 4000, resetAt: 'soon' }],
      [{ remaining: '4000', resetAt: '2026-12-16T01:40:00Z' }],
      [{ remaining: 4000.5, resetAt: '2026-12-16T01:40:00Z' }],
      [null],
    ] as Rate[][]) {
      expect((await collect(rates)).rate).toEqual([]);
    }
  });

  it('keeps the newest good reading when a later page has none', async () => {
    const out = await collect([
      { remaining: 4100, resetAt: '2026-12-16T01:40:00Z' },
      null,
      { remaining: 4000 },
      null,
    ]);
    expect(out.rate).toEqual([expect.objectContaining({ remaining: 4100 })]);
  });

  it('sends the reading only to a server that advertises github_rate_facts', async () => {
    const record = {
      key: 'rate:graphql',
      kind: 'rate_limit',
      remaining: 120,
      reset_at: '2026-12-16T01:40:00Z',
      observed_at: '2026-12-16T01:00:01.000Z',
    };
    expect(forServer(record, 'github', { githubRateFacts: false })).toBeNull();
    expect(forServer(record, 'github', {})).toBeNull();
    expect(forServer(record, 'github', { githubRateFacts: true })).toBe(record);

    let advertised: Record<string, unknown> | undefined;
    const docket = createDocket({
      baseUrl: 'http://127.0.0.1:7420',
      fetchImpl: async () =>
        new Response(JSON.stringify({ ...(advertised ? { sync_capabilities: advertised } : {}) }), {
          headers: { 'content-type': 'application/json' },
        }),
    });
    advertised = { github_rate_facts: true };
    expect(await docket.syncCapabilities()).toMatchObject({ githubRateFacts: true });
    advertised = { github_rate_facts: 'yes' };
    expect(await docket.syncCapabilities()).toMatchObject({ githubRateFacts: false });
    advertised = undefined;
    expect(await docket.syncCapabilities()).toMatchObject({ githubRateFacts: false });
  });
});
