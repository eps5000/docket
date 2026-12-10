import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const webRoot = fileURLToPath(new URL('../..', import.meta.url));
const vite = fileURLToPath(new URL('../../node_modules/vite/bin/vite.js', import.meta.url));
const stamp = fileURLToPath(new URL('../../scripts/stamp-bundle.mjs', import.meta.url));

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(path) : entry.isFile() ? [path] : [];
  });
}

function stampId(dist: string, version: string) {
  execFileSync(process.execPath, [stamp, dist], {
    cwd: webRoot,
    env: { ...process.env, DOCKET_VERSION: version, VITE_DOCKET_VERSION: version },
  });
  const { web_bundle_id } = JSON.parse(readFileSync(join(dist, 'bundle.json'), 'utf8')) as {
    web_bundle_id: string;
  };
  expect(readFileSync(join(dist, 'index.html'), 'utf8')).toContain(web_bundle_id);
  return web_bundle_id;
}

it('keeps the image version out of the built web bundle', () => {
  const temp = mkdtempSync(join(tmpdir(), 'docket-bundle-'));
  try {
    const dist = join(temp, 'dist');
    const version = `DKT361_VERSION_SENTINEL_${randomBytes(12).toString('hex')}`;
    execFileSync(process.execPath, [vite, 'build', '--outDir', dist, '--emptyOutDir'], {
      cwd: webRoot,
      env: { ...process.env, DOCKET_VERSION: version, VITE_DOCKET_VERSION: version },
      timeout: 120_000,
    });
    expect(stampId(dist, version)).toMatch(/^[0-9a-f]{64}$/);
    for (const file of filesUnder(dist)) {
      expect(readFileSync(file).includes(version), file).toBe(false);
    }
    const forbidden = ['import.meta.env', 'VITE_DOCKET_VERSION'].join('.');
    for (const file of filesUnder(join(webRoot, 'src'))) {
      if (/\.[cm]?[jt]sx?$/.test(file)) expect(readFileSync(file, 'utf8')).not.toContain(forbidden);
    }
    expect(
      readFileSync(new URL('../../../docker/Dockerfile', import.meta.url), 'utf8'),
    ).not.toContain('ENV VITE_DOCKET_VERSION');
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}, 180_000);

it('changes identity when a built asset changes', () => {
  const temp = mkdtempSync(join(tmpdir(), 'docket-bundle-fixture-'));
  try {
    const make = (name: string, asset: string) => {
      const dist = join(temp, name);
      mkdirSync(join(dist, 'assets'), { recursive: true });
      writeFileSync(join(dist, 'index.html'), '<meta content="__DOCKET_WEB_BUNDLE_ID__">');
      writeFileSync(join(dist, 'assets/app.js'), asset);
      return dist;
    };
    expect(stampId(make('first', 'console.log(1)'), 'one')).not.toBe(
      stampId(make('second', 'console.log(2)'), 'one'),
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
