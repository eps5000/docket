import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';

type Entry = { version: number; compatible_reason?: string; sources: string[] };
const sourcePrefix = 'shared/src/';
const entryPrefix = 'shared/src/api/compatibility/';

function git(repo: string, ...args: string[]) {
  return execFileSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
}

function gitSucceeds(repo: string, ...args: string[]) {
  return spawnSync('git', args, { cwd: repo, stdio: 'ignore' }).status === 0;
}

/** Select the reviewed base for each CI event. */
export function compatibilityBase(
  repo: string,
  event?: string,
  baseRef?: string,
  headRef?: string,
) {
  if (event === 'push' && !headRef?.startsWith('mergify/merge-queue/')) {
    if (!gitSucceeds(repo, 'rev-parse', '--verify', 'HEAD^1'))
      throw new Error(
        'API compatibility base is missing; fetch the target branch and full history',
      );
    return git(repo, 'rev-parse', 'HEAD^1');
  }
  const target = `origin/${baseRef || 'main'}`;
  if (!gitSucceeds(repo, 'rev-parse', '--verify', target))
    throw new Error(`API compatibility base ${target} is missing; fetch the target branch`);
  return git(repo, 'merge-base', 'HEAD', target);
}

function reachableSources(repo: string, ref?: string) {
  const sourceRoot = join(repo, 'shared/src');
  const names = new Set<string>();
  const pending = ['api/index.ts'];
  const baseNames = ref
    ? new Set(git(repo, 'ls-tree', '-r', '--name-only', ref, 'shared/src').split('\n'))
    : undefined;
  while (pending.length) {
    const name = pending.pop()!;
    if (name === 'api/compatibility.ts' || names.has(name)) continue;
    const full = join(sourceRoot, name);
    if (ref ? !baseNames!.has(`${sourcePrefix}${name}`) : !existsSync(full)) continue;
    names.add(name);
    const source = ref
      ? git(repo, 'show', `${ref}:${sourcePrefix}${name}`)
      : readFileSync(full, 'utf8');
    for (const imported of ts.preProcessFile(source, true, true).importedFiles) {
      if (!imported.fileName.startsWith('.')) continue;
      const target = resolve(dirname(full), imported.fileName.replace(/\.js$/, '.ts'));
      const targetName = relative(sourceRoot, target).split(sep).join('/');
      if (targetName !== '..' && !targetName.startsWith('../')) pending.push(targetName);
    }
  }
  return names;
}

function baseVersion(repo: string, base: string) {
  const history = `${entryPrefix}history.json`;
  if (gitSucceeds(repo, 'cat-file', '-e', `${base}:${history}`)) {
    const rows = JSON.parse(git(repo, 'show', `${base}:${history}`)) as { version: number }[];
    const files = git(repo, 'ls-tree', '-r', '--name-only', base, entryPrefix)
      .split('\n')
      .filter((name) => name.endsWith('.json') && name !== history);
    return Math.max(
      ...rows.map((row) => row.version),
      ...files.map((name) => (JSON.parse(git(repo, 'show', `${base}:${name}`)) as Entry).version),
    );
  }
  const oldLedger = git(repo, 'show', `${base}:shared/src/api/compatibility.ts`);
  return Math.max(
    ...[...oldLedger.matchAll(/\bversion:\s*(\d+)/g)].map((match) => Number(match[1])),
  );
}

/** Compare final worktree contents to the exact reviewed base; intervening commits are irrelevant. */
export function verifyCompatibilityChanges(repo: string, base: string): string[] {
  if (git(repo, 'rev-parse', '--is-shallow-repository') === 'true')
    throw new Error(
      'API compatibility guard needs a full Git history; fetch the target branch and unshallow this checkout',
    );
  if (
    !gitSucceeds(repo, 'cat-file', '-e', `${base}^{commit}`) ||
    !gitSucceeds(repo, 'merge-base', '--is-ancestor', base, 'HEAD')
  )
    throw new Error('API compatibility base is missing or unrelated; fetch the target branch');

  const errors: string[] = [];
  const changed = new Set(
    git(repo, 'diff', '--no-renames', '--name-only', base, '--', 'shared/src')
      .split('\n')
      .filter(Boolean),
  );
  const reachable = new Set([...reachableSources(repo, base), ...reachableSources(repo)]);
  const contractChanges = new Set(
    [...changed]
      .filter((name) => name.startsWith(sourcePrefix))
      .map((name) => name.slice(sourcePrefix.length))
      .filter((name) => reachable.has(name)),
  );

  const baseFiles = new Set(
    git(repo, 'ls-tree', '-r', '--name-only', base, entryPrefix)
      .split('\n')
      .filter((name) => name.endsWith('.json')),
  );
  for (const name of baseFiles) {
    const path = join(repo, name);
    const original = execFileSync('git', ['show', `${base}:${name}`], { cwd: repo });
    if (!existsSync(path) || !original.equals(readFileSync(path)))
      errors.push(`Existing compatibility entry ${name} cannot be changed or removed`);
  }

  const entryDir = join(repo, entryPrefix);
  const newFiles = existsSync(entryDir)
    ? readdirSync(entryDir)
        .filter((name) => name.endsWith('.json') && name !== 'history.json')
        .map((name) => `${entryPrefix}${name}`)
        .filter((name) => !baseFiles.has(name))
    : [];
  const version = baseVersion(repo, base);
  const versions = new Set<number>();
  const tickets = new Set<string>();
  const classified = new Set<string>();
  for (const name of newFiles) {
    let entry: Entry;
    try {
      entry = JSON.parse(readFileSync(join(repo, name), 'utf8')) as Entry;
    } catch {
      errors.push(`${name} is not valid JSON`);
      continue;
    }
    const ticket = name
      .slice(entryPrefix.length)
      .match(/^([a-z]+-\d+)(?:[._-].*)?\.json$/i)?.[1]
      ?.toLowerCase();
    if (ticket) {
      if (tickets.has(ticket)) errors.push(`Multiple compatibility entry files for ${ticket}`);
      tickets.add(ticket);
    }
    if (!Number.isInteger(entry.version) || entry.version < version)
      errors.push(`${name} has an invalid version`);
    else versions.add(entry.version);
    if (entry.version === version && !entry.compatible_reason?.trim())
      errors.push(`${name} needs a compatible reason or version bump`);
    if (!Array.isArray(entry.sources) || entry.sources.length === 0) {
      errors.push(`${name} must name the sources it classifies`);
      continue;
    }
    const withinFile = new Set<string>();
    for (const source of entry.sources) {
      if (typeof source !== 'string' || withinFile.has(source)) {
        errors.push(`${name} names ${source} more than once`);
        continue;
      }
      withinFile.add(source);
      if (!contractChanges.has(source))
        errors.push(
          `${name} classifies unchanged ${source}; remove this entry or split a batch that restored the source`,
        );
      else classified.add(source);
    }
  }
  if (versions.size > 1) errors.push('New compatibility entries disagree on version');
  for (const source of contractChanges)
    if (!classified.has(source))
      errors.push(
        `No compatibility entry classifies ${source}; add shared/src/api/compatibility/dkt-<ticket>.json with sources including ${source}`,
      );
  return errors;
}
