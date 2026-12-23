import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const load = (name: string) =>
  import(/* @vite-ignore */ pathToFileURL(join(root, 'tools/docket-deploy/lib', name)).href);
const { compareVersions, newerThan } = await load('version.mjs');
const { checkReleases, verifyRequestedRelease } = await load('releases.mjs');
const { reportReleaseCheck } = await load('docket-api.mjs');
const { expectedAt } = await load('expect.mjs');
const { main, parseArgs } = await import(
  /* @vite-ignore */ pathToFileURL(join(root, 'tools/docket-deploy/docket-deploy.mjs')).href
);

const legacyNames = Array.from({ length: 58 }, (_, i) => 'tool_' + i);
const runningCommit = 'a'.repeat(40);
const releaseCommit = 'b'.repeat(40);
const digest = `sha256:${'c'.repeat(64)}`;
const manifest = (version = '0.1.0-rc.1', commit = releaseCommit, d = digest) => ({
  version,
  commit,
  migrations: 41,
  tools: 58,
  min_updater: '0.1.0',
  digest: d,
});
const release = (version = '0.1.0-rc.1', id = 1) => ({
  tag_name: `v${version}`,
  draft: false,
  prerelease: version.includes('-'),
  html_url: `https://github.com/eps5000/docket/releases/tag/v${version}`,
  published_at: '2026-11-30T00:00:00Z',
  assets: [{ id, name: 'release.json', browser_download_url: `https://github.com/assets/${id}` }],
});

function fake({
  runningVersion = '0.1.0-rc.1.dev.3+gabc1234',
  runningSha = runningCommit,
  releases = [release()],
  assets = { 1: manifest() } as Record<number, object>,
  actualDigest = digest,
  compareStatus = 'ahead',
  offline = false,
} = {}) {
  const calls: string[] = [];
  const sys = {
    platform: 'win32',
    now: () => Date.parse('2026-11-30T03:00:00Z'),
    out: (s: string) => calls.push(s),
    async run(cmd: string, args: string[]) {
      const line = `${cmd} ${args.join(' ')}`;
      calls.push(line);
      if (offline && cmd === 'gh') return { code: 1, stdout: '', stderr: 'offline' };
      if (line.includes('exec') && line.includes('release.json'))
        return {
          code: 0,
          stdout: JSON.stringify({ version: runningVersion, commit: runningSha }),
          stderr: '',
        };
      if (line.includes('/releases?'))
        return { code: 0, stdout: JSON.stringify([releases]), stderr: '' };
      if (line.includes('/compare/'))
        return { code: 0, stdout: JSON.stringify({ status: compareStatus }), stderr: '' };
      if (line.includes('imagetools'))
        return { code: 0, stdout: JSON.stringify(actualDigest), stderr: '' };
      if (line.includes('tools-list.json?ref=' + releaseCommit))
        return {
          code: 0,
          stdout: JSON.stringify(legacyNames.map((name) => ({ name }))),
          stderr: '',
        };
      if (line.includes('docker run'))
        return {
          code: 0,
          stdout: JSON.stringify({ ...manifest(), digest: undefined }),
          stderr: '',
        };
      return { code: 1, stdout: '', stderr: `unexpected: ${line}` };
    },
    async http(url: string) {
      calls.push(url);
      const id = Number(url.split('/').pop());
      return { status: 200, text: JSON.stringify(assets[id]) };
    },
  };
  return { sys, calls };
}

const cfg = {
  container: 'docket-proof',
  imageRepo: 'ghcr.io/eps5000/docket',
  githubRepo: 'eps5000/docket',
};

describe('release ordering and verification', () => {
  it('orders semver, including a dev build between its prior tag and next release', () => {
    expect(compareVersions('0.1.0', '0.1.0-rc.1')).toBeGreaterThan(0);
    expect(compareVersions('0.1.1-dev.3+gabc', '0.1.0')).toBeGreaterThan(0);
    expect(compareVersions('0.1.1-dev.3+gabc', '0.1.1')).toBeLessThan(0);
    expect(newerThan('0.1.0', '0.1.1-dev.3+gabc')).toBe(false);
  });

  it('offers a release on the running commit, even when the dev version is older', async () => {
    const h = fake({
      runningSha: releaseCommit,
      compareStatus: 'identical',
      releases: [release('0.1.0')],
      assets: { 1: manifest('0.1.0') },
    });
    const found = await checkReleases(h.sys, cfg, { includePrereleases: true });
    expect(found.available.map((r: { version: string }) => r.version)).toEqual(['0.1.0']);
  });

  it('offers nothing older than a dev build after v0.1.0', async () => {
    const h = fake({
      runningVersion: '0.1.1-dev.3+gabc',
      releases: [release('0.1.0', 1)],
      assets: { 1: manifest('0.1.0') },
    });
    expect((await checkReleases(h.sys, cfg)).available).toEqual([]);
    await expect(verifyRequestedRelease(h.sys, cfg, '0.1.0')).rejects.toMatchObject({
      code: 'not_newer',
    });
  });

  it('does not offer a higher version from an unrelated commit', async () => {
    const h = fake({
      runningVersion: '0.1.0',
      releases: [release('0.2.0')],
      assets: { 1: manifest('0.2.0') },
      compareStatus: 'diverged',
    });
    expect((await checkReleases(h.sys, cfg)).available).toEqual([]);
    expect((await checkReleases(h.sys, cfg)).check.ok).toBe(true);
    await expect(verifyRequestedRelease(h.sys, cfg, '0.2.0')).rejects.toMatchObject({
      code: 'not_descendant',
    });
  });

  it('offers a prerelease only when enabled and reports it with its notes link', async () => {
    const h = fake({ runningVersion: '0.0.1-dev.3' });
    expect((await checkReleases(h.sys, cfg)).available).toEqual([]);
    const result = await checkReleases(h.sys, cfg, { includePrereleases: true });
    expect(result.available[0]).toMatchObject({
      version: '0.1.0-rc.1',
      notes_url: 'https://github.com/eps5000/docket/releases/tag/v0.1.0-rc.1',
      commit: releaseCommit,
    });
    const sent: { url?: string; body?: Record<string, unknown> } = {};
    await reportReleaseCheck(
      {
        platform: 'win32',
        http: async (url: string, init: { body: string }) => {
          sent.url = url;
          sent.body = JSON.parse(init.body);
          return { status: 200, text: '{"recorded":true}' };
        },
      },
      { ...cfg, url: 'http://127.0.0.1:7431' },
      result,
    );
    expect(sent.url).toBe('http://127.0.0.1:7431/api/updater/report');
    expect(sent.body).toMatchObject({
      updater: { version: '0.1.1', host: 'windows' },
      available: result.available,
      check: result.check,
    });
  });

  it('reports an offline check with an empty list and failure code', async () => {
    const h = fake({ offline: true });
    const result = await checkReleases(h.sys, cfg);
    let body: Record<string, unknown> = {};
    await reportReleaseCheck(
      {
        platform: 'linux',
        http: async (_: string, init: { body: string }) => {
          body = JSON.parse(init.body);
          return { status: 200, text: '{}' };
        },
      },
      { ...cfg, url: 'http://127.0.0.1:7431' },
      result,
    );
    expect(body).toMatchObject({
      updater: { host: 'linux' },
      available: [],
      check: { ok: false, error: 'github_unavailable' },
    });
  });

  it('runs releases --report against the configured proof URL', async () => {
    const h = fake({ runningVersion: '0.0.1-dev.3' });
    const sys = {
      ...h.sys,
      env: {},
      readFile: () =>
        JSON.stringify({
          container: 'docket-proof',
          url: 'http://127.0.0.1:7431',
          includePrereleases: true,
        }),
    };
    expect(parseArgs(['releases', '--report']).opts.report).toBe(true);
    expect(await main(['releases', '--report', '--config', 'C:/cfg/config.json'], sys)).toBe(0);
    expect(h.calls).toContain('http://127.0.0.1:7431/api/updater/report');
    expect(JSON.parse(h.calls.at(-1)!).available[0].version).toBe('0.1.0-rc.1');
  });

  it('refuses unpublished, hidden prerelease, and mismatched GHCR digest', async () => {
    const h = fake();
    await expect(
      verifyRequestedRelease(h.sys, cfg, '0.2.0', { includePrereleases: true }),
    ).rejects.toMatchObject({ code: 'not_published' });
    await expect(verifyRequestedRelease(h.sys, cfg, '0.1.0-rc.1')).rejects.toMatchObject({
      code: 'prerelease_disabled',
    });
    const bad = fake({ runningVersion: '0.0.1-dev.3', actualDigest: `sha256:${'d'.repeat(64)}` });
    await expect(
      verifyRequestedRelease(bad.sys, cfg, '0.1.0-rc.1', { includePrereleases: true }),
    ).rejects.toMatchObject({ code: 'digest_mismatch' });
  });

  it('reports a timed failed check when GitHub is offline', async () => {
    const h = fake({ offline: true });
    const result = await checkReleases(h.sys, cfg);
    expect(result).toEqual({
      available: [],
      check: { at: '2026-11-30T03:00:00.000Z', ok: false, error: 'github_unavailable' },
    });
  });

  it('pairs legacy image counts with commit-pinned tool names', async () => {
    const h = fake();
    expect(
      await expectedAt(h.sys, cfg, releaseCommit, { imageRef: `ghcr.io/eps5000/docket@${digest}` }),
    ).toEqual({ migrations: 41, tools: 58, ordinary_tools: legacyNames, relay_tools: legacyNames });
    expect(h.calls.some((c) => c.includes('docker run'))).toBe(true);
  });
});
