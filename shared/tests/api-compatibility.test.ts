import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { API_COMPATIBILITY_HISTORY, API_CONTRACT_DIGEST } from '../src/api/compatibility.js';
import { verifyCompatibilityChanges } from './api-compatibility-guard.js';

const sourceRoot = fileURLToPath(new URL('../src/', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

/** All shared sources reachable through relative imports from the web API entry point. */
function contractSources(read: (path: string) => string = (path) => readFileSync(path, 'utf8')) {
  const seen = new Map<string, string>();
  const pending = [resolve(sourceRoot, 'api/index.ts')];
  while (pending.length > 0) {
    const path = pending.pop()!;
    const name = relative(sourceRoot, path).split(sep).join('/');
    if (name === 'api/compatibility.ts' || seen.has(name)) continue;
    const source = read(path);
    seen.set(name, source);
    for (const imported of ts.preProcessFile(source, true, true).importedFiles) {
      if (!imported.fileName.startsWith('.')) continue;
      const target = resolve(dirname(path), imported.fileName.replace(/\.js$/, '.ts'));
      const targetName = relative(sourceRoot, target);
      if (targetName.startsWith('..') || !existsSync(target))
        throw new Error(`Unresolved shared API import: ${name} -> ${imported.fileName}`);
      pending.push(target);
    }
  }
  return seen;
}

function sourceDigest(sources: Map<string, string>) {
  const hash = createHash('sha256');
  for (const [name, source] of [...sources].sort(([a], [b]) => a.localeCompare(b))) {
    hash.update(name);
    hash.update('\0');
    hash.update(source);
    hash.update('\0');
  }
  return hash.digest('hex');
}

describe('API compatibility guard', () => {
  it('pins transitive route and schema sources to a reviewed compatibility decision', () => {
    expect(API_CONTRACT_DIGEST).toBe(sourceDigest(contractSources()));
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
    let base: string;
    try {
      base = process.env.GITHUB_ACTIONS
        ? git('rev-parse', 'HEAD^1')
        : git('merge-base', 'HEAD', 'origin/main');
    } catch {
      base = git('rev-parse', 'HEAD^1'); // A disposable checkout may not have origin/main.
    }
    expect(verifyCompatibilityChanges(repoRoot, base)).toEqual([]);
  });

  it('detects a changed schema outside shared/src/api without a version decision', () => {
    const sources = contractSources();
    expect(sources.has('enums.ts')).toBe(true);
    const changed = new Map(sources);
    changed.set('enums.ts', `${sources.get('enums.ts')}\n// simulated enum change`);
    expect(sourceDigest(changed)).not.toBe(API_CONTRACT_DIGEST);
  });

  it('requires a version bump or explicit compatible-change reason for each new digest', () => {
    for (let i = 1; i < API_COMPATIBILITY_HISTORY.length; i++) {
      const previous = API_COMPATIBILITY_HISTORY[i - 1]!;
      const current = API_COMPATIBILITY_HISTORY[i]!;
      if (!current.digest) continue; // New independent entries have source classifications, not whole-tree digests.
      expect(current.digest).not.toBe(previous.digest);
      expect(
        current.version > previous.version ||
          (current.version === previous.version && !!current.compatible_reason?.trim()),
      ).toBe(true);
    }
  });
});
