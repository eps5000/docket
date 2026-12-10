import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const webRoot = fileURLToPath(new URL('../..', import.meta.url));
const vite = fileURLToPath(new URL('../../node_modules/vite/bin/vite.js', import.meta.url));
const stamp = fileURLToPath(new URL('../../scripts/stamp-bundle.mjs', import.meta.url));

it('keeps one web-bundle identity across two DOCKET_VERSION image builds', () => {
  const temp = mkdtempSync(join(tmpdir(), 'docket-bundle-'));
  try {
    const ids = ['0.4.1-dev.1+g1111111', '0.4.1-dev.2+g2222222'].map((version, i) => {
      const dist = join(temp, `build-${i}`);
      execFileSync(process.execPath, [vite, 'build', '--outDir', dist], {
        cwd: webRoot,
        env: { ...process.env, DOCKET_VERSION: version, VITE_DOCKET_VERSION: version },
        timeout: 120_000,
      });
      execFileSync(process.execPath, [stamp, dist], { cwd: webRoot });
      const { web_bundle_id } = JSON.parse(readFileSync(join(dist, 'bundle.json'), 'utf8')) as {
        web_bundle_id: string;
      };
      expect(readFileSync(join(dist, 'index.html'), 'utf8')).toContain(web_bundle_id);
      return web_bundle_id;
    });
    expect(ids[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(ids[1]).toBe(ids[0]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}, 180_000);
