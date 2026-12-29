import { randomUUID } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import { startDomain, type Domain } from '../us1-helpers.js';
import { listNotices, runNotices } from '../../src/domain/notices/service.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { rule } from '../../src/domain/notices/rule.js';
import { verdictFor } from '../../src/domain/notices/reason.js';

let d: Domain;
afterEach(async () => d.cleanup());
function fixture(reverse = false) {
  d = startDomain();
  const now = d.clock.now().getTime();
  const iso = (i: number) => new Date(now - i * rule.quarter).toISOString();
  const setting = d.sql.prepare(
    'INSERT OR REPLACE INTO settings(key,value,created_at,updated_at) VALUES(?,?,?,?)',
  );
  const set = (key: string, value: unknown) =>
    setting.run(key, JSON.stringify(value), iso(0), iso(0));
  set('usage_source', { enabled: true });
  set('usage_helper_seen_at', iso(0));
  set('usage_helper_pass', {
    state: 'complete',
    coverage_start_at: iso(224),
    at: iso(0),
    backlog_files: 0,
    provider_scan: [{ client: 'codex', logs_grew: 1, usage_lines: 1 }],
  });
  const slot = d.sql.prepare(
    "INSERT INTO usage_slots(id,project_key,session_id,quarter_start,provider,responses,fresh_input,created_at,updated_at) VALUES(?,'RCP',?,?,'codex',10,100,?,?)",
  );
  const rows = Array.from({ length: 224 }, (_, i) => i + 1).flatMap((i) =>
    (i <= 12 ? ['alpha', 'beta'] : ['alpha']).map((name) => [
      name + i,
      name,
      iso(i),
      iso(i),
      iso(i),
    ]),
  );
  for (const row of reverse ? rows.reverse() : rows) slot.run(...row);
  return set;
}
it('only the individual read adds numeric evidence, stable across slot insertion orders', async () => {
  async function snapshot(reverse: boolean) {
    fixture(reverse);
    runNotices(d.read(), verdictFor);
    const r = d.read(OWNER_ACTOR);
    const row = listNotices(r, { scope: 'all', limit: 50 }).notices[0]!;
    expect(row).not.toHaveProperty('detail');
    const url = '/api/notices/' + row.id;
    expect(await (await d.server.request(url)).json()).toEqual({ notice: row });
    const response = await d.server.request(url + '?detail=history');
    expect(response.status).toBe(200);
    const { notice } = (await response.json()) as { notice: object };
    expect(notice).toMatchObject({
      detail: {
        usage: expect.arrayContaining([[d.clock.now().getTime(), 2400, 1200]]),
        current: [0, 2, 120, 10],
      },
    });
    const bytes = JSON.stringify(Reflect.get(notice, 'detail'));
    expect(bytes).not.toMatch(/session_code|alpha|beta/);
    return bytes;
  }
  const first = await snapshot(false);
  await d.cleanup();
  expect(await snapshot(true)).toBe(first);
});

it('changing feedback is versioned, independent across notices and leaves the rest of each notice unchanged', async () => {
  async function replay(reverse: boolean) {
    fixture(reverse);
    runNotices(d.read(), verdictFor);
    d.sql.exec(
      "INSERT INTO notices(id,check_name,kind,subject,started_at,last_seen_at,ended_at,reason_code,created_at,updated_at) SELECT 'second',check_name,kind,subject,started_at,last_seen_at,last_seen_at,reason_code,created_at,updated_at FROM notices",
    );
    const rows = () => d.rows<{ id: string; version: number }>('SELECT * FROM notices ORDER BY id');
    const before = rows();
    for (const { id, version } of reverse ? [...before].reverse() : before) {
      const save = (expected_version: number, useful: boolean, idempotency_key = randomUUID()) =>
        d.server.request('/api/notices/' + id + '/useful', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ expected_version, useful, idempotency_key }),
        });
      const key = randomUUID();
      const first = await save(version, id === 'second', key);
      expect(first.status).toBe(200);
      const effects = () => JSON.stringify([rows(), d.rows('SELECT * FROM events ORDER BY seq')]);
      const saved = effects();
      const repeat = await save(version, id === 'second', key);
      expect(repeat.status).toBe(200);
      expect(await repeat.json()).toEqual(await first.json());
      expect(effects()).toBe(saved);
      expect((await save(version, id !== 'second')).status).toBe(409);
      expect(effects()).toBe(saved);
      const { notice } = (await (await d.server.request('/api/notices/' + id)).json()) as {
        notice: { version: number; useful: boolean };
      };
      expect(notice.useful).toBe(id === 'second');
      expect((await save(notice.version, !notice.useful)).status).toBe(200);
    }
    const after = rows();
    expect(after).toEqual(
      before.map((row) => ({
        ...row,
        version: row.version + 2,
        useful: Number(row.id !== 'second'),
        updated_at: d.read().now,
      })),
    );
    return JSON.stringify(after);
  }
  const first = await replay(false);
  await d.cleanup();
  expect(await replay(true)).toBe(first);
});

it('records the source gap cause in notice progress', () => {
  fixture();
  const at = d.clock.now().toISOString();
  const source_gap = new Date(Date.parse(at) - rule.quarter).toISOString();
  runNotices(d.read(), verdictFor, {
    at,
    source_gap,
    state: 'complete',
    coverage_start_at: null,
    backlog_files: 1,
    provider_scan: null,
  });
  const row = d.row<{ value: string }>(
    "SELECT value FROM settings WHERE key='usage_notice_progress'",
  );
  expect(JSON.parse(row!.value).gaps).toEqual([
    { start: source_gap, end: null, cause: 'source_gap' },
  ]);
});
