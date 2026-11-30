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
  let now = 1_796_000_000_000;
  const sys = {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
    },
    mkdirp: () => {},
    writeFile: (p: string, value: string) => {
      files[p] = value;
    },
    run: async (cmd: string, args: string[]) => {
      calls.push(`${cmd} ${args.join(' ')}`);
      if (args[0] === 'inspect') return { code: 0, stdout: 'false exited 137\n', stderr: '' };
      if (args[0] === 'ps') return { code: 0, stdout: '', stderr: '' };
      if (args[0] === 'run' && args.includes('node'))
        return { code: 0, stdout: '{"exists":false}\n', stderr: '' };
      const action = args.includes('stop')
        ? 'stop'
        : args.includes('restore')
          ? 'restore'
          : args.includes('up')
            ? 'start'
            : '';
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
      h.calls
        .filter((s: string) => s.includes('compose'))
        .map((s: string) =>
          s.includes(' stop ') ? 'stop' : s.includes(' restore ') ? 'restore' : 'start',
        ),
    ).toEqual(['stop', 'restore', 'start']);
    expect(h.calls.find((s: string) => s.includes(' restore '))).toContain(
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
      expect(h.calls.filter((s: string) => s.includes('compose')).length).toBe(
        ['stop', 'restore', 'start', 'verify'].indexOf(failed) + (failed === 'verify' ? 0 : 1),
      );
    });
  }

  it('waits out a fresh lock after an exit 137 before restoring the backup', async () => {
    const h = host();
    const stoppedAt = h.sys.now();
    const steps: string[] = [];
    const sys = {
      ...h.sys,
      sleep: async (ms: number) => {
        steps.push(`wait ${ms}`);
        await h.sys.sleep(ms);
      },
      run: async (cmd: string, args: string[]) => {
        if (args[0] === 'run' && args.includes('node')) {
          steps.push('lock probe');
          return {
            code: 0,
            stdout: JSON.stringify({
              exists: true,
              heartbeat_at: new Date(stoppedAt).toISOString(),
            }),
            stderr: '',
          };
        }
        if (args.includes('restore')) steps.push('restore');
        return h.sys.run(cmd, args);
      },
    };
    await rollback(sys, cfg, {
      previousRef: old,
      archive: 'before.tar.gz',
      verify: async () => {},
    });
    expect(sys.now() - stoppedAt).toBeGreaterThanOrEqual(60_000);
    expect(sys.now() - stoppedAt).toBeLessThanOrEqual(70_000);
    expect(steps.indexOf('restore')).toBeGreaterThan(steps.lastIndexOf('lock probe'));
    expect(steps.some((s) => s.startsWith('wait '))).toBe(true);
  });

  it('holds if a lock stays fresh beyond the bound and never restores while another container uses the volume', async () => {
    const h = host();
    const sys = {
      ...h.sys,
      run: async (cmd: string, args: string[]) => {
        if (args[0] === 'run' && args.includes('node'))
          return {
            code: 0,
            stdout: JSON.stringify({
              exists: true,
              heartbeat_at: new Date(h.sys.now()).toISOString(),
            }),
            stderr: '',
          };
        return h.sys.run(cmd, args);
      },
    };
    await expect(
      rollback(sys, cfg, { previousRef: old, archive: 'before.tar.gz', verify: async () => {} }),
    ).rejects.toThrow(/server\.lock.*fresh.*70/);
    expect(h.sys.now() - 1_796_000_000_000).toBeLessThanOrEqual(70_000);
    expect(h.calls.some((s) => s.includes(' restore ') || s.includes(' up '))).toBe(false);

    const occupied = host();
    await expect(
      rollback(
        {
          ...occupied.sys,
          run: async (cmd: string, args: string[]) =>
            args[0] === 'ps'
              ? { code: 0, stdout: 'other-docket\n', stderr: '' }
              : occupied.sys.run(cmd, args),
        },
        cfg,
        { previousRef: old, archive: 'before.tar.gz', verify: async () => {} },
      ),
    ).rejects.toThrow(/running container.*docket-proof-data/);
    expect(occupied.calls.some((s) => s.includes(' restore ') || s.includes(' up '))).toBe(false);
  });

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
