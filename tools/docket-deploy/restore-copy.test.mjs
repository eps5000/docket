import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

const SCRIPT = fileURLToPath(new URL('./restore-copy.mjs', import.meta.url));

test('restore-copy rejects output aliases before Docker and preserves the backup', () => {
  const root = mkdtempSync(join(tmpdir(), 'dkt265-restore-alias-'));
  try {
    const sourceDir = join(root, 'source');
    mkdirSync(sourceDir);
    const backup = join(sourceDir, 'verified.tar.gz');
    writeFileSync(backup, 'verified backup archive');
    const originalHash = createHash('sha256').update(readFileSync(backup)).digest('hex');
    const aliasDir = join(root, 'junction');
    symlinkSync(sourceDir, aliasDir, process.platform === 'win32' ? 'junction' : 'dir');
    const symlink = join(root, 'backup-link');
    symlinkSync(backup, symlink, 'file');
    const hardlink = join(root, 'backup-hardlink');
    linkSync(backup, hardlink);
    const preload = join(root, 'block-docker.mjs');
    const marker = join(root, 'docker-called');
    writeFileSync(
      preload,
      [
        "import childProcess from 'node:child_process';",
        "import { syncBuiltinESMExports } from 'node:module';",
        "import { writeFileSync } from 'node:fs';",
        "childProcess.execFileSync = () => { writeFileSync(process.env.DOCKER_MARKER, 'called'); throw new Error('Docker called'); };",
        'syncBuiltinESMExports();',
      ].join('\n'),
    );

    const cases = [
      ['same path', backup],
      ['file symlink', symlink],
      ['file hardlink', hardlink],
      ['junction', join(aliasDir, 'report.json')],
      ['nested source directory', join(sourceDir, 'reports', 'report.json')],
      ...(process.platform === 'win32' ? [['different case', backup.toUpperCase()]] : []),
    ];
    for (const [name, output] of cases) {
      const result = spawnSync(
        process.execPath,
        [
          SCRIPT,
          '--backup',
          backup,
          '--image',
          'dkt265-test:latest',
          '--port',
          '7439',
          '--output',
          output,
        ],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
            DOCKER_MARKER: marker,
          },
        },
      );
      assert.equal(result.status, 1, `${name}: ${result.stderr}`);
      assert.match(result.stderr, /backup source|backup archive/i, name);
      assert.equal(existsSync(marker), false, `${name}: Docker must not be called`);
      assert.equal(
        createHash('sha256').update(readFileSync(backup)).digest('hex'),
        originalHash,
        `${name}: verified archive changed`,
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
