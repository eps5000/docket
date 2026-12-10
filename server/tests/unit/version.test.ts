import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { readWebBundleId } from '../../src/version.js';

it('reads the stamped web identity and fails closed for a missing or invalid stamp', () => {
  const temp = mkdtempSync(join(tmpdir(), 'docket-web-version-'));
  try {
    const path = join(temp, 'bundle.json');
    const url = pathToFileURL(path);
    expect(readWebBundleId(url)).toBe('unbuilt');
    writeFileSync(path, JSON.stringify({ web_bundle_id: 'bad' }));
    expect(readWebBundleId(url)).toBe('unbuilt');
    const id = 'a'.repeat(64);
    writeFileSync(path, JSON.stringify({ web_bundle_id: id }));
    expect(readWebBundleId(url)).toBe(id);
    expect(readWebBundleId(url)).toBe(id);
    const rebuilt = 'b'.repeat(64);
    writeFileSync(path, JSON.stringify({ web_bundle_id: rebuilt }));
    utimesSync(path, new Date(0), new Date(Date.now() + 2_000));
    expect(readWebBundleId(url)).toBe(rebuilt);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
