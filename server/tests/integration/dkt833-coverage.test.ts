import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { listNotices, runNotices } from '../../src/domain/notices/service.js';
import { verdictFor } from '../../src/domain/notices/reason.js';
import { rule } from '../../src/domain/notices/rule.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { startDomain } from '../us1-helpers.js';

const helper = (name: string) =>
  import(
    /* @vite-ignore */ new URL(
      '../../../tools/docket-sync/sources/' + name + '.mjs',
      import.meta.url,
    ).href
  );
const { collect } = await helper('usage');
const { registry } = await helper('usage-outside');
const cwd = '/home/figment/orchard/plum';
const workspaces = [
  ...Array.from({ length: 675 }, (_, i) => 'C:/orchard/tree-' + i),
  cwd,
  ...Array.from({ length: 27 }, (_, i) => '/workspaces/grove-' + i),
];

it('finishes reading mixed registrations and checks notices after a full coverage window', async ({
  onTestFinished,
}) => {
  const d = startDomain();
  onTestFinished(() => d.cleanup());
  d.write(OWNER_ACTOR, (w, s) =>
    s.usage.setSettings(w, { enabled: true, coordinator_folders: [] }),
  );
  const temp = mkdtempSync(join(tmpdir(), 'orchard-'));
  onTestFinished(() => rmSync(temp, { recursive: true, force: true }));
  const roots = { claude: join(temp, 'claude'), codex: join(temp, 'codex') };
  for (const dir of Object.values(roots)) mkdirSync(dir);
  writeFileSync(
    join(roots.claude, 'fruit.jsonl'),
    JSON.stringify({
      type: 'assistant',
      timestamp: d.clock.now().toISOString(),
      cwd,
      sessionId: 'plum-secret',
      message: { id: 'fruit-secret', usage: { input_tokens: 10, output_tokens: 2 } },
    }) + '\n',
  );
  const log = vi.fn();
  const pass = await collect(
    {
      settings: { enabled: true, workspaces, session_check: null },
      log,
      signal: new AbortController().signal,
    },
    { roots, now: d.clock.now().getTime() },
  );
  expect(pass).toMatchObject({
    backlog_files: 0,
    records: [],
    outside_totals: [{ responses: 1, output: 2 }],
  });
  expect(JSON.stringify([pass.outside_totals, log.mock.calls])).not.toMatch(/plum|fruit|orchard/);
  expect.soft(pass.coverage_complete).toBe(true);
  expect.soft(registry(workspaces).ambiguous).toBe(false);
  expect.soft(log).not.toHaveBeenCalledWith('usage_registration_ambiguous', {});
  const health = () => listNotices(d.read(OWNER_ACTOR), { scope: 'all', limit: 50 }).health;
  for (let elapsed = 0; elapsed <= rule.span + rule.quarter; elapsed += rule.quarter) {
    if (elapsed) d.clock.advance(rule.quarter);
    d.services.usage.ingest(d.read(), {
      records: [],
      outside_totals: elapsed ? [] : pass.outside_totals,
      run: {
        ok: true,
        interval_ms: 300000,
        coverage_complete: pass.coverage_complete,
        backlog_files: pass.backlog_files,
        provider_scan: pass.provider_scan,
      },
    });
    runNotices(d.read(), verdictFor);
    if (!elapsed) expect(health().state).toBe('unknown');
  }
  expect(health().checked_at).not.toBeNull();
  expect(health().state).not.toBe('unknown');
});
