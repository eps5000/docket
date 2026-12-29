import { describe, expect, it, vi } from 'vitest';
import type * as EpicRollup from '../../src/domain/epic-rollup.js';
import type { Problem } from '@docket/shared';
import { producerPresence } from '../../src/domain/epic-producer.js';
import { quietLeadsOf } from '../../src/domain/quiet-lead.js';
import { startChatWakes } from '../../src/domain/chat-wakes.js';
import { producerWakeProblem, PROBLEM_RESOLVERS } from '../../src/domain/needs-you-routing.js';
import { SYSTEM_ACTOR, WritePath } from '../../src/domain/write.js';
import { createTestDb, insertItem, insertProject, TestClock } from '../helpers.js';
import { startDomain } from '../us1-helpers.js';

const { stalledCalls } = vi.hoisted(() => ({ stalledCalls: vi.fn() }));
vi.mock('../../src/domain/epic-rollup.js', async (importOriginal) => {
  const actual = await importOriginal<typeof EpicRollup>();
  return {
    ...actual,
    stalledEpics: (...args: Parameters<typeof actual.stalledEpics>) => {
      stalledCalls();
      return actual.stalledEpics(...args);
    },
  };
});

describe('DKT-543 chat output read cost', () => {
  it('matches full producer problem facts for two hosted epics and an external blocker', async () => {
    const d = startDomain();
    try {
      for (const id of [
        'RCP-900',
        'RCP-901',
        'RCP-902',
        'RCP-903',
        'RCP-904',
        'RCP-905',
        'RCP-906',
        'RCP-907',
        'RCP-908',
      ])
        insertItem(d.server.runtime.db, { id, status: 'progress' });
      d.sql
        .prepare("UPDATE items SET type='Epic' WHERE id IN ('RCP-900','RCP-901','RCP-904')")
        .run();
      d.sql.prepare("UPDATE items SET epic_id='RCP-900' WHERE id='RCP-902'").run();
      d.sql
        .prepare("UPDATE items SET epic_id='RCP-901',status='canceled' WHERE id='RCP-903'")
        .run();
      d.sql.prepare("UPDATE items SET epic_id='RCP-904' WHERE id='RCP-905'").run();
      d.sql.prepare("UPDATE items SET epic_id='RCP-901',status='done' WHERE id='RCP-906'").run();
      d.sql.prepare("UPDATE items SET epic_id='RCP-900' WHERE id IN ('RCP-907','RCP-908')").run();
      const at = d.clock.now().toISOString();
      d.sql
        .prepare("UPDATE items SET created_at=?,updated_at=? WHERE id LIKE 'RCP-9%'")
        .run(at, at);
      const link = (id: string, from: string, to: string, satisfiedWhen: string | null = null) =>
        d.sql
          .prepare(
            "INSERT INTO links (id,from_id,to_id,type,satisfied_when,created_by,created_at,updated_at) VALUES (?,?,?,'blocks',?,'fixture',?,?)",
          )
          .run(id, from, to, satisfiedWhen, at, at);
      link('lnk_wake_cycle_a', 'RCP-907', 'RCP-908');
      link('lnk_wake_cycle_b', 'RCP-908', 'RCP-907');
      link('lnk_wake_deferred', 'RCP-906', 'RCP-902', 'verified');
      d.sql
        .prepare(
          "INSERT INTO hr_items (id,item_id,position,text,state,added_by,created_at,updated_at) VALUES ('hr_wake_deferred','RCP-906',1,'Review','deferred','fixture',?,?)",
        )
        .run(at, at);
      d.sql.prepare("UPDATE items SET planned_start='2026-11-07' WHERE id='RCP-905'").run();
      d.sql.prepare("UPDATE items SET planned_end='2026-11-08' WHERE id='RCP-902'").run();
      link('lnk_wake_date', 'RCP-902', 'RCP-905');
      d.sql
        .prepare(
          "INSERT INTO shared_parts (id,project_key,key,kind,paths,created_by,created_at,updated_at) VALUES ('spt_wake','RCP','file:wake.ts','file','[]','fixture',?,?)",
        )
        .run(at, at);
      d.sql.prepare("UPDATE shared_parts SET append_only=1 WHERE id='spt_wake'").run();
      d.sql
        .prepare(
          "INSERT INTO item_shared_changes (id,item_id,part_key,change,declared_by,declared_at,created_at,updated_at) VALUES ('isc_wake','RCP-902','file:wake.ts','change','fixture',?,?,?)",
        )
        .run(at, at, at);
      d.sql
        .prepare(
          "INSERT INTO radar_findings (id,project_key,branch_a,branch_b,item_a,item_b,files,seen_at,created_at,updated_at) VALUES ('rdf_wake','RCP','branch-a','branch-b','RCP-902','RCP-905','[\"wake.ts\"]',?,?,?)",
        )
        .run(at, at, at);
      d.sql
        .prepare(
          "INSERT INTO packets (id,item_id,round,content_hash,created_by,state,created_at,updated_at) VALUES ('pkt_wake','RCP-904',1,?,'fixture','decided',?,?)",
        )
        .run('a'.repeat(64), at, at);
      d.sql
        .prepare(
          "INSERT INTO hr_items (id,item_id,position,text,state,added_by,created_at,updated_at) VALUES ('hr_wake_promotion','RCP-904',1,'Accept','approved','fixture',?,?)",
        )
        .run(at, at);
      d.sql
        .prepare(
          "INSERT INTO review_decisions (id,packet_id,hr_item_id,kind,decided_at,created_at,updated_at) VALUES ('rd_wake','pkt_wake','hr_wake_promotion','approve',?,?,?)",
        )
        .run(at, at, at);
      d.sql
        .prepare(
          "INSERT INTO release_promotions (id,epic_id,project_key,accept_decision_id,state,step,created_at,updated_at) VALUES ('rpr_wake','RCP-904','RCP','rd_wake','failed','promote',?,?)",
        )
        .run(at, at);
      d.sql
        .prepare(
          "INSERT INTO runs (id,item_id,client,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_wake_stale','RCP-908','codex',1,'open',?,'session',?,?)",
        )
        .run(at, at, at);
      d.sql
        .prepare(
          `INSERT INTO links (id,from_id,to_id,type,created_by,created_at,updated_at)
         VALUES ('lnk_wake_external','RCP-903','RCP-902','blocks','fixture',?,?)`,
        )
        .run(at, at);
      d.sql
        .prepare(
          `INSERT INTO runs (id,item_id,client,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at)
         VALUES ('run_wake_failed','RCP-905','codex',1,'failed',?,'report',?,?)`,
        )
        .run(at, at, at);
      // DKT-711: a verifier requested on RCP-902, lost for good, whose end woke nobody.
      d.sql
        .prepare(
          "INSERT INTO runs (id,item_id,client,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_wake_asked','RCP-902','codex',0,'interrupted',?,'report',?,?)",
        )
        .run(at, at, at);
      d.sql
        .prepare(
          "INSERT INTO dispatches (id,project_key,item_id,role,run_id,agent,state,reason,requested_by,created_at,ended_at) VALUES ('dp_wake_asked','RCP','RCP-902','verifier','run_wake_asked','codex','lost','Lost','producer',?,?)",
        )
        .run(at, at);
      d.clock.advance(4 * 24 * 60 * 60_000);
      const full = d.services.views.needsYou(d.read(), { scope: 'RCP' });
      const hosted = new Set(['RCP-900', 'RCP-902', 'RCP-904', 'RCP-905', 'RCP-907', 'RCP-908']);
      const facts = (problems: readonly Problem[]) =>
        problems
          .filter((p) => producerWakeProblem(p) && !!p.item_id && hosted.has(p.item_id))
          .map((p) => ({
            id: p.id,
            item_id: p.item_id,
            reason: p.reason,
            observed_at: p.observed_at,
          }))
          .sort((a, b) => String(a.id).localeCompare(String(b.id)));
      const expected = facts([...full.problems, ...(full.agent_problems ?? [])]);
      const actual = facts(
        d.services.views.producerProblems(d.read(), 'RCP', ['RCP-900', 'RCP-904']).problems,
      );
      expect(actual).toEqual(expected);
      expect(actual.some((p) => p.id === 'canceled_blocker:lnk_wake_external')).toBe(true);
      expect(actual.some((p) => p.id === 'failed_run:run_wake_failed')).toBe(true);
      expect(actual.every((p) => p.id !== 'cross_epic_link:lnk_wake_external')).toBe(true);
      const kinds = new Set(
        d.services.views
          .producerProblems(d.read(), 'RCP', ['RCP-900', 'RCP-904'])
          .problems.filter((p) => p.item_id && hosted.has(p.item_id))
          .map((p) => p.kind),
      );
      const itemlessOrEvented = new Set([
        'agent_files_drift',
        'workflow_missing',
        'check_in_overdue',
        'missed_pickup',
        'stalled_chain',
        // Kept in the API kind union for old clients; failed deploys now create a Bug.
        'promote_failed',
        // This fixture has no quiet discussion; dkt608-discuss.test.ts covers that problem.
        'discussion_quiet',
        // DKT-711: the planner's run.wait_flagged wakes; the Problem only if that woke nobody.
        'start_stopped',
        // The run ending already tells the producer.
        'worker_restart_exhausted',
      ]);
      const producerKinds = Object.entries(PROBLEM_RESOLVERS)
        .filter(([kind, [route]]) => route === 'producer' && !itemlessOrEvented.has(kind))
        .map(([kind]) => kind)
        .sort();
      expect([...kinds].sort()).toEqual(producerKinds);
      // The classifier is derived from the exhaustive resolver table. New
      // problem kinds require a resolver and follow its producer route here.
      for (const [kind, [route]] of Object.entries(PROBLEM_RESOLVERS)) {
        const candidate = { kind, item_id: 'RCP-902' } as Problem;
        expect(producerWakeProblem(candidate)).toBe(
          route === 'producer' &&
            kind !== 'check_in_overdue' &&
            kind !== 'missed_pickup' &&
            kind !== 'worker_restart_exhausted',
        );
      }
    } finally {
      await d.cleanup();
    }
  });
  it('keeps the stalled-epic Work result through a chat output event', async () => {
    const d = startDomain();
    try {
      stalledCalls.mockClear();
      const work = () =>
        d.services.views.work(d.read(), { scope: 'RCP', level: 'epics', layout: 'board' });
      work();
      const before = stalledCalls.mock.calls.length;
      expect(before).toBeGreaterThan(0);

      d.write(SYSTEM_ACTOR, (w) =>
        w.event({ type: 'chat.updated', project_key: 'RCP', summary: 'Chat output' }),
      );
      d.clock.advance(1_000);
      work();
      expect(stalledCalls).toHaveBeenCalledTimes(before);

      d.write(SYSTEM_ACTOR, (w) =>
        w.event({
          type: 'item.updated',
          item_id: 'RCP-17',
          project_key: 'RCP',
          summary: 'Work changed',
        }),
      );
      d.clock.advance(1_000);
      work();
      expect(stalledCalls).toHaveBeenCalledTimes(before * 2);
    } finally {
      await d.cleanup();
    }
  });

  it('does not rescan run writes when a chat output has no run id', async () => {
    const d = startDomain();
    try {
      const runId = d.write(d.agent('codex'), (w, s) =>
        s.runs.claim(w, { id: 'RCP-17', agent_label: 'perf-worker' }),
      ).run_id;
      const prepare = vi.spyOn(d.sql, 'prepare');
      const read = () =>
        quietLeadsOf(d.server.runtime.db, [runId], d.clock.now().toISOString(), 60_000);
      const scans = () =>
        prepare.mock.calls.filter(([sql]) =>
          String(sql).includes('SELECT run_id, max(at) AS at FROM events'),
        ).length;
      read();
      expect(scans()).toBe(1);

      d.write(SYSTEM_ACTOR, (w) =>
        w.event({ type: 'chat.updated', project_key: 'RCP', summary: 'Chat output' }),
      );
      d.clock.advance(1_000);
      read();
      expect(scans()).toBe(1);

      d.write(d.agent('codex', { run_id: runId }), (w) =>
        w.event({ type: 'note.added', item_id: 'RCP-17', project_key: 'RCP', summary: 'Run work' }),
      );
      d.clock.advance(1_000);
      read();
      expect(scans()).toBe(2);
    } finally {
      await d.cleanup();
    }
  });

  it('does not repeat the producer event history scan for a chat output', async () => {
    const d = startDomain();
    try {
      const epic = d.row<{ id: string; project_key: string }>(
        "SELECT id,project_key FROM items WHERE type='Epic' ORDER BY id LIMIT 1",
      );
      const at = d.clock.now().toISOString();
      d.sql
        .prepare('UPDATE items SET producer=?, producer_at=? WHERE id=?')
        .run('probe-producer', at, epic.id);
      const prepare = vi.spyOn(d.sql, 'prepare');
      const read = () =>
        producerPresence(d.server.runtime.db, epic.id, d.clock.now().toISOString());
      const fullScans = () =>
        prepare.mock.calls.filter(([sql]) => {
          const text = String(sql);
          return (
            text.includes('SELECT max(at) AS at FROM events WHERE project_key') ||
            text.includes('GROUP BY normalized_name')
          );
        }).length;
      read();
      expect(fullScans()).toBe(1);

      d.write(SYSTEM_ACTOR, (w) =>
        w.event({ type: 'chat.updated', project_key: epic.project_key, summary: 'Chat output' }),
      );
      d.clock.advance(1_000);
      read();
      expect(fullScans()).toBe(1);

      const producerAt = d.clock.now().toISOString();
      d.write(d.agent('codex', { label: 'probe-producer' }), (w) =>
        w.event({
          type: 'note.added',
          item_id: epic.id,
          project_key: epic.project_key,
          summary: 'Producer work',
        }),
      );
      d.clock.advance(1_000);
      expect(read()?.last_seen).toBe(producerAt);
    } finally {
      await d.cleanup();
    }
  });

  it('scans only hosted projects and skips an unchanged producer scan', () => {
    const temp = createTestDb();
    const clock = new TestClock(new Date('2026-11-14T11:00:00.000Z'));
    let stop: (() => void) | undefined;
    vi.useFakeTimers();
    try {
      insertProject(temp.db, 'RCP');
      insertProject(temp.db, 'OTHER');
      insertItem(temp.db, { id: 'RCP-1', status: 'progress' });
      insertItem(temp.db, { id: 'RCP-2', status: 'progress' });
      temp.db.sqlite.prepare("UPDATE items SET type='Epic' WHERE id='RCP-1'").run();
      temp.db.sqlite.prepare("UPDATE items SET epic_id='RCP-1' WHERE id='RCP-2'").run();
      const at = clock.now().toISOString();
      temp.db.sqlite
        .prepare(
          "INSERT INTO chats (id,project_key,scope,item_id,role,status,created_at,updated_at) VALUES ('ch_e_RCP-1','RCP','epic','RCP-1','producer','idle',?,?)",
        )
        .run(at, at);
      temp.db.sqlite
        .prepare(
          "INSERT INTO runs (id,item_id,client,session_id,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_hosted','RCP-1','codex','mcp_hosted',1,'open',?,'session',?,?)",
        )
        .run(at, at, at);
      temp.db.sqlite
        .prepare(
          "INSERT INTO chat_turns (id,chat_id,trigger_json,agent,state,mcp_session_id) VALUES ('ct_hosted','ch_e_RCP-1','[]','codex','done','mcp_hosted')",
        )
        .run();

      const write = new WritePath({ db: temp.db, clock: clock.now });
      const start = clock.now().getTime();
      const readProblems = vi.fn((_project: string, _ids: readonly string[]) => ({
        problems:
          clock.now().getTime() >= start + 390_000
            ? [
                {
                  id: 'failed_run:clock-only',
                  kind: 'failed_run',
                  item_id: 'RCP-2',
                  run_id: 'run_clock',
                  reason: 'Clock-only producer problem',
                  observed_at: new Date(start + 390_000).toISOString(),
                } as Problem,
              ]
            : [],
        nextDeadlineAt: clock.now().getTime() < start + 90_000 ? start + 90_000 : null,
      }));
      stop = startChatWakes(write, readProblems);
      expect(readProblems).toHaveBeenCalledTimes(1);
      expect(readProblems).toHaveBeenLastCalledWith('RCP', ['RCP-1']);

      clock.advance(30_000);
      vi.advanceTimersByTime(30_000);
      expect(readProblems).toHaveBeenCalledTimes(1);

      write.run({ actor: SYSTEM_ACTOR, operation: 'test.chat-output', args: {} }, (w) =>
        w.event({ type: 'chat.updated', project_key: 'RCP', summary: 'Output' }),
      );
      clock.advance(30_000);
      vi.advanceTimersByTime(30_000);
      expect(readProblems).toHaveBeenCalledTimes(1);

      // An unrelated project never enters the read callback.
      write.run({ actor: SYSTEM_ACTOR, operation: 'test.other-project', args: {} }, (w) =>
        w.event({ type: 'item.updated', project_key: 'OTHER', summary: 'Other work' }),
      );
      clock.advance(30_000);
      vi.advanceTimersByTime(30_000);
      expect(readProblems).toHaveBeenCalledTimes(2);
      expect(
        readProblems.mock.calls.every(([project, ids]) => project === 'RCP' && ids[0] === 'RCP-1'),
      ).toBe(true);

      // The clock deadline alone causes a scan on the first 30-second tick.
      clock.advance(30_000);
      vi.advanceTimersByTime(30_000);
      expect(readProblems).toHaveBeenCalledTimes(2);

      clock.advance(300_000);
      vi.advanceTimersByTime(300_000);
      expect(readProblems).toHaveBeenCalledTimes(3);
      expect(temp.db.sqlite.prepare('SELECT count(*) AS n FROM chat_wakes').get()).toEqual({
        n: 1,
      });

      write.run({ actor: SYSTEM_ACTOR, operation: 'test.problem-change', args: {} }, (w) =>
        w.event({
          type: 'question.answered',
          item_id: 'RCP-1',
          project_key: 'RCP',
          summary: 'Changed',
        }),
      );
      clock.advance(30_000);
      vi.advanceTimersByTime(30_000);
      expect(readProblems).toHaveBeenCalledTimes(4);
    } finally {
      stop?.();
      vi.useRealTimers();
      temp.cleanup();
    }
  });

  it.each(['stale_run', 'stalled_chain'] as const)(
    'wakes for %s on the first tick after its deadline without an event',
    (kind) => {
      const temp = createTestDb();
      const clock = new TestClock(new Date('2026-11-14T11:00:00.000Z'));
      const start = clock.now().getTime();
      let stop: (() => void) | undefined;
      vi.useFakeTimers();
      try {
        insertProject(temp.db, 'RCP');
        insertItem(temp.db, { id: 'RCP-1', status: 'progress' });
        insertItem(temp.db, { id: 'RCP-2', status: 'progress' });
        temp.db.sqlite.prepare("UPDATE items SET type='Epic' WHERE id='RCP-1'").run();
        temp.db.sqlite.prepare("UPDATE items SET epic_id='RCP-1' WHERE id='RCP-2'").run();
        const at = clock.now().toISOString();
        temp.db.sqlite
          .prepare(
            "INSERT INTO chats (id,project_key,scope,item_id,role,status,created_at,updated_at) VALUES ('ch_e_RCP-1','RCP','epic','RCP-1','producer','idle',?,?)",
          )
          .run(at, at);
        temp.db.sqlite
          .prepare(
            "INSERT INTO runs (id,item_id,client,session_id,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_hosted','RCP-1','codex','mcp_hosted',1,'open',?,'session',?,?)",
          )
          .run(at, at, at);
        temp.db.sqlite
          .prepare(
            "INSERT INTO chat_turns (id,chat_id,trigger_json,agent,state,mcp_session_id) VALUES ('ct_hosted','ch_e_RCP-1','[]','codex','done','mcp_hosted')",
          )
          .run();
        const write = new WritePath({ db: temp.db, clock: clock.now });
        const problem = {
          id: `${kind}:probe`,
          kind,
          item_id: kind === 'stale_run' ? 'RCP-2' : 'RCP-1',
          run_id: kind === 'stale_run' ? 'run_child' : null,
          reason: 'Timed producer problem',
          observed_at: new Date(start + 60_000).toISOString(),
        } as Problem;
        stop = startChatWakes(write, () => ({
          problems: clock.now().getTime() >= start + 60_000 ? [problem] : [],
          nextDeadlineAt: clock.now().getTime() < start + 60_000 ? start + 60_000 : null,
        }));
        clock.advance(30_000);
        vi.advanceTimersByTime(30_000);
        expect(temp.db.sqlite.prepare('SELECT count(*) AS n FROM chat_wakes').get()).toEqual({
          n: 0,
        });
        clock.advance(30_000);
        vi.advanceTimersByTime(30_000);
        expect(temp.db.sqlite.prepare('SELECT count(*) AS n FROM chat_wakes').get()).toEqual({
          n: 1,
        });
        clock.advance(30_000);
        vi.advanceTimersByTime(30_000);
        expect(temp.db.sqlite.prepare('SELECT count(*) AS n FROM chat_wakes').get()).toEqual({
          n: 1,
        });
      } finally {
        stop?.();
        vi.useRealTimers();
        temp.cleanup();
      }
    },
  );

  it('does not cache a rolled-back producer event or run write', async () => {
    const d = startDomain();
    try {
      const epic = d.row<{ id: string; project_key: string }>(
        "SELECT id,project_key FROM items WHERE type='Epic' ORDER BY id LIMIT 1",
      );
      const at = d.clock.now().toISOString();
      d.sql
        .prepare('UPDATE items SET producer=?, producer_at=? WHERE id=?')
        .run('probe-producer', at, epic.id);
      const runId = d.write(d.agent('codex'), (w, s) =>
        s.runs.claim(w, { id: epic.id, agent_label: 'probe-worker' }),
      ).run_id;
      const seen = () =>
        producerPresence(d.server.runtime.db, epic.id, d.clock.now().toISOString())?.last_seen;
      const writes = () =>
        quietLeadsOf(d.server.runtime.db, [runId], d.clock.now().toISOString(), 60_000);
      seen();
      writes();
      d.clock.advance(60_000);
      expect(() =>
        d.write(d.agent('codex', { label: 'probe-producer', run_id: runId }), (w) => {
          w.event({
            type: 'note.added',
            item_id: epic.id,
            project_key: epic.project_key,
            summary: 'rolled back',
          });
          seen();
          writes();
          throw new Error('rollback');
        }),
      ).toThrow('rollback');
      d.clock.advance(60_000);
      const real = d.clock.now().toISOString();
      d.write(d.agent('codex', { label: 'probe-producer', run_id: runId }), (w) =>
        w.event({
          type: 'note.added',
          item_id: epic.id,
          project_key: epic.project_key,
          summary: 'committed',
        }),
      );
      expect(seen()).toBe(real);
      expect(writes().has(epic.id)).toBe(false);
    } finally {
      await d.cleanup();
    }
  });

  it('sets a stale-run deadline for a lead kept active only by a helper', async () => {
    const d = startDomain();
    try {
      const epic = d.row<{ id: string }>(
        "SELECT id FROM items WHERE type='Epic' ORDER BY id LIMIT 1",
      );
      const ticket = d.row<{ id: string }>('SELECT id FROM items WHERE epic_id=? LIMIT 1', epic.id);
      d.sql.prepare("UPDATE runs SET state='finished'").run();
      const t0 = d.clock.now().getTime();
      const iso = (m: number) => new Date(t0 + m * 60_000).toISOString();
      d.sql
        .prepare(
          "INSERT INTO runs (id,item_id,client,label,session_id,is_lead,state,last_signal_at,last_signal_kind,lease_expires_at,created_at,updated_at) VALUES ('run_wake_lead',?,'codex','lead','sA',1,'open',?,'session',?,?,?)",
        )
        .run(ticket.id, iso(0), iso(600), iso(0), iso(0));
      d.sql
        .prepare(
          "INSERT INTO runs (id,item_id,parent_run_id,client,label,session_id,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_wake_helper',?,'run_wake_lead','codex','helper','sB',0,'open',?,'session',?,?)",
        )
        .run(ticket.id, iso(20), iso(0), iso(0));
      const read = () =>
        d.services.views.producerProblems(d.read(), ticket.id.slice(0, ticket.id.indexOf('-')), [
          epic.id,
        ]);
      const deadline = read().nextDeadlineAt;
      expect(deadline).toBe(t0 + 50 * 60_000);
      d.clock.advance(50 * 60_000);
      expect(
        read().problems.some((p) => p.kind === 'stale_run' && p.run_id === 'run_wake_lead'),
      ).toBe(true);
    } finally {
      await d.cleanup();
    }
  });

  it('the real problem read wakes once within one tick of a helper-supported stale deadline', async () => {
    const d = startDomain();
    let stop: (() => void) | undefined;
    vi.useFakeTimers();
    try {
      const epic = d.row<{ id: string; project_key: string }>(
        "SELECT id,project_key FROM items WHERE type='Epic' ORDER BY id LIMIT 1",
      );
      const ticket = d.row<{ id: string }>('SELECT id FROM items WHERE epic_id=? LIMIT 1', epic.id);
      d.sql.prepare("UPDATE runs SET state='finished'").run();
      const at = d.clock.now().toISOString();
      const helperAt = new Date(d.clock.now().getTime() + 20 * 60_000).toISOString();
      d.sql
        .prepare(
          "INSERT INTO chats (id,project_key,scope,item_id,role,status,created_at,updated_at) VALUES (?,?,'epic',?,'producer','idle',?,?)",
        )
        .run(`ch_e_${epic.id}`, epic.project_key, epic.id, at, at);
      d.sql
        .prepare(
          "INSERT INTO runs (id,item_id,client,session_id,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_wake_hosted',?,'codex','mcp_hosted',1,'open',?,'session',?,?)",
        )
        .run(epic.id, at, at, at);
      d.sql
        .prepare(
          "INSERT INTO chat_turns (id,chat_id,trigger_json,agent,state,mcp_session_id) VALUES ('ct_wake_hosted',?,'[]','codex','done','mcp_hosted')",
        )
        .run(`ch_e_${epic.id}`);
      d.sql
        .prepare(
          "INSERT INTO runs (id,item_id,client,session_id,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_wake_child',?,'codex','mcp_child',1,'open',?,'session',?,?)",
        )
        .run(ticket.id, at, at, at);
      d.sql
        .prepare(
          "INSERT INTO runs (id,item_id,parent_run_id,client,session_id,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_wake_helper',?,'run_wake_child','codex','mcp_helper',0,'open',?,'session',?,?)",
        )
        .run(ticket.id, helperAt, at, at);
      stop = startChatWakes(d.server.runtime.write, (project, ids) =>
        d.services.views.producerProblems(d.read(), project, ids),
      );
      await vi.advanceTimersByTimeAsync(0);
      const count = () =>
        d.row<{ n: number }>(
          "SELECT count(*) AS n FROM chat_wakes WHERE event_type='problem.stale_run' AND chat_id=?",
          `ch_e_${epic.id}`,
        ).n;
      d.clock.advance(49 * 60_000);
      await vi.advanceTimersByTimeAsync(49 * 60_000);
      expect(count()).toBe(0);
      d.clock.advance(60_000);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(count()).toBe(1);
      d.clock.advance(30_000);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(count()).toBe(1);
    } finally {
      stop?.();
      vi.useRealTimers();
      await d.cleanup();
    }
  });
});
