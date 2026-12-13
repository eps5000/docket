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
  const changed = git(repo, 'diff', '--name-only', base, '--').split('\n').filter(Boolean);
  const reachable = reachableSources(repo);
  const contractChanges = changed
    .filter((name) => name.startsWith('shared/src/'))
    .map((name) => name.slice('shared/src/'.length))
    .filter((name) => reachable.has(name));
  const entryFiles = changed.filter(
    (name) =>
      name.startsWith('shared/src/api/compatibility/') &&
      name.endsWith('.json') &&
      !name.endsWith('/history.json'),
  );
  const version = baseVersion(repo, base);
  const entries = entryFiles.map(
    (name) => JSON.parse(readFileSync(join(repo, name), 'utf8')) as Entry,
  );
  const errors: string[] = [];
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
  }
  return errors;
}
