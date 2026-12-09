import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createLocalIsolation, releaseLocalIsolation } from '../../../web/e2e/isolation.js';

const source = await import(
  /* @vite-ignore */ pathToFileURL(
    join(process.cwd(), '..', 'tools', 'docket-sync', 'sources', 'resource-register.mjs'),
  ).href
);

it('derives distinct identities and free ports for two worktrees', async () => {
  const [first, second] = await Promise.all([
    createLocalIsolation('C:/worktrees/one', 'run-one'),
    createLocalIsolation('C:/worktrees/two', 'run-two'),
  ]);
  expect(first.project).not.toBe(second.project);
  expect(first.container).not.toBe(second.container);
  expect(first.volume).not.toBe(second.volume);
  expect(first.port).not.toBe(second.port);
  expect(first.baseURL).toBe(`http://127.0.0.1:${first.port}`);
  expect(second.baseURL).toBe(`http://127.0.0.1:${second.port}`);
  releaseLocalIsolation(first);
  releaseLocalIsolation(second);
});

it('starts two isolated projects concurrently', async () => {
  const rows = new Map<string, Record<string, unknown>>();
  const docker = async (args: string[], env: Record<string, string> = {}) => {
    if (args[0] === 'info') return 'engine';
    if (args[0] === 'ps') {
      const filter = args[args.indexOf('--filter') + 1] ?? '';
      const matches = [...rows.values()].filter((row) => {
        const labels = (row.Config as { Labels: Record<string, string> }).Labels;
        if (filter.startsWith('name=')) return filter === `name=^${row.Name}$`;
        if (filter.startsWith('label=')) {
          const [key, value] = filter.slice(6).split('=');
          return labels[key ?? ''] === value;
        }
        return false;
      });
      return matches.map((row) => row.Id).join('\n');
    }
    if (args[0] === 'inspect') {
      return JSON.stringify([...rows.values()].filter((row) => row.Id === args.at(-1)));
    }
    if (args[0] === 'compose') {
      const project = args[args.indexOf('-p') + 1] ?? '';
      if (args.includes('create')) {
        const id = project.includes('one') ? 'a'.repeat(64) : 'b'.repeat(64);
        rows.set(project, {
          Id: id,
          Name: `/${env.DOCKET_E2E_CONTAINER}`,
          Created: '2026-12-09T18:00:00Z',
          Config: {
            Image: 'docket:e2e',
            Env: ['DOCKET_SEED=sample'],
            Labels: {
              [source.E2E_REQUEST_LABEL]: env.DOCKET_E2E_REQUEST_KEY,
              'com.docket.e2e.managed': '1',
              'com.docker.compose.project': project,
              'com.docker.compose.service': 'docket',
              'com.docket.e2e.worktree': env.DOCKET_E2E_WORKTREE,
              'com.docket.e2e.started': env.DOCKET_E2E_STARTED_AT,
            },
          },
          Mounts: [{ Name: env.DOCKET_E2E_VOLUME, Destination: '/data' }],
          State: { Status: 'created' },
        });
        return '';
      }
      if (args.includes('down')) {
        rows.delete(project);
        return '';
      }
    }
    if (args[0] === 'start') {
      const row = [...rows.values()].find((candidate) => candidate.Id === args[1]);
      if (!row) throw new Error('foreign container');
      row.State = { Status: 'running' };
      return '';
    }
    throw new Error(`unexpected fake Docker command: ${args[0]}`);
  };
  const first = source.createDockerHost({
    docker,
    composeFiles: ['base', 'e2e'],
    project: 'docket-e2e-one',
    containerName: 'docket-e2e-one',
    volumeName: 'docket-e2e-one-data',
    worktreePath: 'C:/worktrees/one',
    startedAt: '2026-12-09T18:00:00Z',
  });
  const second = source.createDockerHost({
    docker,
    composeFiles: ['base', 'e2e'],
    project: 'docket-e2e-two',
    containerName: 'docket-e2e-two',
    volumeName: 'docket-e2e-two-data',
    worktreePath: 'C:/worktrees/two',
    startedAt: '2026-12-09T18:00:00Z',
  });
  const [a, b] = await Promise.all([
    source.startDockerE2e({
      docket: null,
      ledger: null,
      host: first,
      intent: null,
      requestKey: 'request_one_12345678',
    }),
    source.startDockerE2e({
      docket: null,
      ledger: null,
      host: second,
      intent: null,
      requestKey: 'request_two_12345678',
    }),
  ]);
  expect(rows.size).toBe(2);
  expect(a.container_id).not.toBe(b.container_id);
  await source.stopDockerE2e({ docket: null, host: first, started: a });
  expect(rows.size).toBe(1);
  expect(rows.has('docket-e2e-two')).toBe(true);
  await source.stopDockerE2e({ docket: null, host: second, started: b });
  expect(rows.size).toBe(0);
});
