import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { verifyCompatibilityChanges } from './api-compatibility-guard.js';

const repos: string[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) rmSync(repo, { recursive: true, force: true });
});

function git(repo: string, ...args: string[]) {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
}

function write(repo: string, path: string, value: string) {
  const full = join(repo, path);
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, value);
}

function fixture() {
  const repo = mkdtempSync(join(tmpdir(), 'docket-api-compat-'));
  repos.push(repo);
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.name', 'Compatibility Test');
  git(repo, 'config', 'user.email', 'compatibility@example.invalid');
  git(repo, 'config', 'core.autocrlf', 'false');
  write(repo, 'shared/src/api/index.ts', "export * from './a.js';\nexport * from './b.js';\n");
  write(repo, 'shared/src/api/a.ts', 'export const a = 0;\n');
  write(repo, 'shared/src/api/b.ts', 'export const b = 0;\n');
  write(repo, 'shared/src/api/compatibility.ts', '// immutable ledger loader\n');
  write(repo, 'shared/src/api/compatibility/history.json', '[{"version":1,"digest":"baseline"}]\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'baseline');
  return { repo, base: git(repo, 'rev-parse', 'HEAD') };
}

const missingEntry = (source: string) =>
  `No compatibility entry classifies ${source}; add shared/src/api/compatibility/dkt-<ticket>.json with sources including ${source} in the commit that changes it`;

it('merges independent API classifications in both orders and rejects an unclassified change', () => {
  const { repo, base } = fixture();
  for (const [branch, source] of [
    ['branch-a', 'a'],
    ['branch-b', 'b'],
  ] as const) {
    git(repo, 'checkout', '-qb', branch, base);
    write(repo, `shared/src/api/${source}.ts`, `export const ${source} = 1;\n`);
    write(
      repo,
      `shared/src/api/compatibility/${branch}.json`,
      JSON.stringify({
        version: 1,
        compatible_reason: `${branch} is additive`,
        sources: [`api/${source}.ts`],
      }),
    );
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', branch);
  }

  for (const [first, second] of [
    ['branch-a', 'branch-b'],
    ['branch-b', 'branch-a'],
  ] as const) {
    git(repo, 'checkout', '-qb', `merged-${first}`, base);
    git(repo, 'merge', '--no-ff', '-qm', `merge ${first}`, first);
    git(repo, 'merge', '--no-ff', '-qm', `merge ${second}`, second);
    expect(verifyCompatibilityChanges(repo, base)).toEqual([]);
    expect(readFileSync(join(repo, 'shared/src/api/a.ts'), 'utf8')).toContain('a = 1');
    expect(readFileSync(join(repo, 'shared/src/api/b.ts'), 'utf8')).toContain('b = 1');
  }

  git(repo, 'checkout', '-qb', 'unclassified', base);
  write(repo, 'shared/src/api/a.ts', 'export const a = 2;\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'missing classification');
  expect(verifyCompatibilityChanges(repo, base)).toContain(missingEntry('api/a.ts'));
}, 15_000);

it('requires a reason at the existing version and accepts a bump for an incompatible change', () => {
  const { repo, base } = fixture();
  git(repo, 'checkout', '-qb', 'incompatible', base);
  write(repo, 'shared/src/api/a.ts', 'export const a = 3;\n');
  const entry = 'shared/src/api/compatibility/incompatible.json';
  write(repo, entry, JSON.stringify({ version: 1, sources: ['api/a.ts'] }));
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'unexplained same-version change');
  expect(verifyCompatibilityChanges(repo, base)).toContain(
    `${entry} needs a compatible reason or version bump`,
  );
  write(repo, entry, JSON.stringify({ version: 2, sources: ['api/a.ts'] }));
  git(repo, 'add', '.');
  git(repo, 'commit', '--amend', '--no-edit', '-q');
  expect(verifyCompatibilityChanges(repo, base)).toEqual([]);
});

it('does not let one entry cover an unrelated concurrent edit to the same source', () => {
  const { repo } = fixture();
  const source = 'shared/src/api/a.ts';
  const original = 'export const a = 0;\n\n\n\n\nexport const a2 = 0;\n';
  write(repo, source, original);
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'two independent declarations');
  const base = git(repo, 'rev-parse', 'HEAD');

  git(repo, 'checkout', '-qb', 'classified', base);
  write(repo, source, original.replace('a = 0', 'a = 1'));
  write(
    repo,
    'shared/src/api/compatibility/classified.json',
    JSON.stringify({ version: 1, compatible_reason: 'additive', sources: ['api/a.ts'] }),
  );
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'classified edit');

  git(repo, 'checkout', '-qb', 'unclassified-same-file', base);
  write(repo, source, original.replace('a2 = 0', 'a2 = 1'));
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'unclassified edit');

  git(repo, 'checkout', '-qb', 'merged-same-file', 'classified');
  git(repo, 'merge', '--no-ff', '-qm', 'merge unclassified', 'unclassified-same-file');
  expect(verifyCompatibilityChanges(repo, base)).toContain(missingEntry('api/a.ts'));
});

it('rejects two entries classifying the same source in one commit', () => {
  const { repo, base } = fixture();
  git(repo, 'checkout', '-qb', 'duplicate', base);
  write(repo, 'shared/src/api/a.ts', 'export const a = 4;\n');
  for (const name of ['first', 'second']) {
    write(
      repo,
      `shared/src/api/compatibility/${name}.json`,
      JSON.stringify({ version: 1, compatible_reason: name, sources: ['api/a.ts'] }),
    );
  }
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'duplicate classification');
  expect(verifyCompatibilityChanges(repo, base)).toContain(
    'Duplicate compatibility classification for api/a.ts',
  );
});

it('rejects a later entry for an unchanged source but accepts another change to it', () => {
  const { repo, base } = fixture();
  git(repo, 'checkout', '-qb', 'repeat', base);
  const source = 'shared/src/api/a.ts';
  write(repo, source, 'export const a = 1;\n');
  write(
    repo,
    'shared/src/api/compatibility/first.json',
    JSON.stringify({ version: 1, compatible_reason: 'first', sources: ['api/a.ts'] }),
  );
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'first change');

  write(
    repo,
    'shared/src/api/compatibility/second.json',
    JSON.stringify({ version: 1, compatible_reason: 'second', sources: ['api/a.ts'] }),
  );
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'entry without change');
  expect(verifyCompatibilityChanges(repo, base)).toContain(
    'shared/src/api/compatibility/second.json classifies unchanged api/a.ts',
  );

  write(repo, source, 'export const a = 2;\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '--amend', '--no-edit', '-q');
  expect(verifyCompatibilityChanges(repo, base)).toEqual([]);
});

it('accepts a contract source edited then restored in later commit', () => {
  const { repo, base } = fixture();
  git(repo, 'checkout', '-qb', 'restored', base);
  write(repo, 'shared/src/api/a.ts', 'export const a = 1;\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'temporary edit');
  write(repo, 'shared/src/api/a.ts', 'export const a = 0;\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'restore original');
  expect(git(repo, 'diff', '--name-only', base, 'HEAD', '--', 'shared/src')).toBe('');
  expect(verifyCompatibilityChanges(repo, base)).toEqual([]);
});

it('still rejects an unclassified net change spread over multiple commits', () => {
  const { repo, base } = fixture();
  git(repo, 'checkout', '-qb', 'spread', base);
  write(repo, 'shared/src/api/a.ts', 'export const a = 1;\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'first part');
  write(repo, 'shared/src/api/a.ts', 'export const a = 2;\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'second part');
  expect(verifyCompatibilityChanges(repo, base)).toContain(missingEntry('api/a.ts'));
});

it('accepts one classified net change alongside an unrelated edit then restore', () => {
  const { repo, base } = fixture();
  git(repo, 'checkout', '-qb', 'mixed', base);
  write(repo, 'shared/src/api/a.ts', 'export const a = 1;\n');
  write(
    repo,
    'shared/src/api/compatibility/a.json',
    JSON.stringify({ version: 1, compatible_reason: 'additive', sources: ['api/a.ts'] }),
  );
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'classified A');
  write(repo, 'shared/src/api/b.ts', 'export const b = 1;\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'temporary B');
  write(repo, 'shared/src/api/b.ts', 'export const b = 0;\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'restore B');
  expect(verifyCompatibilityChanges(repo, base)).toEqual([]);
});

it('accepts a legacy API edit reclassified after merging the new ledger from main', () => {
  const repo = mkdtempSync(join(tmpdir(), 'docket-api-legacy-'));
  repos.push(repo);
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.name', 'Compatibility Test');
  git(repo, 'config', 'user.email', 'compatibility@example.invalid');
  git(repo, 'config', 'core.autocrlf', 'false');
  write(repo, 'shared/src/api/index.ts', "export * from './a.js';\n");
  write(repo, 'shared/src/api/a.ts', 'export const a = 0;\n');
  const oldLedger = "export const API_COMPATIBILITY_HISTORY = [{ version: 1, digest: 'base' }];\n";
  const newLedger = '// generated ledger loader\n';
  write(repo, 'shared/src/api/compatibility.ts', oldLedger);
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'old main');
  const oldBase = git(repo, 'rev-parse', 'HEAD');

  git(repo, 'checkout', '-qb', 'legacy-api', oldBase);
  write(repo, 'shared/src/api/a.ts', 'export const a = 1;\n');
  write(
    repo,
    'shared/src/api/compatibility.ts',
    "export const API_COMPATIBILITY_HISTORY = [{ version: 1, digest: 'base' }, { version: 1, digest: 'change' }];\n",
  );
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'old-style API edit');

  git(repo, 'checkout', '-qb', 'migrated-main', oldBase);
  write(repo, 'shared/src/api/compatibility.ts', newLedger);
  write(repo, 'shared/src/api/compatibility/history.json', '[{"version":1,"digest":"base"}]');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'migrate ledger on main');
  const main = git(repo, 'rev-parse', 'HEAD');

  git(repo, 'checkout', '-q', 'legacy-api');
  git(repo, 'merge', '--no-ff', '-X', 'theirs', '-qm', 'merge new main', 'migrated-main');
  write(repo, 'shared/src/api/compatibility.ts', newLedger);
  write(
    repo,
    'shared/src/api/compatibility/legacy-api.json',
    JSON.stringify({ version: 1, compatible_reason: 'additive', sources: ['api/a.ts'] }),
  );
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'move old classification to new entry');
  expect(
    git(repo, 'diff', '--name-only', main, 'HEAD', '--', 'shared/src/api/compatibility.ts'),
  ).toBe('');
  expect(verifyCompatibilityChanges(repo, main)).toEqual([]);
}, 15_000);
