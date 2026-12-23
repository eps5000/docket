/**
 * Release versions and manifests (DKT-104, DKT-100 FR-013 to FR-015).
 * scripts/release-manifest.mjs names every build from `git describe`, so an
 * untagged build sorts above the last tag and below any next one, and writes the
 * image's /app/release.json and the GitHub Release copy that adds the digest.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { readAppManifest, readAppVersion } from '../../src/version.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SCRIPT = join(ROOT, 'scripts', 'release-manifest.mjs');
const {
  versionFromDescribe,
  compareVersions,
  parseVersion,
  buildManifest,
  releaseAsset,
  releaseTags,
  gitVersion,
  migrationsFrom,
} = await import(/* @vite-ignore */ pathToFileURL(SCRIPT).href);

const SHA = 'abc1234'.padEnd(40, '0');
const DIGEST = 'sha256:' + 'd'.repeat(64);

describe('versionFromDescribe', () => {
  it('names a build on a release tag by the tag', () => {
    expect(versionFromDescribe('v0.1.0-0-gabc1234')).toBe('0.1.0');
    expect(versionFromDescribe('v0.1.0-rc.1-0-gabc1234')).toBe('0.1.0-rc.1');
  });

  it('names a build after a release as a dev build of the next patch', () => {
    expect(versionFromDescribe('v0.1.0-3-gabc1234')).toBe('0.1.1-dev.3+gabc1234');
    expect(versionFromDescribe('v1.9.9-12-g0123abc')).toBe('1.9.10-dev.12+g0123abc');
  });

  it('names a build after a prerelease as a dev build of that prerelease', () => {
    expect(versionFromDescribe('v0.1.0-rc.1-3-gabc1234')).toBe('0.1.0-rc.1.dev.3+gabc1234');
  });

  it('refuses anything that is not a vX.Y.Z or vX.Y.Z-rc.N description', () => {
    for (const bad of ['v0.1-3-gabc1234', 'v0.1.0-beta.1-0-gabc1234', '0.1.0-0-gabc1234', '']) {
      expect(() => versionFromDescribe(bad)).toThrow(/describe/);
    }
  });
});

describe('version ordering (FR-014)', () => {
  it('sorts by semver precedence and ignores build metadata', () => {
    const sorted = [
      '0.0.1-dev.5+g1111111',
      '0.1.0-rc.1',
      '0.1.0-rc.1.dev.3+gabc1234',
      '0.1.0-rc.1.dev.10+gabc1234',
      '0.1.0-rc.2',
      '0.1.0',
      '0.1.1-dev.1+gabc1234',
      '0.1.1-dev.3+gabc1234',
      '0.1.1-rc.1',
      '0.1.1',
      '0.2.0',
      '1.0.0',
    ];
    const shuffled = [...sorted].reverse();
    expect(shuffled.sort(compareVersions)).toEqual(sorted);
    expect(compareVersions('0.1.1-dev.3+gaaaaaaa', '0.1.1-dev.3+gbbbbbbb')).toBe(0);
  });

  // Every untagged build sorts above the tag it describes from and below every
  // version that tag could be followed by, so a deploy of main is never offered
  // an older release (readiness finding 2).
  const cases: [last: string, nexts: string[]][] = [
    ['v0.1.0', ['0.1.1-rc.1', '0.1.1', '0.2.0-rc.1', '0.2.0', '1.0.0']],
    ['v0.1.0-rc.1', ['0.1.0-rc.2', '0.1.0', '0.1.1', '0.2.0']],
    ['v2.3.9', ['2.3.10-rc.1', '2.3.10', '2.4.0', '3.0.0']],
  ];
  for (const [last, nexts] of cases) {
    it(`puts builds after ${last} above it and below its successors`, () => {
      for (const n of [1, 3, 10, 250]) {
        const dev = versionFromDescribe(`${last}-${n}-gabc1234`);
        expect(compareVersions(dev, last.slice(1)), dev).toBeGreaterThan(0);
        for (const next of nexts)
          expect(compareVersions(dev, next), `${dev} < ${next}`).toBeLessThan(0);
        // More commits after the same tag is newer.
        const later = versionFromDescribe(`${last}-${n + 1}-gabc1234`);
        expect(compareVersions(later, dev)).toBeGreaterThan(0);
      }
    });
  }

  it('puts a build of a repo with no tag below the first release', () => {
    expect(compareVersions('0.0.1-dev.40+gabc1234', '0.1.0-rc.1')).toBeLessThan(0);
    expect(compareVersions('0.0.1-dev.40+gabc1234', '0.0.1-dev.39+gabc1234')).toBeGreaterThan(0);
  });

  it('refuses a version that is not semver', () => {
    for (const bad of ['1.0', 'v1.0.0', '01.0.0', '1.0.0-', '1.0.0-rc..1']) {
      expect(() => parseVersion(bad), bad).toThrow(/version/);
    }
  });
});

describe('releaseTags', () => {
  it('tags a release X.Y.Z and X.Y, and a prerelease only by its own version', () => {
    expect(releaseTags('v0.1.0')).toEqual({
      version: '0.1.0',
      tags: ['0.1.0', '0.1'],
      prerelease: false,
    });
    expect(releaseTags('v0.1.0-rc.1')).toEqual({
      version: '0.1.0-rc.1',
      tags: ['0.1.0-rc.1'],
      prerelease: true,
    });
  });

  it('refuses a tag that is not vX.Y.Z or vX.Y.Z-rc.N', () => {
    for (const bad of ['0.1.0', 'v0.1', 'v0.1.0-beta.1', 'v0.1.0-rc.1.dev.3', 'release-1']) {
      expect(() => releaseTags(bad), bad).toThrow(/tag/);
    }
  });
});

describe('gitVersion', () => {
  let dir = '';
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = '';
  });
  // A fixed identity: CI runners have none, and commits and annotated tags need one.
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  const commit = (msg: string) => git('commit', '-q', '--allow-empty', '-m', msg);

  it('reads the version from a real repository as tags are cut', () => {
    dir = mkdtempSync(join(tmpdir(), 'release-version-'));
    git('init', '-q');
    commit('one');
    commit('two');
    const short = () => git('rev-parse', '--short=7', 'HEAD');
    expect(gitVersion(dir)).toBe(`0.0.1-dev.2+g${short()}`);
    git('tag', 'v0.1.0-rc.1');
    expect(gitVersion(dir)).toBe('0.1.0-rc.1');
    commit('three');
    expect(gitVersion(dir)).toBe(`0.1.0-rc.1.dev.1+g${short()}`);
    git('tag', '-a', '-m', 'release', 'v0.1.0');
    expect(gitVersion(dir)).toBe('0.1.0');
    // A tag that isn't a version is ignored.
    commit('four');
    git('tag', 'not-a-version');
    expect(gitVersion(dir)).toBe(`0.1.1-dev.1+g${short()}`);
  });
});

describe('manifests (FR-015)', () => {
  const journal = JSON.stringify({ entries: [{ idx: 0 }, { idx: 1 }, { idx: 2 }] });

  it('builds the image manifest in a fixed key order, with no digest', () => {
    const m = buildManifest({
      version: '0.1.0-rc.1',
      commit: SHA,
      migrations: migrationsFrom(journal),
      tools: 58,
      minUpdater: '0.1.0',
    });
    expect(Object.keys(m)).toEqual(['version', 'commit', 'migrations', 'tools', 'min_updater']);
    expect(m).toEqual({
      version: '0.1.0-rc.1',
      commit: SHA,
      migrations: 3,
      tools: 58,
      min_updater: '0.1.0',
    });
    expect(m).not.toHaveProperty('digest');
  });

  it('refuses a manifest with a bad version, commit or count', () => {
    const ok = { version: '0.1.0', commit: SHA, migrations: 3, tools: 58, minUpdater: '0.1.0' };
    expect(() => buildManifest({ ...ok, version: 'v0.1.0' })).toThrow(/version/);
    expect(() => buildManifest({ ...ok, commit: 'abc' })).toThrow(/commit/);
    expect(() => buildManifest({ ...ok, migrations: 0 })).toThrow(/migrations/);
    expect(() => buildManifest({ ...ok, tools: 1.5 })).toThrow(/tools/);
    expect(() => buildManifest({ ...ok, minUpdater: 'latest' })).toThrow(/version/);
    expect(() => migrationsFrom('{"entries":[]}')).toThrow(/journal/);
  });

  it('adds the pushed digest to the Release copy, and only to it', () => {
    const image = buildManifest({
      version: '0.1.0',
      commit: SHA,
      migrations: 3,
      tools: 58,
      minUpdater: '0.1.0',
    });
    const asset = releaseAsset(image, DIGEST);
    expect(asset).toEqual({ ...image, digest: DIGEST });
    expect(image).not.toHaveProperty('digest');
    expect(() => releaseAsset(image, 'sha256:abc')).toThrow(/digest/);
    expect(() => releaseAsset({ ...image, digest: DIGEST }, DIGEST)).toThrow(/digest/);
  });

  it('writes the manifest from the build: journal migrations and the built tool list', () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-manifest-'));
    try {
      // A stand-in for server/dist: the count comes from its TOOL_LIST, not a typed number.
      const dist = join(dir, 'dist');
      mkdirSync(join(dist, 'mcp'), { recursive: true });
      writeFileSync(
        join(dist, 'mcp', 'register.js'),
        'export const TOOL_LIST = ["a","b","c","record_question_relay_discard"].map(name=>({name}));\n',
      );
      const out = join(dir, 'release.json');
      execFileSync(
        process.execPath,
        [
          SCRIPT,
          'manifest',
          '--version',
          '0.1.0-rc.1',
          '--commit',
          SHA,
          '--server-dist',
          dist,
          '--out',
          out,
        ],
        {
          cwd: ROOT,
        },
      );
      const m = JSON.parse(readFileSync(out, 'utf8'));
      const entries = JSON.parse(
        readFileSync(join(ROOT, 'server/src/db/migrations/meta/_journal.json'), 'utf8'),
      ).entries;
      expect(m).toMatchObject({
        version: '0.1.0-rc.1',
        commit: SHA,
        migrations: entries.length,
        tools: 4,
        min_updater: '0.1.1',
        ordinary_tools: ['a', 'b', 'c'],
        relay_tools: ['a', 'b', 'c', 'record_question_relay_discard'],
      });

      const asset = join(dir, 'asset.json');
      execFileSync(process.execPath, [
        SCRIPT,
        'asset',
        '--in',
        out,
        '--digest',
        DIGEST,
        '--out',
        asset,
      ]);
      expect(JSON.parse(readFileSync(asset, 'utf8'))).toEqual({ ...m, digest: DIGEST });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('APP_VERSION (FR-014)', () => {
  let dir = '';
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = '';
  });
  const file = (name: string, body: string) => {
    const p = join(dir, name);
    writeFileSync(p, body);
    return pathToFileURL(p);
  };

  it('reads the image release.json first, then package.json', () => {
    dir = mkdtempSync(join(tmpdir(), 'app-version-'));
    const release = file('release.json', JSON.stringify({ version: '0.1.0-rc.1', commit: SHA }));
    const pkg = file('package.json', JSON.stringify({ version: '0.0.0' }));
    const missing = pathToFileURL(join(dir, 'none.json'));
    expect(readAppManifest(release)).toEqual({ version: '0.1.0-rc.1', commit: SHA });
    expect(readAppVersion([release, pkg])).toBe('0.1.0-rc.1');
    expect(readAppVersion([missing, pkg])).toBe('0.0.0');
    expect(readAppVersion([file('bad.json', '{'), pkg])).toBe('0.0.0');
    expect(readAppVersion([missing])).toBe('0.0.0');
  });
});
