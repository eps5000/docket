import { expect, it } from 'vitest';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const cleanup = await import(
  /* @vite-ignore */ pathToFileURL(join(process.cwd(), '..', 'tools', 'docket-e2e-cleanup.mjs'))
    .href
);

it('lists only old managed instances whose worktree is gone', async () => {
  const docker = async (args: string[]) => {
    if (args[0] === 'ps') return `${'a'.repeat(64)}\n${'b'.repeat(64)}`;
    if (args[0] === 'inspect') {
      const id = args.at(-1);
      return JSON.stringify([container(id!, id?.startsWith('a') ? '/gone' : '/active')]);
    }
    throw new Error('unexpected command');
  };
  const found = await cleanup.listStaleContainers({
    docker,
    now: new Date('2026-12-09T18:00:00Z'),
    pathExists: (path: string) => path === '/active',
  });
  expect(found.map((row: { id: string }) => row.id)).toEqual(['a'.repeat(64)]);
});

it('removes one exact stale container and volume, never a live worktree', async () => {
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
    pathExists: () => false,
  };
  await cleanup.removeStaleContainer('a'.repeat(64), options);
  expect(calls.some((args) => args[0] === 'rm' && args[2] === 'a'.repeat(64))).toBe(true);
  expect(calls.some((args) => args[0] === 'volume' && args[1] === 'rm')).toBe(true);
  calls.length = 0;
  await expect(
    cleanup.removeStaleContainer('a'.repeat(64), { ...options, pathExists: () => true }),
  ).rejects.toThrow('worktree_still_exists');
  expect(calls.some((args) => args[0] === 'rm')).toBe(false);
});

function container(id: string, worktree: string) {
  return {
    Id: id,
    Name: '/docket-e2e-test',
    Created: '2026-12-09T08:00:00Z',
    Config: {
      Image: 'docket:e2e',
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
