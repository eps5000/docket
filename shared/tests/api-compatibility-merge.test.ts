import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { compatibilityBase, verifyCompatibilityChanges } from './api-compatibility-guard.js';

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
  write(
    repo,
    'shared/src/api/index.ts',
    "export * from './a.js';\nexport * from './b.js';\nexport * from './c.js';\n",
  );
  write(repo, 'shared/src/api/a.ts', 'export const a = 0;\n');
  write(repo, 'shared/src/api/b.ts', 'export const b = 0;\n');
  write(repo, 'shared/src/api/c.ts', 'export const c = 0;\n');
  write(repo, 'shared/src/api/compatibility.ts', '// immutable ledger loader\n');
  write(repo, 'shared/src/api/compatibility/history.json', '[{"version":1,"digest":"baseline"}]\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'baseline');
  return { repo, base: git(repo, 'rev-parse', 'HEAD') };
}

const missingEntry = (source: string) =>
  `No compatibility entry classifies ${source}; add shared/src/api/compatibility/dkt-<ticket>.json with sources including ${source}`;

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

it('requires a PR entry before queueing although another batch entry names the same source', () => {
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
  expect(verifyCompatibilityChanges(repo, base)).toContain(missingEntry('api/a.ts'));

  git(repo, 'checkout', '-qb', 'merged-same-file', 'classified');
  git(repo, 'merge', '--no-ff', '-qm', 'merge unclassified', 'unclassified-same-file');
  expect(verifyCompatibilityChanges(repo, base)).toEqual([]);
});

it('accepts two ticket entries classifying the same net-changed source', () => {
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
  expect(verifyCompatibilityChanges(repo, base)).toEqual([]);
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
  const classifiedBase = git(repo, 'rev-parse', 'HEAD');

  write(
    repo,
    'shared/src/api/compatibility/second.json',
    JSON.stringify({ version: 1, compatible_reason: 'second', sources: ['api/a.ts'] }),
  );
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'entry without change');
  expect(verifyCompatibilityChanges(repo, classifiedBase)).toContain(
    'shared/src/api/compatibility/second.json classifies unchanged api/a.ts; remove this entry or split a batch that restored the source',
  );

  write(repo, source, 'export const a = 2;\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '--amend', '--no-edit', '-q');
  expect(verifyCompatibilityChanges(repo, classifiedBase)).toEqual([]);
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

const twoTreeCases: {
  name: string;
  expected: 'pass' | 'fail';
  arrange: (repo: string, base: string) => void;
  error?: string;
}[] = [
  {
    name: 'source and entry added then reverted',
    expected: 'pass',
    arrange(repo, base) {
      git(repo, 'checkout', '-qb', 'reverted-entry', base);
      write(repo, 'shared/src/api/a.ts', 'export const a = 1;\n');
      write(
        repo,
        'shared/src/api/compatibility/dkt-1.json',
        JSON.stringify({ version: 1, compatible_reason: 'additive', sources: ['api/a.ts'] }),
      );
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'classified change');
      git(repo, 'revert', '--no-edit', 'HEAD');
    },
  },
  {
    name: 'a later batch branch restores a classified source while its entry survives',
    expected: 'fail',
    error:
      'shared/src/api/compatibility/dkt-1.json classifies unchanged api/a.ts; remove this entry or split a batch that restored the source',
    arrange(repo, base) {
      git(repo, 'checkout', '-qb', 'classified', base);
      write(repo, 'shared/src/api/a.ts', 'export const a = 1;\n');
      write(
        repo,
        'shared/src/api/compatibility/dkt-1.json',
        JSON.stringify({ version: 1, compatible_reason: 'additive', sources: ['api/a.ts'] }),
      );
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'classified source');
      git(repo, 'checkout', '-qb', 'restoring-batch', 'classified');
      write(repo, 'shared/src/api/a.ts', 'export const a = 0;\n');
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'restore classified source');
    },
  },
  {
    name: 'unclassified source changed only in a merge commit',
    expected: 'fail',
    error: missingEntry('api/a.ts'),
    arrange(repo, base) {
      git(repo, 'checkout', '-qb', 'side', base);
      write(repo, 'side.txt', 'side\n');
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'side branch');
      git(repo, 'checkout', '-qb', 'main-advance', base);
      write(repo, 'main.txt', 'main\n');
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'main branch');
      git(repo, 'merge', '--no-ff', '--no-commit', 'side');
      write(repo, 'shared/src/api/a.ts', 'export const a = 1;\n');
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'merge changed contract');
    },
  },
  {
    name: 'entry added then deleted while source stays changed',
    expected: 'fail',
    error: missingEntry('api/a.ts'),
    arrange(repo, base) {
      git(repo, 'checkout', '-qb', 'deleted-entry', base);
      write(repo, 'shared/src/api/a.ts', 'export const a = 1;\n');
      const entry = 'shared/src/api/compatibility/dkt-1.json';
      write(
        repo,
        entry,
        JSON.stringify({ version: 1, compatible_reason: 'additive', sources: ['api/a.ts'] }),
      );
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'classified source');
      rmSync(join(repo, entry));
      git(repo, 'add', '-A');
      git(repo, 'commit', '-qm', 'delete entry');
    },
  },
  {
    name: 'two files for one ticket classify different changed sources',
    expected: 'fail',
    error: 'Multiple compatibility entry files for dkt-777',
    arrange(repo, base) {
      git(repo, 'checkout', '-qb', 'same-ticket', base);
      for (const source of ['a', 'b'])
        write(repo, `shared/src/api/${source}.ts`, `export const ${source} = 1;\n`);
      write(
        repo,
        'shared/src/api/compatibility/dkt-777.json',
        JSON.stringify({ version: 1, compatible_reason: 'a', sources: ['api/a.ts'] }),
      );
      write(
        repo,
        'shared/src/api/compatibility/dkt-777-extra.json',
        JSON.stringify({ version: 1, compatible_reason: 'b', sources: ['api/b.ts'] }),
      );
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'two files for one ticket');
    },
  },
  {
    name: 'new entries disagree on compatibility version',
    expected: 'fail',
    error: 'New compatibility entries disagree on version',
    arrange(repo, base) {
      git(repo, 'checkout', '-qb', 'version-disagreement', base);
      for (const source of ['a', 'b'])
        write(repo, `shared/src/api/${source}.ts`, `export const ${source} = 1;\n`);
      write(
        repo,
        'shared/src/api/compatibility/dkt-1.json',
        JSON.stringify({ version: 1, compatible_reason: 'a', sources: ['api/a.ts'] }),
      );
      write(
        repo,
        'shared/src/api/compatibility/dkt-2.json',
        JSON.stringify({ version: 2, sources: ['api/b.ts'] }),
      );
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'inconsistent versions');
    },
  },
  {
    name: 'a base entry is removed',
    expected: 'fail',
    error:
      'Existing compatibility entry shared/src/api/compatibility/dkt-1.json cannot be changed or removed',
    arrange(repo, base) {
      git(repo, 'checkout', '-qb', 'remove-base-entry', base);
      write(
        repo,
        'shared/src/api/compatibility/dkt-1.json',
        JSON.stringify({ version: 1, compatible_reason: 'initial', sources: ['api/a.ts'] }),
      );
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'add entry');
      const entryBase = git(repo, 'rev-parse', 'HEAD');
      rmSync(join(repo, 'shared/src/api/compatibility/dkt-1.json'));
      git(repo, 'add', '-A');
      git(repo, 'commit', '-qm', 'remove entry');
      // Keep the entry-bearing tree as the reviewed base for this row.
      git(repo, 'tag', 'reviewed-base', entryBase);
    },
  },
  {
    name: 'a base entry is edited',
    expected: 'fail',
    error:
      'Existing compatibility entry shared/src/api/compatibility/dkt-1.json cannot be changed or removed',
    arrange(repo, base) {
      git(repo, 'checkout', '-qb', 'edit-base-entry', base);
      const entry = 'shared/src/api/compatibility/dkt-1.json';
      write(
        repo,
        entry,
        JSON.stringify({ version: 1, compatible_reason: 'first', sources: ['api/a.ts'] }),
      );
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'base entry');
      git(repo, 'tag', 'reviewed-base');
      write(
        repo,
        entry,
        JSON.stringify({ version: 1, compatible_reason: 'changed', sources: ['api/a.ts'] }),
      );
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'edit old entry');
    },
  },
  {
    name: 'a new entry names the same source twice',
    expected: 'fail',
    error: 'shared/src/api/compatibility/dkt-1.json names api/a.ts more than once',
    arrange(repo, base) {
      git(repo, 'checkout', '-qb', 'duplicate-within-file', base);
      write(repo, 'shared/src/api/a.ts', 'export const a = 1;\n');
      write(
        repo,
        'shared/src/api/compatibility/dkt-1.json',
        JSON.stringify({
          version: 1,
          compatible_reason: 'additive',
          sources: ['api/a.ts', 'api/a.ts'],
        }),
      );
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'duplicate source in entry');
    },
  },
  {
    name: 'an earlier unclassified PR remains visible when a later PR classifies another source',
    expected: 'fail',
    error: missingEntry('api/a.ts'),
    arrange(repo, base) {
      git(repo, 'checkout', '-qb', 'earlier-pr', base);
      write(repo, 'shared/src/api/a.ts', 'export const a = 1;\n');
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'unclassified earlier PR');
      git(repo, 'checkout', '-qb', 'later-pr', 'earlier-pr');
      write(repo, 'shared/src/api/b.ts', 'export const b = 1;\n');
      write(
        repo,
        'shared/src/api/compatibility/dkt-2.json',
        JSON.stringify({ version: 1, compatible_reason: 'additive', sources: ['api/b.ts'] }),
      );
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'classified later PR');
    },
  },
  {
    name: 'an old-style branch converts its classification inside the merge commit',
    expected: 'pass',
    arrange(repo, base) {
      git(repo, 'checkout', '-qb', 'old-style', base);
      write(repo, 'shared/src/api/a.ts', 'export const a = 1;\n');
      write(repo, 'shared/src/api/compatibility.ts', '// old-style appended row\n');
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'old-style API edit');
      git(repo, 'checkout', '-qb', 'main-advance', base);
      write(repo, 'main.txt', 'main\n');
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'main advance');
      git(repo, 'checkout', '-q', 'old-style');
      git(repo, 'merge', '--no-ff', '--no-commit', 'main-advance');
      write(repo, 'shared/src/api/compatibility.ts', '// immutable ledger loader\n');
      write(
        repo,
        'shared/src/api/compatibility/dkt-1.json',
        JSON.stringify({ version: 1, compatible_reason: 'converted', sources: ['api/a.ts'] }),
      );
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'convert old classification in merge commit');
    },
  },
];

it.each(twoTreeCases)(
  '$name: $expected',
  ({ name, expected, arrange, error }) => {
    const { repo, base } = fixture();
    arrange(repo, base);
    const reviewedBase = name.startsWith('a base entry is')
      ? git(repo, 'rev-parse', 'reviewed-base')
      : base;
    const errors = verifyCompatibilityChanges(repo, reviewedBase);
    if (expected === 'pass') expect(errors).toEqual([]);
    else expect(errors).toContain(error);
  },
  15_000,
);

it.each([2, 3])(
  'refuses a depth-%i checkout even when its parent is available',
  (depth) => {
    const { repo } = fixture();
    git(repo, 'checkout', '-qb', 'shallow-source');
    for (let index = 0; index < 3; index++) {
      write(repo, `note-${index}.txt`, `${index}\n`);
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', `note ${index}`);
    }
    const shallow = mkdtempSync(join(tmpdir(), 'docket-api-shallow-'));
    repos.push(shallow);
    git(repo, 'clone', '--quiet', `--depth=${depth}`, pathToFileURL(repo).href, shallow);
    expect(git(shallow, 'rev-parse', '--is-shallow-repository')).toBe('true');
    expect(() => verifyCompatibilityChanges(shallow, git(shallow, 'rev-parse', 'HEAD^1'))).toThrow(
      'API compatibility guard needs a full Git history; fetch the target branch and unshallow this checkout',
    );
  },
  15_000,
);

it('reports a missing base with a fetch instruction', () => {
  const { repo } = fixture();
  expect(() =>
    verifyCompatibilityChanges(repo, '0000000000000000000000000000000000000000'),
  ).toThrow('API compatibility base is missing or unrelated; fetch the target branch');
});

it('accepts separate ticket files for concurrent changes to the same source in both orders', () => {
  const { repo } = fixture();
  const source = 'shared/src/api/a.ts';
  const original = 'export const a = 0;\n\n\n\n\nexport const a2 = 0;\n';
  write(repo, source, original);
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'two declarations');
  const base = git(repo, 'rev-parse', 'HEAD');
  for (const [branch, before, after] of [
    ['dkt-1', 'a = 0', 'a = 1'],
    ['dkt-2', 'a2 = 0', 'a2 = 1'],
  ] as const) {
    git(repo, 'checkout', '-qb', branch, base);
    write(repo, source, original.replace(before, after));
    write(
      repo,
      `shared/src/api/compatibility/${branch}.json`,
      JSON.stringify({ version: 1, compatible_reason: branch, sources: ['api/a.ts'] }),
    );
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', branch);
  }
  for (const [first, second] of [
    ['dkt-1', 'dkt-2'],
    ['dkt-2', 'dkt-1'],
  ] as const) {
    git(repo, 'checkout', '-qb', `batch-${first}`, base);
    git(repo, 'merge', '--no-ff', '-qm', first, first);
    git(repo, 'merge', '--no-ff', '-qm', second, second);
    expect(verifyCompatibilityChanges(repo, base)).toEqual([]);
  }
}, 15_000);

it('selects merge base for PRs and queue batches, first parent for main pushes', () => {
  const { repo, base } = fixture();
  git(repo, 'branch', 'main', base);
  git(repo, 'remote', 'add', 'origin', repo);
  git(repo, 'fetch', '-q', 'origin', 'main:refs/remotes/origin/main');
  git(repo, 'checkout', '-qb', 'topic', base);
  write(repo, 'topic.txt', 'topic\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'topic');
  expect(compatibilityBase(repo, 'pull_request', 'main', 'topic')).toBe(base);

  git(repo, 'checkout', '-q', 'main');
  write(repo, 'main.txt', 'main\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'advance main');
  const main = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'fetch', '-q', 'origin', 'main:refs/remotes/origin/main');
  git(repo, 'checkout', '-q', 'topic');
  expect(compatibilityBase(repo, 'pull_request', 'main', 'topic')).toBe(base);

  git(repo, 'checkout', '-qb', 'mergify/merge-queue/test', main);
  git(repo, 'merge', '--no-ff', '-qm', 'queue batch', 'topic');
  expect(compatibilityBase(repo, 'pull_request', 'main', 'mergify/merge-queue/test')).toBe(main);
  expect(compatibilityBase(repo, 'push', 'main')).toBe(main);
}, 15_000);

it.each([2, 3])(
  'checks the first unclassified PR in a stacked %i-PR queue batch',
  (size) => {
    const { repo, base } = fixture();
    git(repo, 'branch', 'main', base);
    git(repo, 'remote', 'add', 'origin', repo);
    git(repo, 'fetch', '-q', 'origin', 'main:refs/remotes/origin/main');
    const sources = ['a', 'b', 'c'].slice(0, size);
    for (const [index, source] of sources.entries()) {
      git(repo, 'checkout', '-qb', `pr-${index}`, base);
      write(repo, `shared/src/api/${source}.ts`, `export const ${source} = 1;\n`);
      if (index > 0)
        write(
          repo,
          `shared/src/api/compatibility/dkt-${index}.json`,
          JSON.stringify({
            version: 1,
            compatible_reason: 'additive',
            sources: [`api/${source}.ts`],
          }),
        );
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', `PR ${index}`);
    }
    git(repo, 'checkout', '-qb', `mergify/merge-queue/${size}`, base);
    for (let index = 0; index < size; index++)
      git(repo, 'merge', '--no-ff', '-qm', `stack PR ${index}`, `pr-${index}`);
    expect(git(repo, 'rev-parse', 'HEAD^1')).not.toBe(base);
    const reviewedBase = compatibilityBase(
      repo,
      'pull_request',
      'main',
      `mergify/merge-queue/${size}`,
    );
    expect(reviewedBase).toBe(base);
    expect(verifyCompatibilityChanges(repo, reviewedBase)).toContain(missingEntry('api/a.ts'));
  },
  15_000,
);

it.each([2, 3])(
  'rejects incompatible versions in a stacked %i-PR queue batch',
  (size) => {
    const { repo, base } = fixture();
    git(repo, 'branch', 'main', base);
    git(repo, 'remote', 'add', 'origin', repo);
    git(repo, 'fetch', '-q', 'origin', 'main:refs/remotes/origin/main');
    const sources = ['a', 'b', 'c'].slice(0, size);
    for (const [index, source] of sources.entries()) {
      git(repo, 'checkout', '-qb', `version-pr-${index}`, base);
      write(repo, `shared/src/api/${source}.ts`, `export const ${source} = 1;\n`);
      write(
        repo,
        `shared/src/api/compatibility/dkt-${index}.json`,
        JSON.stringify({
          version: index === 0 ? 1 : 2,
          compatible_reason: 'additive',
          sources: [`api/${source}.ts`],
        }),
      );
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', `version PR ${index}`);
    }
    git(repo, 'checkout', '-qb', `mergify/merge-queue/versions-${size}`, base);
    for (let index = 0; index < size; index++)
      git(repo, 'merge', '--no-ff', '-qm', `stack version PR ${index}`, `version-pr-${index}`);
    const reviewedBase = compatibilityBase(
      repo,
      'pull_request',
      'main',
      `mergify/merge-queue/versions-${size}`,
    );
    expect(reviewedBase).toBe(base);
    expect(verifyCompatibilityChanges(repo, reviewedBase)).toContain(
      'New compatibility entries disagree on version',
    );
  },
  15_000,
);

it('classifies both paths when a reachable API source is renamed', () => {
  const { repo, base } = fixture();
  git(repo, 'checkout', '-qb', 'rename', base);
  git(repo, 'mv', 'shared/src/api/a.ts', 'shared/src/api/renamed.ts');
  write(
    repo,
    'shared/src/api/index.ts',
    "export * from './renamed.js';\nexport * from './b.js';\nexport * from './c.js';\n",
  );
  const entry = 'shared/src/api/compatibility/dkt-777.json';
  const sources = ['api/index.ts', 'api/a.ts', 'api/renamed.ts'];
  write(repo, entry, JSON.stringify({ version: 1, compatible_reason: 'same export', sources }));
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'rename API source');
  expect(verifyCompatibilityChanges(repo, base)).toEqual([]);
  write(
    repo,
    entry,
    JSON.stringify({
      version: 1,
      compatible_reason: 'same export',
      sources: sources.filter((source) => source !== 'api/a.ts'),
    }),
  );
  expect(verifyCompatibilityChanges(repo, base)).toContain(missingEntry('api/a.ts'));
}, 15_000);

it('refuses a PR base when its target was not fetched', () => {
  const { repo } = fixture();
  expect(() => compatibilityBase(repo, 'pull_request', 'main', 'topic')).toThrow(
    'API compatibility base origin/main is missing; fetch the target branch',
  );
  expect(() => compatibilityBase(repo, 'pull_request', 'main', 'mergify/merge-queue/test')).toThrow(
    'API compatibility base origin/main is missing; fetch the target branch',
  );
});
