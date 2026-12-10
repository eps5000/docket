import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { API_COMPATIBILITY_HISTORY, API_CONTRACT_DIGEST } from '../src/api/compatibility.js';

const apiDir = fileURLToPath(new URL('../src/api/', import.meta.url));

function sourceDigest() {
  const hash = createHash('sha256');
  for (const name of readdirSync(apiDir)
    .filter((name) => name.endsWith('.ts') && name !== 'compatibility.ts')
    .sort()) {
    hash.update(name);
    hash.update('\0');
    hash.update(readFileSync(`${apiDir}/${name}`));
    hash.update('\0');
  }
  return hash.digest('hex');
}

describe('API compatibility guard', () => {
  it('pins every route and schema source to a reviewed compatibility decision', () => {
    expect(API_CONTRACT_DIGEST).toBe(sourceDigest());
    expect(API_COMPATIBILITY_HISTORY.at(-1)?.digest).toBe(API_CONTRACT_DIGEST);
  });

  it('requires a version bump or explicit compatible-change reason for each new digest', () => {
    for (let i = 1; i < API_COMPATIBILITY_HISTORY.length; i++) {
      const previous = API_COMPATIBILITY_HISTORY[i - 1]!;
      const current = API_COMPATIBILITY_HISTORY[i]!;
      expect(current.digest).not.toBe(previous.digest);
      expect(
        current.version > previous.version ||
          (current.version === previous.version && !!current.compatible_reason?.trim()),
      ).toBe(true);
    }
  });
});
