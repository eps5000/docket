import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';

type Entry = { version: number; compatible_reason?: string; sources: string[] };

function git(repo: string, ...args: string[]) {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
}

function reachableSources(repo: string) {
  const sourceRoot = join(repo, 'shared/src');
  const names = new Set<string>();
  const pending = [join(sourceRoot, 'api/index.ts')];
  while (pending.length) {
    const path = pending.pop()!;
    const name = relative(sourceRoot, path).split(sep).join('/');
    if (name === 'api/compatibility.ts' || names.has(name)) continue;
    names.add(name);
    const source = readFileSync(path, 'utf8');
    for (const imported of ts.preProcessFile(source, true, true).importedFiles) {
      if (!imported.fileName.startsWith('.')) continue;
      const target = resolve(dirname(path), imported.fileName.replace(/\.js$/, '.ts'));
      if (target.startsWith(sourceRoot + sep) && existsSync(target)) pending.push(target);
    }
  }
  return names;
}

function baseVersion(repo: string, base: string) {
  const hasHistory =
    spawnSync('git', ['cat-file', '-e', `${base}:shared/src/api/compatibility/history.json`], {
      cwd: repo,
      stdio: 'ignore',
    }).status === 0;
  if (hasHistory) {
    const history = JSON.parse(
      git(repo, 'show', `${base}:shared/src/api/compatibility/history.json`),
    ) as { version: number }[];
    const names = git(repo, 'ls-tree', '-r', '--name-only', base, 'shared/src/api/compatibility')
      .split('\n')
      .filter((name) => name.endsWith('.json') && !name.endsWith('/history.json'));
    return Math.max(
      ...history.map((entry) => entry.version),
      ...names.map((name) => (JSON.parse(git(repo, 'show', `${base}:${name}`)) as Entry).version),
    );
  }
  const oldLedger = git(repo, 'show', `${base}:shared/src/api/compatibility.ts`);
  return Math.max(
    ...[...oldLedger.matchAll(/\bversion:\s*(\d+)/g)].map((match) => Number(match[1])),
  );
}

/** Compare this tree with its reviewed base, including committed and tracked working changes. */
export function verifyCompatibilityChanges(repo: string, base: string): string[] {
  const reachable = reachableSources(repo);
  const errors: string[] = [];
  function check(
    changed: string[],
    added: string[],
    version: number,
    read: (name: string) => string,
    legacyMigration = false,
  ) {
    const contractChanges = changed
      .filter((name) => name.startsWith('shared/src/'))
      .map((name) => name.slice('shared/src/'.length))
      .filter((name) => reachable.has(name));
    const entryFiles = added.filter(
      (name) =>
        name.startsWith('shared/src/api/compatibility/') &&
        name.endsWith('.json') &&
        !name.endsWith('/history.json'),
    );
    const entries = entryFiles.map((name) => JSON.parse(read(name)) as Entry);
    const classified = new Set<string>();
    for (const entry of entries) {
      if (!Array.isArray(entry.sources)) continue;
      for (const source of entry.sources) {
        if (classified.has(source))
          errors.push(`Duplicate compatibility classification for ${source}`);
        classified.add(source);
      }
    }
    for (const source of contractChanges) {
      if (!entries.some((entry) => Array.isArray(entry.sources) && entry.sources.includes(source)))
        errors.push(`No compatibility entry classifies ${source}`);
    }
    for (const [index, entry] of entries.entries()) {
      if (!Number.isInteger(entry.version) || entry.version < version)
        errors.push(`${entryFiles[index]} has an invalid version`);
      if (entry.version === version && !entry.compatible_reason?.trim())
        errors.push(`${entryFiles[index]} needs a compatible reason or version bump`);
      if (!Array.isArray(entry.sources) || entry.sources.length === 0)
        errors.push(`${entryFiles[index]} must name the sources it classifies`);
      if (!legacyMigration && Array.isArray(entry.sources)) {
        for (const source of entry.sources) {
          if (!contractChanges.includes(source))
            errors.push(`${entryFiles[index]} classifies unchanged ${source}`);
        }
      }
    }
  }
  const commits = git(repo, 'rev-list', '--reverse', `${base}..HEAD`).split('\n').filter(Boolean);
  for (const commit of commits) {
    const parents = git(repo, 'rev-list', '--parents', '-n', '1', commit).split(' ');
    if (parents.length !== 2) continue; // Branch commits classify changes; merges combine them.
    const parent = parents[1]!;
    check(
      git(repo, 'diff', '--name-only', parent, commit, '--').split('\n').filter(Boolean),
      git(repo, 'diff', '--diff-filter=A', '--name-only', parent, commit, '--')
        .split('\n')
        .filter(Boolean),
      baseVersion(repo, parent),
      (name) => git(repo, 'show', `${commit}:${name}`),
      spawnSync('git', ['cat-file', '-e', `${parent}:shared/src/api/compatibility/history.json`], {
        cwd: repo,
        stdio: 'ignore',
      }).status !== 0,
    );
  }
  // Catch tracked edits before commit as well. CI checks the complete commit range above.
  check(
    git(repo, 'diff', '--name-only', 'HEAD', '--').split('\n').filter(Boolean),
    git(repo, 'diff', '--diff-filter=A', '--name-only', 'HEAD', '--').split('\n').filter(Boolean),
    baseVersion(repo, 'HEAD'),
    (name) => readFileSync(join(repo, name), 'utf8'),
  );
  return errors;
}
