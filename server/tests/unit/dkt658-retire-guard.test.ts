/**
 * DKT-658: every write that changes an item's known gaps or adds a document
 * version reaches `retireOutdated` (src/domain/questions/retire.ts), the one
 * function that retires the requests those changes make out of date. It is
 * called by the write path itself (`onRowChange`, wired once per database by
 * the runtime), so a new tool or route can't skip it. This source guard is the
 * tripwire for the ways round it:
 *
 * (a) No server file writes `items.known_gaps` or inserts `document_versions`
 *     in raw SQL: those writes would never pass the write path. Migrations and
 *     the sample seed run before any request exists, and are left out.
 * (b) The runtime wires `onRowChange` to `retireOutdated`, and the write path
 *     calls the hook on every row it updates or inserts.
 *
 * tests/integration/dkt306-retired-request.test.ts checks that a write path
 * built without options (as an import builds one) still retires.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '..', '..', 'src');
/** Run before any question exists. */
const SKIPPED = ['db/migrations/', 'db/seed/'];

function sources(dir = SRC): { path: string; text: string }[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return sources(full);
    if (!name.endsWith('.ts')) return [];
    const path = relative(SRC, full).replaceAll('\\', '/');
    if (SKIPPED.some((skip) => path.startsWith(skip))) return [];
    return [{ path, text: readFileSync(full, 'utf8') }];
  });
}

const RAW_GAPS = /\bUPDATE\s+"?items"?\s+SET\b[^;]{0,600}?\bknown_gaps\b/i;
const RAW_VERSION = /\bINSERT\s+(?:OR\s+\w+\s+)?INTO\s+"?document_versions\b/i;

describe('DKT-658: every change of known gaps or a document version passes retireOutdated', () => {
  it('no raw SQL writes known_gaps or a document version', () => {
    const found = sources().flatMap(({ path, text }) => [
      ...(RAW_GAPS.test(text) ? [`${path}: UPDATE items … known_gaps`] : []),
      ...(RAW_VERSION.test(text) ? [`${path}: INSERT INTO document_versions`] : []),
    ]);
    expect(found).toEqual([]);
  });

  it('the guard finds raw SQL of both kinds', () => {
    expect(
      RAW_GAPS.test("prepare('UPDATE items SET status = ?, known_gaps = ? WHERE id = ?')"),
    ).toBe(true);
    expect(RAW_VERSION.test('INSERT OR IGNORE INTO document_versions (id) VALUES (?)')).toBe(true);
  });

  it('the runtime wires the write path to retireOutdated, and the write path calls it', () => {
    const runtime = readFileSync(join(SRC, 'runtime.ts'), 'utf8');
    expect(runtime).toMatch(/onRowChange:\s*\([^)]*\)\s*=>\s*retireOutdated\(/);
    const write = readFileSync(join(SRC, 'domain', 'write.ts'), 'utf8');
    // In update() and in insert(), for every row.
    expect(write.match(/this\.rowChanged\(/g)?.length).toBeGreaterThanOrEqual(2);
  });
});
