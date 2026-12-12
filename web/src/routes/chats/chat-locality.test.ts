import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = join(import.meta.dirname, '../..');
const forbidden = /(?:assistant[-/]cloud|\bcloud\s*:)/i;

function violations(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return violations(path);
    if (!/\.[cm]?[jt]sx?$/.test(name) || name.endsWith('.test.ts')) return [];
    return forbidden.test(readFileSync(path, 'utf8')) ? [path] : [];
  });
}

describe('local chat dependency boundary', () => {
  it('detects both forbidden imports and a cloud option', () => {
    expect(forbidden.test("import 'assistant-cloud' ")).toBe(true);
    expect(forbidden.test('useChat({ cloud: client })')).toBe(true);
  });

  it('keeps assistant cloud and cloud options out of web source', () => {
    expect(violations(source)).toEqual([]);
  });
});
