import { describe, expect, it, vi } from 'vitest';
import { producerPresence } from '../../src/domain/epic-producer.js';
import { quietLeadsOf } from '../../src/domain/quiet-lead.js';
import { startChatWakes } from '../../src/domain/chat-wakes.js';
import { SYSTEM_ACTOR, WritePath } from '../../src/domain/write.js';
import { createTestDb, insertItem, insertProject, TestClock } from '../helpers.js';
import { startDomain } from '../us1-helpers.js';

const { stalledCalls } = vi.hoisted(() => ({ stalledCalls: vi.fn() }));
vi.mock('../../src/domain/epic-rollup.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/domain/epic-rollup.js')>();
  return {
    ...actual,
    stalledEpics: (...args: Parameters<typeof actual.stalledEpics>) => {
      stalledCalls();
      return actual.stalledEpics(...args);
    },
  };
});

describe('DKT-543 chat output read cost', () => {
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
      expect(stalledCalls).toHaveBeenCalledTimes(before + 1);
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
      const epic = d.row<{ id: string }>(
        "SELECT id FROM items WHERE type='Epic' ORDER BY id LIMIT 1",
      );
      const at = d.clock.now().toISOString();
      d.sql
        .prepare('UPDATE items SET producer=?, producer_at=? WHERE id=?')
        .run('probe-producer', at, epic.id);
      const prepare = vi.spyOn(d.sql, 'prepare');
      const read = () =>
        producerPresence(d.server.runtime.db, epic.id, d.clock.now().toISOString());
      const fullScans = () =>
        prepare.mock.calls.filter(([sql]) =>
          String(sql).includes('SELECT max(at) AS at FROM events WHERE project_key'),
        ).length;
      read();
      expect(fullScans()).toBe(1);

      d.write(SYSTEM_ACTOR, (w) =>
        w.event({ type: 'chat.updated', project_key: 'RCP', summary: 'Chat output' }),
      );
      d.clock.advance(1_000);
      read();
      expect(fullScans()).toBe(1);

      const producerAt = d.clock.now().toISOString();
      d.write(d.agent('codex', { label: 'probe-producer' }), (w) =>
        w.event({
          type: 'note.added',
          item_id: epic.id,
          project_key: 'RCP',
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
      temp.db.sqlite.prepare("UPDATE items SET type='Epic' WHERE id='RCP-1'").run();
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
      const readProblems = vi.fn((_projects?: readonly string[]) => []);
      stop = startChatWakes(write, readProblems);
      expect(readProblems).toHaveBeenCalledTimes(1);
      expect(readProblems).toHaveBeenLastCalledWith(['RCP']);

      clock.advance(30_000);
      vi.advanceTimersByTime(30_000);
      expect(readProblems).toHaveBeenCalledTimes(1);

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
      expect(readProblems).toHaveBeenCalledTimes(2);
    } finally {
      stop?.();
      vi.useRealTimers();
      temp.cleanup();
    }
  });
});
