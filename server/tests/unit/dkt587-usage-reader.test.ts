import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const source = await import(
  /* @vite-ignore */ pathToFileURL(join(root, 'tools/docket-sync/sources/usage.mjs')).href
);
const work = 'C:/fixture/work';
let temp: string | undefined;
afterEach(() => { if (temp) rmSync(temp, { recursive: true, force: true }); temp = undefined; });

function fixture() {
  temp = mkdtempSync(join(tmpdir(), 'dkt587-reader-'));
  const roots = { codex: join(temp, 'codex'), claude: join(temp, 'claude') };
  mkdirSync(roots.codex, { recursive: true });
  mkdirSync(roots.claude, { recursive: true });
  const at = '2026-12-18T12:00:00.000Z';
  writeFileSync(join(roots.codex, 'one.jsonl'), [
    { type: 'session_meta', timestamp: at, payload: { id: 'codex-1', cwd: work } },
    { type: 'event_msg', timestamp: at, payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 10, output_tokens: 2 }, total_token_usage: { total_tokens: 12 } } } },
  ].map(x => JSON.stringify(x) + '\n').join(''));
  writeFileSync(join(roots.claude, 'one.jsonl'), JSON.stringify({
    type: 'assistant', timestamp: at, sessionId: 'claude-1', cwd: work,
    message: { id: 'msg-1', model: 'claude-test', usage: { input_tokens: 10, output_tokens: 2 } },
  }) + '\n');
  return roots;
}

it('reports logs that grew and readable usage lines per provider from the same pass', async () => {
  const result = await source.collect({
    state: undefined, settings: { enabled: true, workspaces: [work] }, log: () => {},
    signal: new AbortController().signal,
  }, { roots: fixture(), now: Date.parse('2026-12-18T12:01:00.000Z') });
  expect(result.records).toHaveLength(2);
  expect(result.provider_scan).toEqual([
    { client: 'claude-code', logs_grew: 1, usage_lines: 1 },
    { client: 'codex', logs_grew: 1, usage_lines: 1 },
  ]);
});

it('does not even list logs when usage is off', async () => {
  const calls: string[] = [];
  const result = await source.collect({
    state: undefined, settings: { enabled: false, workspaces: [] }, log: () => {},
    signal: new AbortController().signal,
  }, { io: { open: () => { calls.push('open'); throw Error('off'); }, opendir: () => { calls.push('opendir'); throw Error('off'); }, stat: () => { calls.push('stat'); throw Error('off'); } } });
  expect(calls).toEqual([]);
  expect(result.records).toEqual([]);
});
