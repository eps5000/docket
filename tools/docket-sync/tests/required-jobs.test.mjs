import assert from 'node:assert/strict';
import { it } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildMatrix, SHARDS } from '../../../.github/ci/plan.mjs';
import { collectWith, GATE_LEAF_NAMES, requiredJob } from '../lib/github.mjs';

const NOW = Date.parse('2026-12-14T12:00:00Z');
const repo = 'eps5000/docket';
const sha = 'a'.repeat(40);
const queue = {
  number: 1100,
  title: 'merge queue: DKT-704',
  state: 'OPEN',
  isDraft: false,
  headRefName: 'mergify/merge-queue/dkt704',
  headRefOid: sha,
  baseRefName: 'main',
  author: { login: 'mergify' },
  createdAt: '2026-12-14T10:00:00Z',
  updatedAt: '2026-12-14T11:30:00Z',
  mergedAt: null,
  body: '',
  commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE' } } }] },
};

const ci = readFileSync(
  fileURLToPath(new URL('../../../.github/workflows/ci.yml', import.meta.url)),
  'utf8',
);

function jobBlock(id) {
  const lines = ci.split('\n');
  const start = lines.findIndex((line) => line === `  ${id}:`);
  assert.notEqual(start, -1, `${id} exists in ci.yml`);
  const end = lines.findIndex((line, index) => index > start && /^  [\w-]+:/.test(line));
  return lines.slice(start, end < 0 ? undefined : end).join('\n');
}

function matrixValues(block, key) {
  const match = block.match(new RegExp(`^        ${key}: \\[([^\\]]+)\\]$`, 'm'));
  assert.ok(match, `${key} matrix exists in ci.yml`);
  return match[1].split(',').map((value) => Number(value.trim()));
}

function renderedJobName(block, values) {
  const match = block.match(/^    name: (.+)$/m);
  assert.ok(match, 'job has a name in ci.yml');
  return match[1].replace(/\$\{\{\s*matrix\.(\w+)\s*\}\}/g, (_, key) => {
    assert.ok(key in values, `matrix value ${key} is supplied`);
    return String(values[key]);
  });
}

it('recognizes every actual required job name expanded from ci.yml', () => {
  const integration = jobBlock('server-integration');
  const contract = jobBlock('contract');
  const noNetwork = jobBlock('contract-no-network');
  const e2e = jobBlock('e2e-shard');
  const specs = Array.from({ length: SHARDS }, (_, index) => `probe-${index}.spec.ts`);
  const timings = Object.fromEntries(specs.map((spec) => [spec, 90]));
  const browserMatrix = buildMatrix(specs, timings, SHARDS);
  assert.equal(browserMatrix.length, SHARDS);
  const fixedNames = Object.entries(GATE_LEAF_NAMES)
    .filter(([id]) => !['server-integration', 'contract', 'contract-no-network'].includes(id))
    .map(([id, expected]) => {
      const actual = renderedJobName(jobBlock(id), {});
      assert.equal(actual, expected, `${id} matches the sync gate map`);
      return actual;
    });
  const names = [
    ...fixedNames,
    ...matrixValues(integration, 'part').map((part) => renderedJobName(integration, { part })),
    ...matrixValues(contract, 'shard').map((shard) => renderedJobName(contract, { shard })),
    ...matrixValues(noNetwork, 'part').map((part) => renderedJobName(noNetwork, { part })),
    ...browserMatrix.map((row) => renderedJobName(e2e, row)),
  ];
  for (const name of names) assert.equal(requiredJob(name), true, name);
});

async function failedQueueJob(name) {
  const gh = {
    authStatus: async () => {},
    graphql: async () => ({
      data: {
        rateLimit: { remaining: 4900, resetAt: '2026-12-14T13:00:00Z' },
        repository: {
          defaultBranchRef: { name: 'main' },
          pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [queue] },
        },
      },
    }),
    workflowRuns: async () => ({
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
          updated_at: '2026-12-14T11:45:00Z',
          pull_requests: [{ number: queue.number, head: { sha } }],
        },
      ],
    }),
    workflowJobs: async () => ({
      total_count: 2,
      jobs: [
        {
          id: 10,
          run_id: 9001,
          head_sha: sha,
          name,
          status: 'completed',
          conclusion: 'failure',
          completed_at: '2026-12-14T11:44:00Z',
        },
        {
          id: 11,
          run_id: 9001,
          head_sha: sha,
          name: 'full-suite',
          status: 'completed',
          conclusion: 'failure',
          completed_at: '2026-12-14T11:45:00Z',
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
      state: { repos: { [repo]: { main_backfill: { version: 3, phase: 'done' } } } },
      settings: { enabled: true, repos: [{ repo, projects: ['DKT'] }] },
      log: () => {},
      signal: undefined,
    },
    () => NOW,
  );
  return result.records.find((record) => record.kind === 'queue');
}

it('attributes a failed matrix part of every required job to that part', async () => {
  for (const name of [
    'API and MCP contract (shard 2 of 2)',
    'Contract suite with no network (part 2 of 2)',
    'server integration tests (1/2)',
    'e2e shard 3 of 4',
  ]) {
    const record = await failedQueueJob(name);
    assert.deepEqual(record?.failed_jobs, [{ name, conclusion: 'failure' }], name);
  }
});
