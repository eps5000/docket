/**
 * tools/docket-sync (owner decision 49): the runner, the GitHub source and the
 * `gh` wrapper. **No test calls real GitHub or uses the host's login.** The
 * source gets a fake object, and the end-to-end tests put a fake `gh` first on
 * PATH (POSIX only, so CI runs them) with a fake Docket on loopback.
 */
import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const TOOL = join(ROOT, 'tools', 'docket-sync');
const lib = (name: string) =>
  import(/* @vite-ignore */ pathToFileURL(join(TOOL, 'lib', name)).href);

const { GhError, assertReadOnly, childEnv, classifyFailure, createGh, findGh } =
  await lib('gh.mjs');
const {
  MAIN_BACKFILL_VERSION,
  MAX_REQUESTS,
  OPEN_QUERY,
  RATE_FLOOR,
  collectWith,
  exactRun,
  jobSummary,
  isMergeQueue,
  keysInText,
  queueMain,
  toRecord,
} = await lib('github.mjs');
const { BATCH_SIZE, backoffMs, createRunner, loadSources } = await lib('runner.mjs');
const { DocketError } = await lib('docket.mjs');
const { acquireLock, createLog, openStore, redact } = await lib('store.mjs');
const source = await import(
  /* @vite-ignore */ pathToFileURL(join(TOOL, 'sources', 'github.mjs')).href
);
const auditSource = await import(
  /* @vite-ignore */ pathToFileURL(join(TOOL, 'sources', 'orca-audit.mjs')).href
);

const TOKEN = `ghp_${'Z9y8'.repeat(10)}`;
const NOW = Date.parse('2026-11-23T12:00:00.000Z');
const SETTINGS = { enabled: true, repos: [{ repo: 'acme/web', projects: ['GF'] }] };

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'docket-sync-test-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const logs = () => {
  const lines: string[] = [];
  const log = (event: string, fields: Record<string, unknown> = {}) =>
    lines.push(`${event} ${JSON.stringify(fields)}`);
  return { lines, log };
};

const prNode = (number: number, over: Record<string, unknown> = {}) => ({
  number,
  title: `Change ${number}`,
  state: 'OPEN',
  isDraft: false,
  headRefName: `dev/GF-${number}-x`,
  headRefOid: 'a'.repeat(40),
  mergedBy: { login: 'owner' },
  createdAt: '2026-11-23T10:00:00Z',
  updatedAt: '2026-11-23T11:00:00Z',
  mergedAt: null,
  body: `Private body text for GF-${number + 1}.`,
  commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
  ...over,
});

const page = (nodes: unknown[], over: { next?: string; remaining?: number } = {}) => ({
  data: {
    rateLimit: { remaining: over.remaining ?? 4900, resetAt: '2026-11-23T13:00:00Z' },
    repository: {
      pullRequests: {
        pageInfo: { hasNextPage: !!over.next, endCursor: over.next ?? null },
        nodes,
      },
    },
  },
});

function fakeGh(pages: (query: string, vars: Record<string, string>) => unknown) {
  const calls: { query: string; vars: Record<string, string> }[] = [];
  return {
    calls,
    authStatus: async () => {},
    graphql: async (query: string, vars: Record<string, string>) => {
      calls.push({ query, vars });
      return pages(query, vars);
    },
  };
}

const collect = (gh: unknown, state: unknown = {}, settings: unknown = SETTINGS) =>
  collectWith(gh, { state, log: logs().log, signal: undefined, settings }, () => NOW);

describe('reading GitHub', () => {
  it('turns a PR into a record and never carries its body', () => {
    const record = toRecord('acme/web', prNode(7));
    expect(record).toMatchObject({
      key: 'acme/web#7',
      head_branch: 'dev/GF-7-x',
      ci: 'passed',
      state: 'open',
      related_keys: ['GF-8'],
    });
    expect(JSON.stringify(record)).not.toContain('Private body');
  });

  it('records the merge target and observed default branch', () => {
    const record = toRecord('acme/web', prNode(7, { baseRefName: 'release' }), 'main');
    expect(record).toMatchObject({ base_branch: 'release', default_branch: 'main' });
    expect(OPEN_QUERY).toContain('baseRefName');
    expect(OPEN_QUERY).toContain('mergedBy{login}');
    expect(OPEN_QUERY).toContain('defaultBranchRef{name}');
  });

  it('accepts only a merged Mergify batch on the observed default branch', () => {
    const batch = prNode(516, {
      title: 'merge queue: merged #511: DKT-231',
      author: { login: 'mergify' },
      headRefName: 'mergify/merge-queue/abc',
      baseRefName: 'main',
      state: 'MERGED',
      mergedAt: '2026-11-23T11:00:00Z',
      mergeCommit: { oid: 'b'.repeat(40) },
    });
    expect(queueMain(batch, 'main')).toEqual({
      numbers: [511],
      sha: 'b'.repeat(40),
      merged_at: '2026-11-23T11:00:00Z',
      default_branch: 'main',
    });
    expect(
      queueMain({ ...batch, title: 'merge queue: merged #405, #409: DKT-158 (+1 more)' }, 'main')
        ?.numbers,
    ).toEqual([405, 409]);
    expect(
      queueMain({ ...batch, title: 'merge queue: merged #405, #405: duplicate' }, 'main'),
    ).toBeNull();
    expect(queueMain({ ...batch, author: { login: 'somebody' } }, 'main')).toBeNull();
    expect(queueMain({ ...batch, baseRefName: 'release' }, 'main')).toBeNull();
    expect(queueMain({ ...batch, state: 'OPEN' }, 'main')).toBeNull();
  });

  it('never emits a Mergify draft merge SHA before its batch is mapped', async () => {
    const work = prNode(511, {
      state: 'MERGED',
      mergedBy: { login: 'mergify' },
      baseRefName: 'main',
      mergedAt: '2026-11-23T11:00:03Z',
      mergeCommit: { oid: 'a'.repeat(40) },
    });
    const gh = fakeGh((query) => {
      const result = page(query.includes('states:OPEN') ? [] : [work]);
      return {
        data: {
          ...result.data,
          repository: { ...result.data.repository, defaultBranchRef: { name: 'main' } },
        },
      };
    });
    const { records } = await collect(gh);
    expect(records.find((record: { key: string }) => record.key === 'acme/web#511')).toMatchObject({
      merged_sha: null,
      base_branch: 'main',
      default_branch: 'main',
    });
    expect(toRecord('acme/web', { ...work, mergedBy: null }, 'main').merged_sha).toBeNull();
  });

  it('backfills an old work PR with the batch commit that really landed on main', async () => {
    const work = prNode(511, {
      title: 'DKT-231: retire decisions',
      state: 'MERGED',
      mergedBy: { login: 'mergify' },
      baseRefName: 'main',
      updatedAt: '2026-11-21T11:00:00Z',
      mergedAt: '2026-11-21T11:00:03Z',
      mergeCommit: { oid: 'a'.repeat(40) }, // Mergify's draft, not main
    });
    const otherWork = prNode(512, {
      ...work,
      number: 512,
      title: 'DKT-232: another item in the batch',
    });
    const batch = prNode(516, {
      title: 'merge queue: merged #511, #512: DKT-231: retire decisions (+1 more)',
      author: { login: 'mergify' },
      headRefName: 'mergify/merge-queue/abc',
      state: 'MERGED',
      baseRefName: 'main',
      updatedAt: '2026-11-21T10:59:00Z',
      mergedAt: '2026-11-21T11:00:00Z',
      mergeCommit: { oid: 'b'.repeat(40) }, // actual main commit
    });
    const mainPage = (nodes: unknown[], next?: string) => {
      const result = page(nodes, { next });
      return {
        data: {
          ...result.data,
          repository: { ...result.data.repository, defaultBranchRef: { name: 'main' } },
        },
      };
    };
    const gh = fakeGh((query, vars) => {
      if (query.includes('states:OPEN')) return mainPage([]);
      const number = vars.cursor ? Number(vars.cursor.slice('page-'.length)) : 1;
      return mainPage(
        number === 1 ? [work, otherWork] : number === 7 ? [batch] : [],
        number < 7 ? `page-${number + 1}` : undefined,
      );
    });
    // An installation that finished the single-PR backfill must revisit old
    // pages to discover both members of an older Mergify batch.
    const prior = {
      repos: {
        'acme/web': {
          since: '2026-11-23T11:30:00Z',
          main_backfill: { phase: 'done', cursor: null, mappings: {} },
        },
      },
    };
    const partial = await collect(gh, prior);
    expect(partial.state.repos['acme/web'].main_backfill).toMatchObject({
      version: MAIN_BACKFILL_VERSION,
      phase: 'map',
      cursor: 'page-7',
    });
    expect(
      partial.records.find((record: { key: string }) => record.key === 'acme/web#511'),
    ).toMatchObject({
      merged_sha: null,
      base_branch: 'main',
    });
    const mapped = await collect(gh, partial.state);
    expect(mapped.state.repos['acme/web'].main_backfill.phase).toBe('apply');
    const applied = await collect(gh, mapped.state);
    const record = applied.records.find((r: { key: string }) => r.key === 'acme/web#511');
    expect(record).toMatchObject({
      merged_sha: 'b'.repeat(40),
      base_branch: 'main',
      default_branch: 'main',
    });
    expect(applied.records.find((r: { key: string }) => r.key === 'acme/web#512')).toMatchObject({
      merged_sha: 'b'.repeat(40),
    });
    expect(applied.records.some((r: { key: string }) => r.key === 'acme/web#516')).toBe(false);
    expect(applied.state.repos['acme/web'].main_backfill.phase).toBe('apply');
    const done = await collect(gh, applied.state);
    expect(done.state.repos['acme/web'].main_backfill.phase).toBe('done');
    expect(gh.calls.length).toBeLessThanOrEqual(4 * MAX_REQUESTS);
  });

  it('accepts only an exact PR-head or resulting-main workflow association', () => {
    const pr = toRecord(
      'acme/web',
      prNode(7, {
        state: 'MERGED',
        mergedAt: '2026-11-23T11:00:00Z',
        mergeCommit: { oid: 'b'.repeat(40) },
      }),
    );
    const at = new Date(NOW).toISOString();
    const run = {
      id: 77,
      run_attempt: 2,
      head_sha: 'a'.repeat(40),
      head_branch: pr.head_branch,
      name: 'ci',
      path: '.github/workflows/ci.yml@dev/GF-7-x',
      repository: { full_name: 'acme/web' },
      html_url: 'https://github.com/acme/web/actions/runs/77',
      event: 'pull_request',
      status: 'completed',
      conclusion: 'failure',
      pull_requests: [{ number: 7, head: { sha: pr.head_sha } }],
    };
    expect(exactRun(pr, run, 'pr_head', at)).toMatchObject({
      run_id: 77,
      attempt: 2,
      status: 'failed',
    });
    expect(
      exactRun(
        pr,
        { ...run, pull_requests: [{ number: 8, head: { sha: pr.head_sha } }] },
        'pr_head',
        at,
      ),
    ).toBeNull();
    expect(
      exactRun(
        pr,
        {
          ...run,
          pull_requests: [
            { number: 7, head: { sha: pr.head_sha } },
            { number: 8, head: { sha: pr.head_sha } },
          ],
        },
        'pr_head',
        at,
      ),
    ).toBeNull();
    expect(exactRun(pr, run, 'combined', at)).toBeNull();
    expect(exactRun(pr, { ...run, conclusion: 'cancelled' }, 'pr_head', at)).toBeNull();
    expect(
      exactRun(pr, { ...run, conclusion: 'cancelled' }, 'pr_head', at, false, true),
    ).toMatchObject({ run_id: 77, attempt: 2, status: 'canceled' });
    expect(
      exactRun(pr, { ...run, conclusion: 'skipped' }, 'pr_head', at, false, true),
    ).toMatchObject({ status: 'skipped' });
    expect(
      exactRun(
        pr,
        {
          ...run,
          id: 78,
          html_url: 'https://github.com/acme/web/actions/runs/78',
          head_sha: 'b'.repeat(40),
          head_branch: 'main',
          event: 'push',
          conclusion: 'success',
        },
        'main',
        at,
      ),
    ).toMatchObject({
      run_id: 78,
      status: 'passed',
    });
  });

  it('collects an observed pending PR run without inventing queue or main runs', async () => {
    const gh = {
      ...fakeGh(() => page([prNode(7)])),
      workflowRuns: async () => ({
        workflow_runs: [
          {
            id: 90,
            run_attempt: 1,
            head_sha: 'a'.repeat(40),
            head_branch: 'dev/GF-7-x',
            name: 'ci',
            path: '.github/workflows/ci.yml@dev/GF-7-x',
            repository: { full_name: 'acme/web' },
            html_url: 'https://github.com/acme/web/actions/runs/90',
            event: 'pull_request',
            status: 'in_progress',
            conclusion: null,
            pull_requests: [{ number: 7, head: { sha: 'a'.repeat(40) } }],
          },
        ],
      }),
    };
    const { records } = await collect(gh);
    const pr = records.find((r: { kind: string }) => r.kind === 'pr');
    expect(pr.workflow_runs).toMatchObject([{ phase: 'pr_head', run_id: 90, status: 'pending' }]);
    expect(pr.delivery_ci).toMatchObject({
      missing: 'none',
      attempts: [{ run_id: 90, attempt: 1, outcome: 'pending', jobs_complete: false }],
    });
    expect(
      pr.workflow_runs.some(
        (run: { phase: string }) => run.phase === 'combined' || run.phase === 'main',
      ),
    ).toBe(false);
  });

  it('keeps distinct exact runs on one head without guessing the card phase', async () => {
    const gh = {
      ...fakeGh(() => page([prNode(7)])),
      workflowRuns: async () => ({
        workflow_runs: [7, 8].map((id) => ({
          id,
          run_attempt: 1,
          head_sha: 'a'.repeat(40),
          head_branch: 'dev/GF-7-x',
          name: 'ci',
          path: '.github/workflows/ci.yml',
          repository: { full_name: 'acme/web' },
          html_url: `https://github.com/acme/web/actions/runs/${id}`,
          event: 'pull_request',
          status: 'in_progress',
          pull_requests: [{ number: 7, head: { sha: 'a'.repeat(40) } }],
        })),
      }),
    };
    const { records } = await collect(gh);
    expect(records.find((r: { key: string }) => r.key === 'acme/web#7').workflow_runs).toEqual([]);
    expect(records.find((r: { key: string }) => r.key === 'acme/web#7').delivery_ci).toMatchObject({
      missing: 'none',
      attempts: [{ run_id: 7 }, { run_id: 8 }],
    });
  });

  it('keeps a skipped draft run and a passed ready run as two exact attempts', async () => {
    const run = (id: number, conclusion: string) => ({
      id,
      run_attempt: 1,
      head_sha: 'a'.repeat(40),
      head_branch: 'dev/GF-7-x',
      name: 'ci',
      path: '.github/workflows/ci.yml',
      repository: { full_name: 'acme/web' },
      html_url: `https://github.com/acme/web/actions/runs/${id}`,
      event: 'pull_request',
      status: 'completed',
      conclusion,
      created_at: '2026-11-23T11:00:00Z',
      updated_at: '2026-11-23T11:01:00Z',
      pull_requests: [{ number: 7, head: { sha: 'a'.repeat(40) } }],
    });
    const gh = {
      ...fakeGh(() => page([prNode(7)])),
      workflowRuns: async () => ({ workflow_runs: [run(90, 'skipped'), run(91, 'success')] }),
    };
    const { records } = await collect(gh);
    const record = records.find((r: { key: string }) => r.key === 'acme/web#7');
    expect(record.workflow_runs).toMatchObject([{ run_id: 91, status: 'passed' }]);
    expect(record.delivery_ci).toMatchObject({
      missing: 'none',
      attempts: [
        { run_id: 90, outcome: 'skipped' },
        { run_id: 91, outcome: 'passed' },
      ],
    });
  });

  it('records an exact skipped terminal attempt only in the optional report block', async () => {
    const gh = {
      ...fakeGh(() => page([prNode(7)])),
      workflowRuns: async () => ({
        workflow_runs: [
          {
            id: 90,
            run_attempt: 1,
            head_sha: 'a'.repeat(40),
            head_branch: 'dev/GF-7-x',
            name: 'ci',
            path: '.github/workflows/ci.yml',
            repository: { full_name: 'acme/web' },
            html_url: 'https://github.com/acme/web/actions/runs/90',
            event: 'pull_request',
            status: 'completed',
            conclusion: 'skipped',
            created_at: '2026-11-23T11:00:00Z',
            updated_at: '2026-11-23T11:01:00Z',
            pull_requests: [{ number: 7, head: { sha: 'a'.repeat(40) } }],
          },
        ],
      }),
    };
    const { records } = await collect(gh);
    const record = records.find((r: { key: string }) => r.key === 'acme/web#7');
    expect(record.workflow_runs).toEqual([]);
    expect(record.delivery_ci).toMatchObject({
      missing: 'none',
      attempts: [
        {
          outcome: 'skipped',
          created_at: '2026-11-23T11:00:00Z',
          terminal_at: '2026-11-23T11:01:00Z',
          jobs_complete: false,
        },
      ],
    });
  });

  it('clears a closed PR run without an Actions request', async () => {
    const gh = {
      ...fakeGh((query) =>
        page(query.includes('states:OPEN') ? [] : [prNode(7, { state: 'CLOSED' })]),
      ),
      workflowRuns: async () => {
        throw new Error('closed PR must not read Actions');
      },
    };
    const { records } = await collect(gh);
    expect(records.find((r: { key: string }) => r.key === 'acme/web#7').workflow_runs).toEqual([]);
  });

  it('keeps only bounded exact-attempt job metadata and labels a partial page', () => {
    const exact = { run_id: 90, attempt: 2, head_sha: 'a'.repeat(40) };
    const job = (id: number, status: string, name: string) => ({
      id,
      run_id: 90,
      head_sha: exact.head_sha,
      status,
      name,
      started_at: '2026-11-23T11:00:00Z',
      completed_at: status === 'completed' ? '2026-11-23T11:02:00Z' : null,
      steps: [{ name: TOKEN, output: TOKEN }],
    });
    const result = jobSummary(
      { total_count: 101, jobs: [job(1, 'completed', 'build'), job(2, 'in_progress', 'check')] },
      exact,
    );
    expect(result).toMatchObject({
      total: 101,
      completed: 1,
      running: 1,
      partial: true,
      names: ['check'],
    });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    expect(
      jobSummary(
        { total_count: 1, jobs: [job(1, 'completed', 'build')] },
        { ...exact, run_id: 91 },
      ),
    ).toBeNull();
    expect(
      jobSummary(
        { total_count: 1, jobs: [job(1, 'completed', 'build')] },
        { ...exact, head_sha: 'b'.repeat(40) },
      ),
    ).toBeNull();
    expect(jobSummary({ total_count: 0, jobs: [job(1, 'completed', 'build')] }, exact)).toBeNull();
    expect(
      jobSummary({ total_count: 1, jobs: [job(1, 'requested', 'queued')] }, exact),
    ).toMatchObject({
      total: 1,
      completed: 0,
      running: 0,
    });
  });

  it('reads at most two exact job pages within the existing pass budget', async () => {
    const reads: string[] = [];
    const gh = {
      ...fakeGh(() => page([prNode(1), prNode(2), prNode(3)])),
      workflowRuns: async (_repo: string, filter: { branch: string }) => {
        const number = Number(/GF-(\d+)/.exec(filter.branch)?.[1]);
        return {
          workflow_runs: [
            {
              id: number,
              run_attempt: 2,
              head_sha: 'a'.repeat(40),
              head_branch: filter.branch,
              name: 'ci',
              path: '.github/workflows/ci.yml',
              repository: { full_name: 'acme/web' },
              html_url: `https://github.com/acme/web/actions/runs/${number}`,
              event: 'pull_request',
              status: 'in_progress',
              conclusion: null,
              run_started_at: '2026-11-23T11:00:00Z',
              created_at: '2026-11-23T10:59:00Z',
              pull_requests: [{ number, head: { sha: 'a'.repeat(40) } }],
            },
          ],
        };
      },
      workflowJobs: async (_repo: string, runId: number, attempt: number) => {
        reads.push(`${runId}/${attempt}`);
        return {
          total_count: 1,
          jobs: [
            {
              id: runId + 100,
              run_id: runId,
              head_sha: 'a'.repeat(40),
              status: 'in_progress',
              name: 'build',
            },
          ],
        };
      },
    };
    const result = await collect(gh);
    expect(reads).toEqual(['1/2', '2/2']);
    expect(result.state.next_ci_offset).toBe(2);
    expect(
      result.records.find((r: { key: string }) => r.key === 'acme/web#1').workflow_runs[0].jobs,
    ).toMatchObject({ running: 1, names: ['build'], observed_at: new Date(NOW).toISOString() });
    expect(
      result.records.find((r: { key: string }) => r.key === 'acme/web#1').delivery_ci,
    ).toMatchObject({ attempts: [{ attempt: 2, jobs_complete: false }] });
    expect(
      result.records.find((r: { key: string }) => r.key === 'acme/web#1').delivery_ci.attempts[0]
        .created_at,
    ).toBeUndefined();
    expect(
      result.records.find((r: { key: string }) => r.key === 'acme/web#3').workflow_runs[0].jobs,
    ).toBeUndefined();
    expect(gh.calls.length + reads.length + 3).toBeLessThanOrEqual(MAX_REQUESTS);
    await collect(gh, result.state);
    expect(reads.slice(2)).toEqual(['3/2', '1/2']);
  });

  it('spends job reads on pending open PRs ahead of 19 recent merged PRs', async () => {
    const mergeSha = (number: number) => number.toString(16).padStart(40, 'b');
    const merged = Array.from({ length: 19 }, (_, i) =>
      prNode(i + 1, {
        state: 'MERGED',
        mergedAt: '2026-11-23T11:00:00Z',
        mergeCommit: { oid: mergeSha(i + 1) },
      }),
    );
    const open = [20, 21, 22].map((number) => prNode(number));
    const all = [...merged, ...open];
    let workflowCalls = 0;
    let pass = 0;
    const reads: { pass: number; number: number }[] = [];
    const gh = {
      ...fakeGh((query) => page(query.includes('states:OPEN') ? open : merged)),
      workflowRuns: async (
        _repo: string,
        filter: { event: string; branch?: string; head_sha?: string },
      ) => {
        workflowCalls += 1;
        const node =
          filter.event === 'push'
            ? merged.find((entry) => mergeSha(entry.number) === filter.head_sha)
            : all.find((entry) => entry.headRefName === filter.branch);
        if (!node) return { workflow_runs: [] };
        const number = node.number;
        const push = filter.event === 'push';
        const id = number * 10 + (push ? 1 : 0);
        return {
          workflow_runs: [
            {
              id,
              run_attempt: 2,
              head_sha: push ? mergeSha(number) : node.headRefOid,
              head_branch: push ? 'main' : node.headRefName,
              name: 'ci',
              path: '.github/workflows/ci.yml',
              repository: { full_name: 'acme/web' },
              html_url: `https://github.com/acme/web/actions/runs/${id}`,
              event: filter.event,
              status: number >= 20 ? 'in_progress' : 'completed',
              conclusion: number >= 20 ? null : 'success',
              pull_requests: [{ number, head: { sha: node.headRefOid } }],
            },
          ],
        };
      },
      workflowJobs: async (_repo: string, runId: number) => {
        reads.push({ pass, number: Math.floor(runId / 10) });
        return {
          total_count: 2,
          jobs: [
            {
              id: runId + 1000,
              run_id: runId,
              head_sha: 'a'.repeat(40),
              status: 'in_progress',
              name: 'build',
            },
          ],
        };
      },
    };
    let state: unknown = {};
    const seen = new Set<number>();
    for (pass = 0; pass < 12; pass += 1) {
      const before = gh.calls.length + workflowCalls + reads.length;
      const result = await collect(gh, state);
      state = result.state;
      const thisPass = reads.filter((entry) => entry.pass === pass);
      expect(thisPass).toHaveLength(2);
      expect(thisPass.every((entry) => entry.number >= 20)).toBe(true);
      thisPass.forEach((entry) => seen.add(entry.number));
      expect(gh.calls.length + workflowCalls + reads.length - before).toBeLessThanOrEqual(
        MAX_REQUESTS,
      );
      for (const entry of thisPass) {
        const record = result.records.find(
          (r: { key: string }) => r.key === `acme/web#${entry.number}`,
        );
        expect(record.workflow_runs[0].jobs).toMatchObject({
          total: 2,
          running: 1,
          names: ['build'],
        });
      }
    }
    expect([...seen].sort()).toEqual([20, 21, 22]);
  });

  it('leaves jobs unavailable on a malformed read and backs off on rate or network failure', async () => {
    let failure = 'gh_error';
    const gh = {
      ...fakeGh(() => page([prNode(7)])),
      workflowRuns: async () => ({
        workflow_runs: [
          {
            id: 70,
            run_attempt: 1,
            head_sha: 'a'.repeat(40),
            head_branch: 'dev/GF-7-x',
            name: 'ci',
            path: '.github/workflows/ci.yml',
            repository: { full_name: 'acme/web' },
            html_url: 'https://github.com/acme/web/actions/runs/70',
            event: 'pull_request',
            status: 'in_progress',
            pull_requests: [{ number: 7, head: { sha: 'a'.repeat(40) } }],
          },
        ],
      }),
      workflowJobs: async () => {
        throw new GhError(failure);
      },
    };
    const unavailable = await collect(gh);
    expect(
      unavailable.records.find((r: { key: string }) => r.key === 'acme/web#7').workflow_runs[0]
        .jobs,
    ).toBeUndefined();
    for (failure of ['rate_limited', 'network']) {
      await expect(collect(gh)).rejects.toMatchObject({ code: failure });
    }
  });

  it('uses exact REST run identity and a unique commit-to-PR link for a merged PR behind the watermark', async () => {
    const merged = prNode(249, {
      state: 'MERGED',
      updatedAt: '2026-11-23T08:30:00Z',
      mergedAt: '2026-11-23T08:30:00Z',
      mergeCommit: { oid: 'b'.repeat(40) },
    });
    const prRun = {
      id: 2490,
      run_attempt: 1,
      head_sha: 'a'.repeat(40),
      head_branch: 'dev/GF-249-x',
      name: 'ci',
      path: '.github/workflows/ci.yml',
      repository: { full_name: 'acme/web' },
      html_url: 'https://github.com/acme/web/actions/runs/2490',
      event: 'pull_request',
      status: 'completed',
      conclusion: 'success',
      pull_requests: [],
    };
    const mainRun = {
      ...prRun,
      id: 2491,
      html_url: 'https://github.com/acme/web/actions/runs/2491',
      head_sha: 'b'.repeat(40),
      head_branch: 'main',
      event: 'push',
    };
    const gh = {
      ...fakeGh((query) =>
        query.includes('states:OPEN')
          ? page([])
          : page([merged, prNode(2, { updatedAt: '2026-11-20T00:00:00Z' })]),
      ),
      workflowRuns: async (_repo: string, filter: { event: string }) => ({
        workflow_runs: [filter.event === 'push' ? mainRun : prRun],
      }),
      commitPulls: async () => [
        {
          number: 249,
          head: { sha: 'a'.repeat(40), ref: 'dev/GF-249-x' },
          base: { repo: { full_name: 'acme/web' } },
        },
      ],
    };
    const { records } = await collect(gh, {
      repos: { 'acme/web': { since: '2026-11-23T10:00:00Z' } },
    });
    expect(
      records.find((r: { key: string }) => r.key === 'acme/web#249').workflow_runs,
    ).toMatchObject([
      { phase: 'pr_head', run_id: 2490, status: 'passed' },
      { phase: 'main', run_id: 2491, status: 'passed' },
    ]);
    expect(records.map((r: { key: string }) => r.key)).not.toContain('acme/web#2');
    const exactPr = toRecord('acme/web', merged);
    const at = new Date(NOW).toISOString();
    expect(
      exactRun(exactPr, { ...prRun, repository: { full_name: 'other/web' } }, 'pr_head', at, true),
    ).toBeNull();
    expect(
      exactRun(
        exactPr,
        { ...prRun, html_url: 'https://github.com/acme/web/actions/runs/other' },
        'pr_head',
        at,
        true,
      ),
    ).toBeNull();
    expect(
      exactRun(exactPr, { ...prRun, head_sha: 'c'.repeat(40) }, 'pr_head', at, true),
    ).toBeNull();
    expect(exactRun(exactPr, prRun, 'pr_head', at)).toBeNull();
    expect(
      exactRun(
        exactPr,
        { ...prRun, pull_requests: [{ number: 248, head: { sha: exactPr.head_sha } }] },
        'pr_head',
        at,
        true,
      ),
    ).toBeNull();
    expect(exactRun(exactPr, prRun, 'combined', at, true)).toBeNull();
  });

  it('fails closed when the commit-to-PR association is ambiguous', async () => {
    const merged = prNode(7, {
      state: 'MERGED',
      mergedAt: '2026-11-23T11:00:00Z',
      mergeCommit: { oid: 'b'.repeat(40) },
    });
    const run = {
      id: 7,
      run_attempt: 1,
      head_sha: 'a'.repeat(40),
      head_branch: 'dev/GF-7-x',
      name: 'ci',
      path: '.github/workflows/ci.yml',
      event: 'pull_request',
      repository: { full_name: 'acme/web' },
      html_url: 'https://github.com/acme/web/actions/runs/7',
      status: 'completed',
      conclusion: 'success',
      pull_requests: [],
    };
    const gh = {
      ...fakeGh(() => page([merged])),
      workflowRuns: async (_repo: string, filter: { event: string }) => ({
        workflow_runs: filter.event === 'pull_request' ? [run] : [],
      }),
      commitPulls: async () =>
        [7, 8].map((number) => ({
          number,
          head: { sha: 'a'.repeat(40), ref: 'dev/GF-7-x' },
          base: { repo: { full_name: 'acme/web' } },
        })),
    };
    const { records } = await collect(gh);
    expect(records.find((r: { key: string }) => r.key === 'acme/web#7').workflow_runs).toEqual([]);
  });

  it('treats an oversized or unavailable commit association as Unknown without stalling the cycle', async () => {
    const merged = prNode(7, {
      state: 'MERGED',
      mergedAt: '2026-11-23T11:00:00Z',
      mergeCommit: { oid: 'b'.repeat(40) },
    });
    const run = {
      id: 7,
      run_attempt: 1,
      head_sha: 'a'.repeat(40),
      head_branch: 'dev/GF-7-x',
      name: 'ci',
      path: '.github/workflows/ci.yml',
      event: 'pull_request',
      repository: { full_name: 'acme/web' },
      html_url: 'https://github.com/acme/web/actions/runs/7',
      status: 'completed',
      conclusion: 'success',
      pull_requests: [],
    };
    let fail = false;
    const gh = {
      ...fakeGh(() => page([merged])),
      workflowRuns: async (_repo: string, filter: { event: string }) => ({
        workflow_runs: filter.event === 'pull_request' ? [run] : [],
      }),
      commitPulls: async () => {
        if (fail) throw new GhError('gh_error');
        return Array.from({ length: 100 }, () => ({
          number: 7,
          head: { sha: 'a'.repeat(40), ref: 'dev/GF-7-x' },
          base: { repo: { full_name: 'acme/web' } },
        }));
      },
    };
    const oversized = await collect(gh);
    expect(
      oversized.records.find((r: { key: string }) => r.key === 'acme/web#7').workflow_runs,
    ).toEqual([]);
    fail = true;
    const unavailable = await collect(gh, oversized.state);
    expect(
      unavailable.records.find((r: { key: string }) => r.key === 'acme/web#7').workflow_runs,
    ).toEqual([]);
    expect(unavailable.state.next_ci_offset).toBe(0);
  });

  it('reserves CI calls, avoids a partial merged read and rotates candidates', async () => {
    const nodes = Array.from({ length: 10 }, (_, index) =>
      prNode(index + 1, {
        state: 'MERGED',
        mergedAt: '2026-11-23T11:00:00Z',
        mergeCommit: { oid: 'b'.repeat(40) },
        headRefOid: 'a'.repeat(39) + (index + 1).toString(16),
      }),
    );
    const branches: string[] = [];
    const gh = {
      ...fakeGh((query) => (query.includes('states:OPEN') ? page([]) : page(nodes))),
      workflowRuns: async (_repo: string, filter: { event: string; branch?: string }) => {
        if (filter.event === 'push') return { workflow_runs: [] };
        branches.push(filter.branch ?? '');
        const number = Number(/GF-(\d+)-x/.exec(filter.branch ?? '')?.[1]);
        return {
          workflow_runs: [
            {
              id: number,
              run_attempt: 1,
              head_sha: 'a'.repeat(39) + number.toString(16),
              head_branch: filter.branch,
              name: 'ci',
              path: '.github/workflows/ci.yml',
              event: 'pull_request',
              repository: { full_name: 'acme/web' },
              html_url: `https://github.com/acme/web/actions/runs/${number}`,
              status: 'completed',
              conclusion: 'success',
              pull_requests: [],
            },
          ],
        };
      },
      commitPulls: async (_repo: string, sha: string) => {
        const number = Number.parseInt(sha.slice(-1), 16);
        return [
          {
            number,
            head: { sha, ref: `dev/GF-${number}-x` },
            base: { repo: { full_name: 'acme/web' } },
          },
        ];
      },
    };
    const first = await collect(gh);
    expect(gh.calls).toHaveLength(2);
    expect(branches).toHaveLength(6);
    expect(first.state.next_ci_offset).toBe(6);
    expect(
      first.records.find((r: { key: string }) => r.key === 'acme/web#7').workflow_runs,
    ).toBeUndefined();
    const second = await collect(gh, first.state);
    expect(branches[6]).toBe('dev/GF-7-x');
    expect(
      second.records.find((r: { key: string }) => r.key === 'acme/web#7').workflow_runs,
    ).toMatchObject([{ phase: 'pr_head', run_id: 7 }]);
    expect(gh.calls).toHaveLength(4);
  });

  it('finds keys in prose as whole tokens', () => {
    expect(keysInText('See GF-12, GF-12 and AB-3. Not XGF-1x or sha-256.')).toEqual([
      'GF-12',
      'AB-3',
    ]);
  });

  it('recognises Mergify merge-queue PRs', () => {
    expect(isMergeQueue({ title: 'merge queue: embarking #1', headRefName: 'x' })).toBe(true);
    expect(isMergeQueue({ title: 'x', headRefName: 'mergify/merge-queue/abc' })).toBe(true);
    expect(isMergeQueue({ title: 'Fix the merge queue', headRefName: 'dev/GF-1' })).toBe(false);
  });

  it('leaves merge-queue PRs out, and reports the repository', async () => {
    const gh = fakeGh(() => page([prNode(1), prNode(2, { title: 'merge queue: batch' })]));
    const { records, state } = await collect(gh);
    expect(records.filter((r: { kind: string }) => r.kind === 'pr')).toHaveLength(1);
    expect(records.find((r: { kind: string }) => r.kind === 'repo')).toMatchObject({
      key: 'repo:acme/web',
      ok: true,
    });
    expect(state.repos['acme/web'].since).toBe(new Date(NOW - 120_000).toISOString());
  });

  it('stops at the watermark', async () => {
    const old = prNode(3, { updatedAt: '2026-11-20T00:00:00Z' });
    let changedPages = 0;
    const gh = fakeGh((query) => {
      if (query.includes('states:OPEN')) return page([]);
      changedPages += 1;
      return page([prNode(4), old], { next: 'more' });
    });
    const { records } = await collect(gh, {
      repos: { 'acme/web': { since: '2026-11-22T00:00:00Z' } },
    });
    expect(changedPages).toBe(1);
    expect(records.map((r: { key: string }) => r.key)).not.toContain('acme/web#3');
  });

  it('never goes past the request budget', async () => {
    const repos = Array.from({ length: 12 }, (_, k) => ({ repo: `acme/r${k}`, projects: ['GF'] }));
    const gh = fakeGh(() => page([prNode(1)], { next: 'more' }));
    await collect(gh, {}, { enabled: true, repos });
    expect(gh.calls.length).toBeLessThanOrEqual(MAX_REQUESTS);
  });

  it('stops and waits near the rate limit', async () => {
    const gh = fakeGh(() => page([prNode(1)], { remaining: RATE_FLOOR - 1, next: 'more' }));
    const first = await collect(gh);
    expect(gh.calls).toHaveLength(1);
    expect(first.state.paused_until).toBe('2026-11-23T13:00:00Z');
    // Still waiting: a failure, so it can't read as a fresh sync, and no request is made.
    await expect(collect(gh, first.state)).rejects.toMatchObject({ code: 'rate_limited' });
    expect(gh.calls).toHaveLength(1);
    const after = { ...first.state, paused_until: '2026-11-23T11:00:00Z' };
    await collect(gh, after);
    expect(gh.calls.length).toBeGreaterThan(1);
  });

  it('keeps going when one repository is gone', async () => {
    const settings = {
      enabled: true,
      repos: [
        { repo: 'acme/gone', projects: ['GF'] },
        { repo: 'acme/web', projects: ['GF'] },
      ],
    };
    const gh = fakeGh((_q, vars) =>
      vars.name === 'gone' ? { errors: [{ type: 'NOT_FOUND' }], data: null } : page([prNode(1)]),
    );
    const { records } = await collect(gh, {}, settings);
    expect(records.find((r: { key: string }) => r.key === 'repo:acme/gone')).toMatchObject({
      ok: false,
      error: 'repo_not_found',
    });
    expect(records.some((r: { key: string }) => r.key === 'acme/web#1')).toBe(true);
  });

  it('is on only with the setting and a repository', () => {
    expect(source.name).toBe('github');
    expect(source.enabled(SETTINGS)).toBe(true);
    expect(source.enabled({ enabled: false, repos: SETTINGS.repos })).toBe(false);
    expect(source.enabled({ enabled: true, repos: [] })).toBe(false);
    expect(source.enabled(undefined)).toBe(false);
  });
});

describe('the gh wrapper', () => {
  it('allows only auth status and a GraphQL query', () => {
    expect(() => assertReadOnly(['auth', 'status'])).not.toThrow();
    expect(() =>
      assertReadOnly(['api', 'graphql', '-f', 'query=query { viewer { login } }']),
    ).not.toThrow();
    expect(() =>
      assertReadOnly([
        'api',
        'repos/acme/web/actions/runs?event=push&head_sha=' + 'a'.repeat(40) + '&per_page=100',
      ]),
    ).not.toThrow();
    expect(() =>
      assertReadOnly(['api', 'repos/acme/web/commits/' + 'a'.repeat(40) + '/pulls?per_page=100']),
    ).not.toThrow();
    expect(() =>
      assertReadOnly(['api', 'repos/acme/web/actions/runs/90/attempts/2/jobs?per_page=100']),
    ).not.toThrow();
    for (const args of [
      ['api', 'graphql', '-f', 'query=mutation { addComment }'],
      ['api', 'graphql', '-f', 'query=query { x } mutation { y }'],
      ['pr', 'merge', '1'],
      ['pr', 'comment', '1'],
      ['api', 'repos/acme/web/issues', '-X', 'POST'],
      ['auth', 'token'],
      ['api', 'repos/acme/web/actions/runs?event=push&head_sha=bad&per_page=100'],
      ['api', 'repos/acme/web/commits/' + 'a'.repeat(40) + '/pulls'],
      ['api', 'repos/acme/web/commits/' + 'a'.repeat(40) + '/pulls?per_page=100&x=1'],
      ['api', 'repos/acme/web/commits/short/pulls?per_page=100'],
      ['api', 'repos/acme/web/actions/runs/90/attempts/2/logs?per_page=100'],
      ['api', 'repos/acme/web/actions/runs/90/attempts/2/jobs?per_page=100&page=2'],
      ['api', 'repos/acme/web/issues'],
    ]) {
      expect(() => assertReadOnly(args), args.join(' ')).toThrow('not_read_only');
    }
  });

  it('passes no token to gh', () => {
    const env = childEnv({
      PATH: '/bin',
      HOME: '/home/x',
      GH_TOKEN: TOKEN,
      GITHUB_TOKEN: TOKEN,
      GH_ENTERPRISE_TOKEN: TOKEN,
      NODE_OPTIONS: '--require evil.js',
      GH_HOST: 'evil.example',
    });
    expect(JSON.stringify(env)).not.toContain(TOKEN);
    expect(env.NODE_OPTIONS).toBeUndefined();
    expect(env.GH_HOST).toBeUndefined();
    expect(env.GH_PROMPT_DISABLED).toBe('1');
  });

  it('only takes gh from an absolute PATH entry', () => {
    const name = process.platform === 'win32' ? 'gh.exe' : 'gh';
    writeFileSync(join(home, name), '');
    expect(findGh({ PATH: `.${delimiter}relative` })).toBeNull();
    expect(findGh({ PATH: home })).toBe(join(home, name));
  });

  it('sorts failures by kind', () => {
    expect(classifyFailure('API rate limit exceeded')).toBe('rate_limited');
    expect(classifyFailure('To get started, run: gh auth login')).toBe('gh_signed_out');
    expect(classifyFailure('dial tcp: could not resolve host')).toBe('network');
    expect(classifyFailure('something else')).toBe('gh_error');
  });

  it('says gh is missing', async () => {
    await expect(createGh({ env: { PATH: home } }).authStatus()).rejects.toMatchObject({
      code: 'gh_missing',
    });
  });

  it('rejects an invalid commit-pulls repo or sha before running gh', async () => {
    const gh = createGh({ env: { PATH: home } });
    await expect(gh.commitPulls('acme/web/extra', 'a'.repeat(40))).rejects.toMatchObject({
      code: 'not_read_only',
    });
    await expect(gh.commitPulls('acme/web', 'short')).rejects.toMatchObject({
      code: 'not_read_only',
    });
  });
});

describe('the runner', () => {
  const makeDocket = (over: Record<string, unknown> = {}) => {
    const posts: { name: string; body: { records: unknown[]; run: Record<string, unknown> } }[] =
      [];
    return {
      posts,
      readSource: async () => ({ settings: SETTINGS }),
      post: async (name: string, body: never) => {
        posts.push({ name, body });
        return { accepted: 0, changed: 0, ignored: 0 };
      },
      reader: () => ({ get: async () => ({}) }),
      ...over,
    };
  };
  const makeSource = (collectFn: (ctx: { state: unknown }) => unknown, over = {}) => ({
    name: 'test',
    intervalMs: 60_000,
    enabled: () => true,
    collect: collectFn,
    ...over,
  });
  const clock = () => {
    const t = { now: NOW };
    return { t, now: () => t.now };
  };

  it('runs the Orca audit on its own cadence while another source is awaiting I/O', async () => {
    let releaseOther = () => {};
    const blocked = new Promise<void>((resolve) => {
      releaseOther = resolve;
    });
    let notifyOtherStarted = () => {};
    const otherStarted = new Promise<void>((resolve) => {
      notifyOtherStarted = resolve;
    });
    let otherFinished = false;
    let notifyAuditsTwice = () => {};
    const auditsTwice = new Promise<void>((resolve) => {
      notifyAuditsTwice = resolve;
    });
    let audits = 0;
    const other = makeSource(
      async () => {
        notifyOtherStarted();
        await blocked;
        otherFinished = true;
        return { records: [], state: {} };
      },
      { name: 'other' },
    );
    const audit = makeSource(
      () => {
        audits += 1;
        if (audits === 2) notifyAuditsTwice();
        return { records: [], state: {} };
      },
      { name: 'orca-audit', intervalMs: 5, independent: true },
    );
    const controller = new AbortController();
    const runner = createRunner({
      docket: makeDocket(),
      sources: [other, audit],
      store: openStore(home),
      log: logs().log,
    });
    const running = runner.run(controller.signal);
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.all([otherStarted, auditsTwice]),
        new Promise<never>((_resolve, reject) => {
          deadline = setTimeout(() => reject(new Error('audit did not run twice')), 10_000);
        }),
      ]);
      expect(audits).toBeGreaterThanOrEqual(2);
      expect(otherFinished).toBe(false);
    } finally {
      clearTimeout(deadline);
      controller.abort();
      releaseOther();
      await running;
    }
  });

  it.each(['orca-audit', 'other'])(
    'aborts and settles the sibling lane when %s persistence fails',
    async (failing) => {
      const controller = new AbortController();
      let siblingStarted = false;
      let siblingAborted = false;
      let siblingSettled = false;
      const docket = makeDocket({
        readSource: (name: string, { signal }: { signal: AbortSignal }) => {
          if (name === failing) return Promise.reject(new Error('read failed'));
          siblingStarted = true;
          return new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => {
              siblingAborted = true;
              reject(new Error('aborted'));
            });
          }).finally(() => {
            siblingSettled = true;
          });
        },
      });
      const store = openStore(home);
      store.save = () => {
        throw new Error('persistence failed');
      };
      const runner = createRunner({
        docket,
        sources: [
          makeSource(() => ({ records: [] }), { name: 'orca-audit', independent: true }),
          makeSource(() => ({ records: [] }), { name: 'other' }),
        ],
        store,
        log: logs().log,
      });
      await expect(runner.run(controller.signal)).rejects.toThrow('persistence failed');
      expect(siblingStarted).toBe(true);
      expect(siblingAborted).toBe(true);
      expect(siblingSettled).toBe(true);
      expect(controller.signal.aborted).toBe(false);
    },
  );

  it('saves state only after every batch is accepted', async () => {
    const store = openStore(home);
    const records = Array.from({ length: BATCH_SIZE + 1 }, (_, k) => ({ key: `k${k}` }));
    let failSecond = true;
    const docket = makeDocket({
      post: async (_n: string, body: { run: { partial?: boolean } }) => {
        if (!body.run.partial && failSecond) throw new DocketError('unreachable');
        return {};
      },
    });
    const c = clock();
    const runner = createRunner({
      docket,
      sources: [makeSource(() => ({ records, state: { mark: 2 } }))],
      store,
      log: logs().log,
      now: c.now,
    });
    await runner.once();
    expect(store.source('test').state).toEqual({});
    expect(store.source('test').failures).toBe(1);
    failSecond = false;
    await runner.once();
    expect(store.source('test').state).toEqual({ mark: 2 });
    expect(store.source('test').failures).toBe(0);
  });

  it('sends one batch, closing the run, even with no records', async () => {
    const docket = makeDocket();
    const runner = createRunner({
      docket,
      sources: [makeSource(() => ({ records: [], state: {} }))],
      store: openStore(home),
      log: logs().log,
    });
    await runner.once();
    expect(docket.posts).toHaveLength(1);
    expect(docket.posts[0]!.body.run).toMatchObject({ ok: true, partial: false });
  });

  it('posts the 51-record Orca audit pass as one accepted batch', async () => {
    const records = Array.from({ length: 51 }, (_, index) => ({ key: `audit:${index}` }));
    const docket = makeDocket();
    const store = openStore(home);
    const runner = createRunner({
      docket,
      sources: [
        makeSource(() => ({ records, state: { ended: ['run_done'] } }), {
          name: 'orca-audit',
          batchSize: auditSource.batchSize,
        }),
      ],
      store,
      log: logs().log,
    });
    expect(auditSource.batchSize).toBe(51);
    expect(auditSource.batchSize).toBeLessThanOrEqual(BATCH_SIZE);
    expect(await runner.once()).toEqual({ 'orca-audit': 'ran' });
    expect(docket.posts).toHaveLength(1);
    expect(docket.posts[0]!.body.records).toHaveLength(51);
    expect(docket.posts[0]!.body.run).toMatchObject({ ok: true, partial: false });
    expect(store.source('orca-audit').state).toEqual({ ended: ['run_done'] });
  });

  it('reports audit overflow and keeps the old rotation state without a success POST', async () => {
    const docket = makeDocket();
    const store = openStore(home);
    store.source('orca-audit').state = { ended: ['run_previous'] };
    const runner = createRunner({
      docket,
      sources: [
        makeSource(
          () => {
            throw Object.assign(new Error('Audit inventory incomplete'), {
              code: 'audit_overflow',
            });
          },
          { name: 'orca-audit', batchSize: auditSource.batchSize },
        ),
      ],
      store,
      log: logs().log,
    });
    expect(await runner.once()).toEqual({ 'orca-audit': 'failed' });
    expect(docket.posts).toHaveLength(1);
    expect(docket.posts[0]!.body).toMatchObject({
      records: [],
      run: { ok: false, error: 'audit_overflow' },
    });
    expect(store.source('orca-audit').state).toEqual({ ended: ['run_previous'] });
    expect(store.source('orca-audit').last_error).toBe('audit_overflow');
  });

  it('spends nothing on the source while Docket is down, then recovers', async () => {
    let up = false;
    let collected = 0;
    const docket = makeDocket({
      readSource: async () => {
        if (!up) throw new DocketError('unreachable');
        return { settings: SETTINGS };
      },
    });
    const c = clock();
    const store = openStore(home);
    const s = makeSource(() => {
      collected += 1;
      return { records: [], state: {} };
    });
    const runner = createRunner({ docket, sources: [s], store, log: logs().log, now: c.now });
    expect(await runner.runSource(s)).toBe('failed');
    expect(collected).toBe(0);
    expect(store.source('test').last_error).toBe('unreachable');
    expect(await runner.runSource(s)).toBe('skipped');
    c.t.now += backoffMs(1);
    up = true;
    expect(await runner.runSource(s)).toBe('ran');
    expect(store.source('test').last_error).toBeNull();
  });

  it('tells Docket when a collection fails', async () => {
    const docket = makeDocket();
    const err = Object.assign(new Error(`contains ${TOKEN}`), { code: 'gh_signed_out' });
    const { lines, log } = logs();
    const store = openStore(home);
    const runner = createRunner({
      docket,
      sources: [
        makeSource(() => {
          throw err;
        }),
      ],
      store,
      log,
    });
    await runner.once();
    expect(docket.posts[0]!.body.run).toMatchObject({ ok: false, error: 'gh_signed_out' });
    expect(lines.join('\n')).not.toContain(TOKEN);
    expect(JSON.stringify(store.state)).not.toContain(TOKEN);
  });

  it('reduces an unknown failure to a code', async () => {
    const docket = makeDocket();
    const store = openStore(home);
    const runner = createRunner({
      docket,
      sources: [
        makeSource(() => {
          throw new Error(`boom ${TOKEN}`);
        }),
      ],
      store,
      log: logs().log,
    });
    await runner.once();
    expect(store.source('test').last_error).toBe('collect_failed');
    expect(JSON.stringify(docket.posts)).not.toContain(TOKEN);
  });

  it('backs off exponentially, longer for a rate limit, and caps', () => {
    expect(backoffMs(1)).toBe(60_000);
    expect(backoffMs(2)).toBe(120_000);
    expect(backoffMs(20)).toBe(30 * 60_000);
    expect(backoffMs(1, 'rate_limited')).toBe(15 * 60_000);
  });

  it('never calls a source that is off', async () => {
    let collected = 0;
    const s = makeSource(
      () => {
        collected += 1;
        return { records: [], state: {} };
      },
      { enabled: () => false },
    );
    const runner = createRunner({
      docket: makeDocket(),
      sources: [s],
      store: openStore(home),
      log: logs().log,
    });
    expect(await runner.runSource(s, { force: true })).toBe('disabled');
    expect(collected).toBe(0);
  });

  it('marks a source this Docket does not know unavailable', async () => {
    const s = makeSource(() => ({ records: [], state: {} }));
    const runner = createRunner({
      docket: makeDocket({ readSource: async () => null }),
      sources: [s],
      store: openStore(home),
      log: logs().log,
    });
    expect(await runner.runSource(s, { force: true })).toBe('unavailable');
  });

  it('gives a source exactly the contract’s context', async () => {
    let keys: string[] = [];
    const s = makeSource((ctx) => {
      keys = Object.keys(ctx as object).sort();
      return { records: [], state: {} };
    });
    const runner = createRunner({
      docket: makeDocket(),
      sources: [s],
      store: openStore(home),
      log: logs().log,
    });
    await runner.once();
    expect(keys).toEqual(['docket', 'log', 'settings', 'signal', 'state']);
  });

  it('loads the sources folder and skips a broken file', async () => {
    const dir = join(home, 'sources');
    mkdirSync(dir);
    writeFileSync(
      join(dir, 'good.mjs'),
      `export const name='good'; export const intervalMs=1000; export const enabled=()=>true; export const collect=async()=>({records:[],state:{}});`,
    );
    writeFileSync(
      join(dir, 'also.mjs'),
      `export default {name:'also',intervalMs:1000,enabled:()=>true,collect:async()=>({records:[],state:{}})};`,
    );
    writeFileSync(join(dir, 'bad.mjs'), `export const name = 'NOT VALID';`);
    const { lines, log } = logs();
    const loaded = await loadSources(log, dir);
    expect(loaded.map((m: { name: string }) => m.name).sort()).toEqual(['also', 'good']);
    expect(lines.join('\n')).toContain('source_invalid');
  });
});

describe('the store', () => {
  it('survives a damaged state file and keeps a copy', () => {
    writeFileSync(join(home, 'state.json'), '{not json');
    const store = openStore(home);
    expect(store.recovered).toBe(true);
    expect(store.state.sources).toEqual({});
    expect(readdirSync(home).some((f) => f.startsWith('state.json.corrupt-'))).toBe(true);
  });

  it('writes state with no temp file left behind', () => {
    const store = openStore(home);
    store.source('github').state = { mark: 1 };
    store.save();
    expect(readdirSync(home).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    expect(JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')).sources.github.state).toEqual(
      { mark: 1 },
    );
  });

  it('runs one instance per state folder', async () => {
    const release = await acquireLock(home);
    expect(release).toBeTruthy();
    expect(await acquireLock(home)).toBeNull();
    await release();
    const again = await acquireLock(home);
    expect(again).toBeTruthy();
    await again();
  });

  it('never logs a token', () => {
    const log = createLog(home);
    log('failed', { detail: `token ${TOKEN}`, other: TOKEN });
    expect(readFileSync(join(home, 'sync.log'), 'utf8')).not.toContain(TOKEN);
    expect(redact(`x ${TOKEN} y`)).toBe('x [withheld] y');
  });
});

describe('the install script', () => {
  const manage = readFileSync(join(TOOL, 'manage.ps1'), 'utf8');
  const list = (name: string) => {
    const m = new RegExp(`\\$script:${name} = @\\(([^)]*)\\)`).exec(manage);
    return [...(m?.[1] ?? '').matchAll(/'([^']+)'/g)].map((x) => x[1]).sort();
  };

  it('lists exactly the files in the tool', () => {
    const files = (dir: string) =>
      readdirSync(join(TOOL, dir), { withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => e.name)
        .sort();
    expect(list('AppFiles')).toEqual(files('.'));
    expect(list('LibFiles')).toEqual(files('lib'));
    expect(list('SourceFiles')).toEqual(files('sources'));
  });

  it('never kills a process or deletes recursively', () => {
    const code = manage
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
    expect(code).not.toMatch(/Stop-Process|taskkill|-Recurse|\.Kill\(/i);
    expect(code).not.toMatch(/Start-ScheduledTask/);
  });

  it('is a separate tool from the relay', () => {
    expect(manage).not.toMatch(/relay/i);
    expect(existsSync(join(ROOT, 'tools', 'docket-relay', 'docket-relay.mjs'))).toBe(true);
  });
});

/** A fake `gh`, first on PATH. It writes down its arguments and environment. */
const FAKE_GH = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.TMPDIR + '/gh-calls.jsonl', JSON.stringify({
  args: args.map((a) => a.startsWith('query=') ? 'query=…' : a),
  tokens: Object.keys(process.env).filter((k) => /TOKEN/.test(k)),
}) + '\\n');
const mode = fs.readFileSync(process.env.TMPDIR + '/gh-mode', 'utf8').trim();
if (args[0] === 'auth') {
  if (mode === 'signed_out') { console.error('You are not logged into any GitHub hosts. To log in, run: gh auth login'); process.exit(1); }
  console.log('Logged in, Token: ${TOKEN}');
  process.exit(0);
}
if (mode === 'network') { console.error('error connecting to api.github.com: could not resolve host'); process.exit(1); }
console.log(JSON.stringify({ data: {
  rateLimit: { remaining: 4900, resetAt: '2026-11-23T13:00:00Z' },
  repository: { pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{
    number: 42, title: 'A change', state: 'OPEN', isDraft: false, headRefName: 'dev/GF-42-x',
    headRefOid: '${'b'.repeat(40)}', createdAt: '2026-11-23T10:00:00Z', updatedAt: new Date().toISOString(),
    mergedAt: null, body: 'Secret plans', commits: { nodes: [] },
  }] } },
} }));
`;

describe.skipIf(process.platform === 'win32')('end to end, with a fake gh on PATH', () => {
  let server: Server;
  let url: string;
  let received: { records: { key: string }[]; run: Record<string, unknown> }[];
  let docketUp: boolean;
  let bin: string;
  let tmp: string;

  beforeEach(async () => {
    received = [];
    docketUp = true;
    bin = join(home, 'bin');
    tmp = join(home, 'tmp');
    mkdirSync(bin);
    mkdirSync(tmp);
    writeFileSync(join(bin, 'gh'), FAKE_GH);
    chmodSync(join(bin, 'gh'), 0o755);
    writeFileSync(join(tmp, 'gh-mode'), 'ok');
    server = createServer((req, res) => {
      if (!docketUp) {
        res.statusCode = 503;
        res.end('{}');
        return;
      }
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET') {
        if (req.url === '/api/bootstrap') {
          res.end(
            JSON.stringify({
              server_version: '0.3.1-dev.98+g7ab3f85',
              sync_capabilities: {
                github_workflow_details: true,
                github_delivery_ci: false,
                usage_run_metadata: true,
              },
            }),
          );
          return;
        }
        // This fixture exercises GitHub only; the installed Orca source has no CLI on CI runners.
        const isGithub = req.url === '/api/sync/github';
        res.end(
          JSON.stringify({
            name: isGithub ? 'github' : 'orca-presence',
            settings: isGithub ? SETTINGS : { enabled: false },
            status: {},
          }),
        );
        return;
      }
      let text = '';
      req.on('data', (c) => (text += c));
      req.on('end', () => {
        received.push(JSON.parse(text));
        res.end(JSON.stringify({ accepted: 1, changed: 1, ignored: 0 }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => new Promise((resolve) => server.close(resolve)));

  const run = (...args: string[]) =>
    new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
      const nodeDir = dirname(process.execPath);
      const child = spawn(process.execPath, [join(TOOL, 'docket-sync.mjs'), ...args], {
        env: {
          PATH: `${bin}${delimiter}${nodeDir}${delimiter}/usr/bin${delimiter}/bin`,
          HOME: home,
          TMPDIR: tmp,
          DOCKET_SYNC_HOME: join(home, 'state'),
          DOCKET_SYNC_URL: url,
          GH_TOKEN: TOKEN,
          GITHUB_TOKEN: TOKEN,
        },
      });
      let out = '';
      let err = '';
      child.stdout.on('data', (c) => (out += c));
      child.stderr.on('data', (c) => (err += c));
      child.on('close', (code) => resolve({ code, out, err }));
    });

  const everything = () =>
    readdirSync(join(home, 'state'))
      .filter((f) => !f.endsWith('.sock'))
      .map((f) => readFileSync(join(home, 'state', f), 'utf8'))
      .join('\n');
  const ghCalls = () =>
    readFileSync(join(tmp, 'gh-calls.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { args: string[]; tokens: string[] });

  it('collects, posts and keeps no secret anywhere', async () => {
    const out = await run('once');
    expect(out.code, out.err).toBe(0);
    const keys = received.flatMap((b) => b.records.map((r) => r.key));
    expect(keys).toEqual(expect.arrayContaining(['acme/web#42', 'repo:acme/web']));
    const posted = JSON.stringify(received);
    expect(posted).not.toContain('Secret plans');
    expect(posted).not.toContain(TOKEN);
    expect(everything()).not.toContain(TOKEN);
    expect(everything()).not.toContain('Secret plans');
    for (const call of ghCalls()) {
      expect(call.tokens).toEqual([]);
      expect(['auth', 'api']).toContain(call.args[0]);
    }
  });

  it('reports a signed-out gh to Docket, then recovers', async () => {
    writeFileSync(join(tmp, 'gh-mode'), 'signed_out');
    expect((await run('once')).code).toBe(1);
    expect(received.at(-1)!.run).toMatchObject({ ok: false, error: 'gh_signed_out' });
    writeFileSync(join(tmp, 'gh-mode'), 'ok');
    expect((await run('once')).code).toBe(0);
    expect(received.at(-1)!.run).toMatchObject({ ok: true });
  });

  it('reports no network, keeps its state, and spends no gh call while Docket is down', async () => {
    writeFileSync(join(tmp, 'gh-mode'), 'network');
    expect((await run('once')).code).toBe(1);
    expect(received.at(-1)!.run).toMatchObject({ ok: false, error: 'network' });
    writeFileSync(join(tmp, 'gh-mode'), 'ok');
    docketUp = false;
    const before = ghCalls().length;
    expect((await run('once')).code).toBe(1);
    expect(ghCalls().length).toBe(before);
    const status = await run('status', '--json');
    expect(JSON.parse(status.out).sources.github.last_error).toBe('docket_error');
  });

  it('does not run a second instance', async () => {
    const release = await acquireLock(join(home, 'state'));
    const out = await run('once');
    await release();
    expect(out.code).toBe(2);
    expect(out.err).toContain('already running');
  });

  it('shows help and refuses an unknown command', async () => {
    expect((await run('help')).out).toContain('docket-sync');
    expect((await run('nonsense')).code).toBe(1);
  });
});
