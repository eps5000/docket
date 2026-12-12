import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = join(import.meta.dirname, '../..');
const forbidden =
  /(?:\bAssistantCloud\b|assistant[-/]cloud|\bcloud\s*(?=[:=,}])|['"]cloud['"]\s*:)/i;

function violations(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return violations(path);
    if (!/\.[cm]?[jt]sx?$/.test(name) || name.endsWith('.test.ts')) return [];
    return forbidden.test(readFileSync(path, 'utf8')) ? [path] : [];
  });
}

describe('local chat dependency boundary', () => {
  it.each([
    "import 'assistant-cloud'",
    "import { AssistantCloud } from '@assistant-ui/react'",
    'const client = AssistantCloud',
    'useChat({ cloud: client })',
    'useChat({ cloud })',
    'useChat({ cloud, runtime })',
    "useChat({ 'cloud': client })",
    '<ChatProvider cloud={client} />',
  ])('rejects forbidden cloud source: %s', (code) => {
    expect(forbidden.test(code)).toBe(true);
  });

  it.each(['const cloudBackup = true', 'useChat({ local: client })', 'Jira Cloud project'])(
    'allows unrelated source: %s',
    (code) => {
      expect(forbidden.test(code)).toBe(false);
    },
  );

  it('keeps assistant cloud and cloud options out of web source', () => {
    expect(violations(source)).toEqual([]);
  });
});
