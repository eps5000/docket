import { expect, it } from 'vitest';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const cleanup = await import(
  /* @vite-ignore */ pathToFileURL(join(process.cwd(), '..', 'tools', 'docket-e2e-cleanup.mjs'))
    .href
);

it('lists every managed instance with bounded cleanup reasons', async () => {
  const docker = async (args: string[]) => {
    if (args[0] === 'ps') return ['a', 'b', 'c', 'd'].map((letter) => letter.repeat(64)).join('\n');
    if (args[0] === 'inspect') {
      const id = args.at(-1);
      const row = container(id!, id?.startsWith('b') ? '/active' : '/gone');
      if (id?.startsWith('c')) {
        row.Created = '2026-12-09T17:00:00Z';
        row.Config.Labels['com.docket.e2e.started'] = '2026-12-09T17:00:00Z';
      }
      if (id?.startsWith('d')) row.Created = '2026-12-09T09:00:01Z';
      return JSON.stringify([row]);
    }
    throw new Error('unexpected command');
  };
  const found = await cleanup.listManagedContainers({
    docker,
    now: new Date('2026-12-09T18:00:00Z'),
    pathExists: (path: string) => path === '/active',
  });
  expect(found.map((row: { reasons: string[] }) => row.reasons)).toEqual([
    [],
    ['worktree_live'],
    ['too_young'],
    ['build_window'],
  ]);
});

it('removes one old exact instance after confirmation, even in a live worktree', async () => {
  const calls: string[][] = [];
  const docker = async (args: string[]) => {
    calls.push(args);
    if (args[0] === 'inspect') return JSON.stringify([container(args.at(-1)!, '/gone')]);
    if (args[0] === 'ps' && args.includes('volume=docket-e2e-test-data')) return 'a'.repeat(64);
    if (args[0] === 'ps') return 'a'.repeat(64);
    return '';
  };
  const options = {
    docker,
    now: new Date('2026-12-09T18:00:00Z'),
    pathExists: () => true,
    confirmedStale: true,
  };
  await cleanup.removeStaleContainer('a'.repeat(64), options);
  expect(calls.some((args) => args[0] === 'rm' && args[2] === 'a'.repeat(64))).toBe(true);
  expect(calls.some((args) => args[0] === 'volume' && args[1] === 'rm')).toBe(true);
  expect(calls.some((args) => args[0] === 'image' && args[1] === 'rm')).toBe(true);
  calls.length = 0;
  await expect(
    cleanup.removeStaleContainer('a'.repeat(64), { ...options, confirmedStale: false }),
  ).rejects.toThrow('stale_confirmation_required');
  await expect(
    cleanup.removeStaleContainer('a'.repeat(64), {
      ...options,
      now: new Date('2026-12-09T09:00:00Z'),
    }),
  ).rejects.toThrow('container_not_proven_stale');
  expect(calls.some((args) => args[0] === 'rm')).toBe(false);
});

function container(id: string, worktree: string) {
  return {
    Id: id,
    Name: '/docket-e2e-test',
    Created: '2026-12-09T08:00:00Z',
    Config: {
      Image: 'docket:e2e-test',
      Env: ['DOCKET_SEED=sample'],
      Labels: {
        'com.docket.e2e.managed': '1',
        'com.docket.e2e.worktree': worktree,
        'com.docket.e2e.started': '2026-12-09T08:00:00Z',
        'com.docket.e2e.request': 'request_key_12345678',
        'com.docker.compose.project': 'docket-e2e-test',
        'com.docker.compose.service': 'docket',
      },
    },
    Mounts: [{ Name: 'docket-e2e-test-data', Destination: '/data' }],
  };
}
