import { expect, it } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const { collectWith } = await import(
  /* @vite-ignore */ pathToFileURL(join(root, 'tools', 'docket-sync', 'lib', 'github.mjs')).href
);

const NOW = Date.parse('2026-11-23T12:00:00Z');
const repo = 'acme/web';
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

it('collects exact failed queue jobs', async () => {
  const calls: string[] = [];
  const gh = {
    authStatus: async () => {},
    graphql: async () => ({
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
});
