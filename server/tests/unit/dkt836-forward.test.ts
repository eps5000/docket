import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

const reader = await import(
  /* @vite-ignore */ new URL('../../../tools/docket-sync/sources/usage.mjs', import.meta.url).href
);
let home: string;
let roots: { claude: string; codex: string };
let file: string;
const cwd = 'c:/garden';
const line = (id: string) =>
  JSON.stringify({
    type: 'assistant',
    sessionId: 'one',
    cwd,
    timestamp: '2026-12-01T12:00:00Z',
    message: { id, usage: { input_tokens: 1 } },
  }) + '\n';
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'forward-'));
  roots = { claude: join(home, 'claude'), codex: join(home, 'codex') };
  for (const dir of Object.values(roots)) mkdirSync(dir);
  file = join(roots.claude, 'live.jsonl');
  writeFileSync(file, ' '.repeat(100000) + '\n');
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
function pass(state?: { inventory: { attempt: number } }, reserve = () => {}, legacy = false) {
  return reader.collect(
    {
      state,
      reserve,
      settings: {
        enabled: true,
        workspaces: [cwd],
        session_check: null,
        inventory: { floor: state?.inventory.attempt ?? 0, basis: 'a'.repeat(64) },
        ...(legacy ? {} : { coverage_start_at: state ? '2026-12-01T12:00:00Z' : null }),
      },
    },
    { roots, limits: { maxBytes: 8192 } },
  );
}
it('leaves old servers on full reads', async () => {
  expect((await pass(undefined, () => {}, true)).coverage_complete).toBe(false);
});
it('splits mid-write exactly once and prioritizes appends over history', async () => {
  const turn = line('split');
  appendFileSync(file, turn.slice(0, 50));
  const first = await pass(undefined, () => appendFileSync(file, turn.slice(50)));
  expect(first.coverage_complete).toBe(false);
  expect(first.records).toEqual([]);
  appendFileSync(file, line('probe'));
  const next = await pass(first.state);
  expect(next.records.map((r: { key: string }) => r.key)).toEqual([
    'claude-code:split',
    'claude-code:probe',
  ]);
  expect(next.coverage_complete).toBe(true);
  expect((await pass(next.state)).records).toEqual([]);
});
it.each(['truncate', 'replace', 'rewrite', 'lost cursor'])(
  'breaks continuity after %s',
  async (change) => {
    const first = await pass();
    expect(first.coverage_complete).toBe(true);
    if (change === 'truncate') truncateSync(file, 0);
    if (change === 'replace') {
      renameSync(file, file + '.old');
      writeFileSync(file, '');
    }
    if (change === 'rewrite') writeFileSync(file, 'x'.repeat(100000) + '\n');
    if (change === 'lost cursor') first.state.files = {};
    expect((await pass(first.state)).coverage_complete).toBe(false);
  },
);
it.each([false, true])('deletion with unread forward bytes = %s', async (unread) => {
  const first = await pass();
  appendFileSync(file, unread ? 'partial' : line('ok'));
  const next = await pass(first.state);
  rmSync(file);
  expect((await pass(next.state)).coverage_complete).toBe(!unread);
});
