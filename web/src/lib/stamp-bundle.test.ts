import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const webRoot = fileURLToPath(new URL('../..', import.meta.url));
const vite = fileURLToPath(new URL('../../node_modules/vite/bin/vite.js', import.meta.url));
const stamp = fileURLToPath(new URL('../../scripts/stamp-bundle.mjs', import.meta.url));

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

it('keeps one identity when a built web bundle is stamped for two image versions', () => {
  const temp = mkdtempSync(join(tmpdir(), 'docket-bundle-'));
  try {
    const raw = join(temp, 'raw');
    execFileSync(process.execPath, [vite, 'build', '--outDir', raw, '--emptyOutDir'], {
      cwd: webRoot,
      env: { ...process.env, DOCKET_VERSION: '0.4.1-dev.1+g1111111' },
      timeout: 120_000,
    });
    const ids = ['0.4.1-dev.1+g1111111', '0.4.1-dev.2+g2222222'].map((version, i) => {
      const dist = join(temp, `build-${i}`);
      cpSync(raw, dist, { recursive: true });
      return stampId(dist, version);
    });
    expect(ids[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(ids[1]).toBe(ids[0]);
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
