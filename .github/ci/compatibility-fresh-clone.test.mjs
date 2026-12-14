import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const source = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const generated = 'shared/src/api/compatibility.generated.ts';

function run(cwd, command, args) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
    shell: process.platform === 'win32',
  });
  assert.equal(
    result.status,
    0,
    `${command} ${args.join(' ')} failed:\n${result.stdout ?? ''}\n${result.stderr ?? ''}`,
  );
}

test('fresh checkout generates the digest for every standalone package entry point', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'docket-compat-clone-'));
  const checkout = join(scratch, 'repo');
  try {
    run(scratch, 'git', ['clone', '--quiet', '--no-checkout', source, checkout]);
    run(checkout, 'git', ['checkout', '--quiet', '--detach', 'HEAD']);
    const path = join(checkout, generated);
    assert.equal(existsSync(path), false, 'generated module must be absent from Git');

    run(checkout, 'pnpm', ['install', '--frozen-lockfile']);
    assert.equal(existsSync(path), true, 'install must generate the module');

    const standalone = [
      ['--filter', '@docket/web', 'test', '--', 'src/lib/api.test.ts'],
      ['--filter', '@docket/server', 'test', '--', 'tests/unit/version.test.ts'],
      ['--filter', '@docket/web', 'typecheck'],
      ['--filter', '@docket/server', 'typecheck'],
      ['--filter', '@docket/web', 'build'],
    ];
    for (const args of standalone) {
      rmSync(path);
      run(checkout, 'pnpm', args);
      assert.equal(existsSync(path), true, `standalone ${args.join(' ')} must regenerate`);
    }

    writeFileSync(
      path,
      readFileSync(path, 'utf8').replace(
        /API_CONTRACT_DIGEST = '[^']+'/,
        "API_CONTRACT_DIGEST = 'stale'",
      ),
    );
    run(checkout, 'pnpm', ['--filter', '@docket/web', 'test', '--', 'src/lib/api.test.ts']);
    assert.doesNotMatch(readFileSync(path, 'utf8'), /API_CONTRACT_DIGEST = 'stale'/);
    run(checkout, 'pnpm', ['-r', 'lint']);
  } finally {
    assert.ok(resolve(checkout).startsWith(resolve(scratch) + sep));
    rmSync(scratch, { recursive: true, force: true });
  }
});
