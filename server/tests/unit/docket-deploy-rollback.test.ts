/** DKT-105: every rollback action fails closed, with backups left in place. */
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const tool = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'tools',
  'docket-deploy',
  'lib',
);
const { rollback, recoverySteps } = await import(pathToFileURL(join(tool, 'rollback.mjs')).href);
const { previousImage } = await import(pathToFileURL(join(tool, 'swap.mjs')).href);
const old = 'ghcr.io/eps5000/docket@sha256:' + 'c'.repeat(64);
const cfg = {
  imageRepo: 'ghcr.io/eps5000/docket',
  composeDir: 'C:/proof',
  composeFiles: ['compose.yaml', 'compose.override.yaml'],
  service: 'docket-proof',
  container: 'docket-proof',
  volume: 'docket-proof-data',
  stateDir: 'C:/state',
  url: 'http://127.0.0.1:7431',
};

function host(failAt = '') {
  const calls: string[] = [];
  const files: Record<string, string> = {};
  const sys = {
    now: () => 1_796_000_000_000,
    mkdirp: () => {},
    writeFile: (p: string, value: string) => {
      files[p] = value;
    },
    run: async (cmd: string, args: string[]) => {
      const action = args.includes('stop')
        ? 'stop'
        : args.includes('restore')
          ? 'restore'
          : args.includes('up')
            ? 'start'
            : '';
      calls.push(`${cmd} ${args.join(' ')}`);
      return action === failAt
        ? { code: 1, stdout: '', stderr: `${action} failed` }
        : { code: 0, stdout: '', stderr: '' };
    },
  };
  return { sys, calls, files };
}

describe('rollback with the previous digest', () => {
  it('reports a pin-write failure before touching the container', async () => {
    const h = host();
    const sys = {
      ...h.sys,
      writeFile: () => {
        throw new Error('disk full');
      },
    };
    await expect(
      rollback(sys, cfg, {
        previousRef: old,
        archive: 'before.tar.gz',
        verify: async () => {},
      }),
    ).rejects.toMatchObject({ stage: 'pin' });
    expect(h.calls).toEqual([]);
  });

  it('stops, restores offline on the previous image, starts and verifies in order', async () => {
    const h = host();
    let verified = false;
    const receipt = await rollback(h.sys, cfg, {
      previousRef: old,
      archive: 'before.tar.gz',
      verify: async () => {
        verified = true;
      },
    });
    expect(
      h.calls.map((s: string) =>
        s.includes(' stop ') ? 'stop' : s.includes(' restore ') ? 'restore' : 'start',
      ),
    ).toEqual(['stop', 'restore', 'start']);
    expect(h.calls[1]).toContain(
      '--entrypoint docket docket-proof restore /data/backups/before.tar.gz',
    );
    expect(h.calls[0]).toContain('docket-proof');
    expect(Object.values(h.files)[0]).toContain(`image: ${old}`);
    expect(receipt).toMatchObject({ previous_image: old, backup: 'before.tar.gz' });
    expect(verified).toBe(true);
    expect(h.calls.every((s: string) => !s.includes('volume rm') && !s.includes('backup rm'))).toBe(
      true,
    );
  });

  for (const failed of ['stop', 'restore', 'start', 'verify']) {
    it(`stops at a failed ${failed} without deleting backups`, async () => {
      const h = host(failed);
      await expect(
        rollback(h.sys, cfg, {
          previousRef: old,
          archive: 'before.tar.gz',
          verify: async () => {
            if (failed === 'verify') throw new Error('old tools mismatch');
          },
        }),
      ).rejects.toMatchObject({ stage: failed });
      expect(h.calls.some((s: string) => s.includes('volume rm') || s.includes('backup rm'))).toBe(
        false,
      );
      expect(h.calls.length).toBe(
        ['stop', 'restore', 'start', 'verify'].indexOf(failed) + (failed === 'verify' ? 0 : 1),
      );
    });
  }

  it('gives bounded manual recovery actions with the exact restore point', () => {
    expect(recoverySteps(cfg, old, 'before.tar.gz').join(' ')).toContain(
      '/data/backups/before.tar.gz',
    );
  });

  it('resolves an old tag to its immutable repository digest', async () => {
    const h = host();
    const sys = {
      ...h.sys,
      run: async (_cmd: string, args: string[]) => ({
        code: 0,
        stdout:
          args[0] === 'inspect'
            ? args.at(-1) === '{{.Image}}'
              ? 'sha256:oldid'
              : 'ghcr.io/eps5000/docket:main'
            : JSON.stringify([old]),
        stderr: '',
      }),
    };
    expect(await previousImage(sys, cfg)).toEqual({ id: 'sha256:oldid', ref: old });
  });
});
