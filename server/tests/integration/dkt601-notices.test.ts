import { afterEach, expect, it } from 'vitest';
import { startDomain, type Domain, minutes } from '../us1-helpers.js';
import { listNotices, runNotices } from '../../src/domain/notices/service.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { rule } from '../../src/domain/notices/rule.js';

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
const list = () => listNotices(d.read(OWNER_ACTOR), { scope: 'all', limit: 50 }).notices;
const expected = () => ({ unexpected: false, reason: 'more_work' }) as const;

// Exercise real writes in a transaction that rolls back so random run IDs never
// enter the next observation. Compare the complete read models before writing.
function effects() {
  const r = d.read(d.agent('codex'));
  const s = d.services;
  const reads = {
    queue: s.workerMachines.workers(r, 'RCP'),
    digest: s.digest.get(r, { project: 'RCP' }),
    needs: s.views.needsYou(d.read(OWNER_ACTOR), { scope: 'all' }),
  };
  const rollback = new Error('rollback');
  let writes;
  try {
    d.write(d.agent('codex'), (w) => {
      const lead = s.runs.claim(w, { id: 'RCP-17', agent_label: 'worker' });
      const child = s.runs.startRun(w, {
        id: 'RCP-17',
        agent_label: 'helper',
        parent_run_id: lead.run_id,
      });
      const { run_id, ...budget } = s.taskBudget.observe(r, lead.run_id);
      writes = {
        claimed: !!lead.run_id,
        started: !!child.run_id,
        budget,
        matched: run_id === lead.run_id,
        stops: s.taskBudget.stopFromUsage(w),
      };
      throw rollback;
    });
  } catch (e) {
    if (e !== rollback) throw e;
  }
  expect(writes).toMatchObject({ claimed: true, started: true, matched: true });
  return { reads, writes };
}
it.each(['expected', 'unexpected', 'missing'] as const)('FR-034 isolates %s notices', (kind) => {
  fixture();
  expect(list()).toEqual([]);
  const before = effects();
  if (kind === 'missing') d.clock.advance(minutes(20));
  else
    runNotices(
      d.read(),
      kind === 'expected' ? expected : () => ({ unexpected: true, reason: 'more_steps' }),
    );
  expect(list().map((n) => n.kind)).toEqual([kind]);
  expect(effects()).toStrictEqual(before);
});
it('leaves undecided readings walkable', () => {
  fixture();
  runNotices(d.read());
  expect(list()).toEqual([]);
  expect(d.rows('SELECT * FROM notices')).toEqual([]);
  runNotices(d.read(), expected);
  expect(list()).toHaveLength(1);
});
