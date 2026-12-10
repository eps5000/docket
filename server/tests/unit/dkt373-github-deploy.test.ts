import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { githubDeploymentRecord } from '@docket/shared';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const { collectWith } = await import(
  /* @vite-ignore */ pathToFileURL(join(root, 'tools/docket-sync/lib/github.mjs')).href
);
const { forServer } = await import(
  /* @vite-ignore */ pathToFileURL(join(root, 'tools/docket-sync/lib/runner.mjs')).href
);
const repo = 'eps5000/gameflow-app';
const environment = 'gameflow-dev';
const sha = 'b'.repeat(40);
const now = Date.parse('2026-11-06T11:00:00Z');

it('collects only a successful named-environment deployment and gates it for older servers', async () => {
  const calls: number[] = [];
  const gh = {
    authStatus: async () => {},
    graphql: async () => ({
      data: {
        rateLimit: { remaining: 4900, resetAt: '2026-11-06T12:00:00Z' },
        repository: {
          defaultBranchRef: { name: 'main' },
          pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
        },
      },
    }),
    deployments: async () => [
      { id: 22, sha: 'c'.repeat(40), environment },
      { id: 21, sha, environment },
    ],
    deploymentStatuses: async (_repo: string, id: number) => {
      calls.push(id);
      return [{ state: id === 22 ? 'failure' : 'success', created_at: '2026-11-06T10:08:26Z' }];
    },
  };
  const result = await collectWith(
    gh,
    {
      state: { repos: { [repo]: { main_backfill: { version: 3, phase: 'done' } } } },
      settings: { enabled: true, repos: [{ repo, projects: ['GF'], environments: [environment] }] },
      log: () => {},
      signal: undefined,
    },
    () => now,
  );
  expect(calls).toEqual([22, 21]);
  const deployment = result.records.find((r: { kind: string }) => r.kind === 'deployment');
  expect(deployment).toMatchObject({ repo, environment, sha, deployment_id: 21 });
  expect(githubDeploymentRecord.safeParse(deployment).success).toBe(true);
  expect(forServer(deployment, 'github', { githubDeployments: false })).toBeNull();
  expect(forServer(deployment, 'github', { githubDeployments: true })).toBe(deployment);
});

it('emits no receipt for a red post-merge deployment run', async () => {
  const gh = {
    authStatus: async () => {},
    graphql: async () => ({
      data: {
        rateLimit: { remaining: 4900, resetAt: '2026-11-06T12:00:00Z' },
        repository: {
          defaultBranchRef: { name: 'main' },
          pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
        },
      },
    }),
    deployments: async () => [{ id: 22, sha, environment }],
    deploymentStatuses: async () => [{ state: 'failure', created_at: '2026-11-06T09:35:00Z' }],
  };
  const result = await collectWith(
    gh,
    {
      state: { repos: { [repo]: { main_backfill: { version: 3, phase: 'done' } } } },
      settings: { enabled: true, repos: [{ repo, projects: ['GF'], environments: [environment] }] },
      log: () => {},
      signal: undefined,
    },
    () => now,
  );
  expect(result.records.filter((r: { kind: string }) => r.kind === 'deployment')).toEqual([]);
});
