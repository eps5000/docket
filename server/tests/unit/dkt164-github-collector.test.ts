import { expect, it } from 'vitest';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const { collectWith, GATE_LEAF_NAMES } = await import(
  /* @vite-ignore */ pathToFileURL(join(root, 'tools', 'docket-sync', 'lib', 'github.mjs')).href
);
const { GATE_JOBS } = await import(
  /* @vite-ignore */ pathToFileURL(join(root, '.github', 'ci', 'gate.mjs')).href
);

const NOW = Date.parse('2026-11-23T12:00:00Z');
const repo = 'eps5000/docket';
const sha = 'a'.repeat(40);
const queue = {
  number: 516,
  title: 'merge queue: checking #511: DKT-164',
  state: 'OPEN',
  isDraft: false,
  headRefName: 'mergify/merge-queue/abc',
  headRefOid: sha,
  baseRefName: 'main',
  author: { login: 'mergify' },
  createdAt: '2026-11-23T10:00:00Z',
  updatedAt: '2026-11-23T11:30:00Z',
  mergedAt: null,
  body: '',
  commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE' } } }] },
};

it('imports from the installed lib-only layout and matches Docket gate job names', async () => {
  const installed = mkdtempSync(join(tmpdir(), 'dkt164-sync-install-'));
  try {
    for (const name of ['gh.mjs', 'github.mjs'])
      copyFileSync(join(root, 'tools', 'docket-sync', 'lib', name), join(installed, name));
    await expect(
      import(/* @vite-ignore */ pathToFileURL(join(installed, 'github.mjs')).href),
    ).resolves.toHaveProperty('collectWith');
  } finally {
    rmSync(installed, { recursive: true, force: true });
  }
  const required = [...new Set([...GATE_JOBS.build, ...GATE_JOBS.e2e])]
    .filter((job: string) => job !== 'e2e-shard')
    .sort();
  expect(Object.keys(GATE_LEAF_NAMES).sort()).toEqual(required);
  const ci = readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8');
  for (const name of Object.values(GATE_LEAF_NAMES))
    expect(ci, String(name)).toContain(`name: ${name}`);
  expect(ci).toContain('name: e2e shard');
});

it('collects exact failed queue jobs', async () => {
  const calls: string[] = [];
  const gh = {
    authStatus: async () => {},
    graphql: async (): Promise<unknown> => ({
      data: {
        rateLimit: { remaining: 4900, resetAt: '2026-11-23T13:00:00Z' },
        repository: {
          defaultBranchRef: { name: 'main' },
          pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [queue] },
        },
      },
    }),
    workflowRuns: async (_repo: string, filter: { branch?: string }) => {
      calls.push(`runs:${filter.branch}`);
      return {
        workflow_runs: [
          {
            id: 9001,
            run_attempt: 1,
            head_sha: sha,
            head_branch: queue.headRefName,
            name: 'ci',
            path: '.github/workflows/ci.yml',
            repository: { full_name: repo },
            html_url: `https://github.com/${repo}/actions/runs/9001`,
            event: 'pull_request',
            status: 'completed',
            conclusion: 'failure',
            updated_at: '2026-11-23T11:45:00Z',
            pull_requests: [{ number: queue.number, head: { sha } }],
          },
        ],
      };
    },
    workflowJobs: async () => ({
      total_count: 2,
      jobs: [
        {
          id: 10,
          run_id: 9001,
          head_sha: sha,
          name: 'server unit tests',
          status: 'completed',
          conclusion: 'failure',
          completed_at: '2026-11-23T11:44:00Z',
        },
        {
          id: 11,
          run_id: 9001,
          head_sha: sha,
          name: 'full-suite',
          status: 'completed',
          conclusion: 'failure',
          completed_at: '2026-11-23T11:45:00Z',
        },
      ],
    }),
    commitPulls: async () => [
      {
        number: queue.number,
        head: { sha, ref: queue.headRefName },
        base: { repo: { full_name: repo } },
      },
    ],
  };
  const collectCurrent = () =>
    collectWith(
      gh,
      {
        state: { repos: { [repo]: { main_backfill: { version: 2, phase: 'done' } } } },
        settings: { enabled: true, repos: [{ repo, projects: ['GF'] }] },
        log: () => {},
        signal: undefined,
      },
      () => NOW,
    );
  const result = await collectWith(
    gh,
    {
      state: { repos: { [repo]: { main_backfill: { version: 2, phase: 'done' } } } },
      settings: { enabled: true, repos: [{ repo, projects: ['GF'] }] },
      log: () => {},
      signal: undefined,
    },
    () => NOW,
  );
  expect(result.records).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: 'queue_inventory',
        repo,
        numbers: [516],
        nonterminal_numbers: [],
        complete: true,
      }),
      expect.objectContaining({
        kind: 'queue',
        repo,
        number: 516,
        run_id: 9001,
        status: 'failed',
        failed_jobs: [{ name: 'server unit tests', conclusion: 'failure' }],
      }),
    ]),
  );
  expect(calls).toContain(`runs:${queue.headRefName}`);

  const original = gh.workflowRuns;
  gh.workflowRuns = async (repoName, filter) => {
    const result = await original(repoName, filter);
    return {
      workflow_runs: result.workflow_runs.map((run) => ({
        ...run,
        pull_requests: [{ number: 999, head: { sha } }],
      })),
    };
  };
  const ambiguous = await collectWith(
    gh,
    {
      state: { repos: { [repo]: { main_backfill: { version: 2, phase: 'done' } } } },
      settings: { enabled: true, repos: [{ repo, projects: ['GF'] }] },
      log: () => {},
      signal: undefined,
    },
    () => NOW,
  );
  expect(ambiguous.records.some((record: { kind: string }) => record.kind === 'queue')).toBe(false);

  gh.workflowRuns = async (repoName, filter) => {
    const result = await original(repoName, filter);
    return {
      workflow_runs: result.workflow_runs.map((run) => ({ ...run, pull_requests: [] })),
    };
  };
  const linkedByCommit = await collectWith(
    gh,
    {
      state: { repos: { [repo]: { main_backfill: { version: 2, phase: 'done' } } } },
      settings: { enabled: true, repos: [{ repo, projects: ['GF'] }] },
      log: () => {},
      signal: undefined,
    },
    () => NOW,
  );
  expect(linkedByCommit.records.some((record: { kind: string }) => record.kind === 'queue')).toBe(
    true,
  );

  for (const conclusion of ['cancelled', 'skipped']) {
    gh.workflowRuns = async (repoName, filter) => {
      const result = await original(repoName, filter);
      return { workflow_runs: result.workflow_runs.map((run) => ({ ...run, conclusion })) };
    };
    const ignored = await collectCurrent();
    expect(ignored.records.some((record: { kind: string }) => record.kind === 'queue')).toBe(false);
  }
  gh.workflowRuns = async (repoName, filter) => {
    const result = await original(repoName, filter);
    return {
      workflow_runs: [result.workflow_runs[0]!, { ...result.workflow_runs[0]!, run_attempt: 2 }],
    };
  };
  const reattempted = await collectCurrent();
  expect(reattempted.records.some((record: { kind: string }) => record.kind === 'queue')).toBe(
    false,
  );

  gh.workflowRuns = async () => ({ workflow_runs: [] });
  gh.graphql = async () => ({
    data: {
      rateLimit: { remaining: 4900, resetAt: '2026-11-23T13:00:00Z' },
      repository: {
        defaultBranchRef: { name: 'main' },
        pullRequests: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [{ ...queue, state: 'CLOSED', commits: { nodes: [] } }],
        },
      },
    },
  });
  const conflictDequeue = await collectCurrent();
  expect(conflictDequeue.records.some((record: { kind: string }) => record.kind === 'queue')).toBe(
    false,
  );

  gh.graphql = async () => ({
    data: {
      rateLimit: { remaining: 4900, resetAt: '2026-11-23T13:00:00Z' },
      repository: {
        defaultBranchRef: { name: 'main' },
        pullRequests: {
          pageInfo: { hasNextPage: true, endCursor: 'next' },
          nodes: [queue],
        },
      },
    },
  });
  const pageCapped = await collectCurrent();
  expect(pageCapped.records).toEqual(
    expect.arrayContaining([expect.objectContaining({ kind: 'queue_inventory', complete: false })]),
  );
  expect(pageCapped.records.some((record: { kind: string }) => record.kind === 'queue')).toBe(
    false,
  );

  gh.graphql = async () => ({
    data: {
      rateLimit: { remaining: 400, resetAt: '2026-11-23T13:00:00Z' },
      repository: {
        defaultBranchRef: { name: 'main' },
        pullRequests: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [queue],
        },
      },
    },
  });
  const ratePaused = await collectCurrent();
  expect(ratePaused.state.paused_until).toBe('2026-11-23T13:00:00Z');
  expect(ratePaused.records.some((record: { kind: string }) => record.kind === 'queue')).toBe(
    false,
  );
});

it('caps merge-queue reads at three requests', async () => {
  const queue2 = {
    ...queue,
    number: 517,
    headRefName: 'mergify/merge-queue/def',
    headRefOid: 'b'.repeat(40),
    updatedAt: '2026-11-23T11:40:00Z',
  };
  const calls: string[] = [];
  const gh = {
    authStatus: async () => {},
    graphql: async () => ({
      data: {
        rateLimit: { remaining: 4900, resetAt: '2026-11-23T13:00:00Z' },
        repository: {
          defaultBranchRef: { name: 'main' },
          pullRequests: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [queue, queue2],
          },
        },
      },
    }),
    workflowRuns: async (_repo: string, filter: { branch: string }) => {
      calls.push('runs');
      const pr = filter.branch === queue2.headRefName ? queue2 : queue;
      return {
        workflow_runs: [
          {
            id: 9000 + pr.number,
            run_attempt: 1,
            head_sha: pr.headRefOid,
            head_branch: pr.headRefName,
            name: 'ci',
            path: '.github/workflows/ci.yml',
            repository: { full_name: repo },
            html_url: `https://github.com/${repo}/actions/runs/${9000 + pr.number}`,
            event: 'pull_request',
            status: 'completed',
            conclusion: 'failure',
            updated_at: '2026-11-23T11:45:00Z',
            pull_requests: [{ number: pr.number, head: { sha: pr.headRefOid } }],
          },
        ],
      };
    },
    workflowJobs: async () => {
      calls.push('jobs');
      return {
        total_count: 1,
        jobs: [{ name: 'server unit tests', status: 'completed', conclusion: 'failure' }],
      };
    },
  };
  await collectWith(
    gh,
    {
      state: { repos: { [repo]: { main_backfill: { version: 2, phase: 'done' } } } },
      settings: { enabled: true, repos: [{ repo, projects: ['GF'] }] },
      log: () => {},
      signal: undefined,
    },
    () => NOW,
  );
  expect(calls).toEqual(['runs', 'jobs', 'runs']);
});
