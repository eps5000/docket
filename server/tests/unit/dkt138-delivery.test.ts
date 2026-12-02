import { describe, expect, it } from 'vitest';
import { addProject, startDomain } from '../us1-helpers.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import {
  activityForAttempt,
  attemptsFromEvents,
  percentiles,
} from '../../src/domain/delivery-metrics.js';

const event = (seq: number, item_id: string, at: string, type: string, data: object) => ({
  seq,
  item_id,
  at,
  type,
  data: JSON.stringify(data),
});
const at = (minute: number) => new Date(Date.UTC(2026, 10, 30, 12, minute)).toISOString();

describe('DKT-138 controlled Gameflow window', () => {
  it('extends the Gameflow sample with exact linked PR and CI attempt cohorts', async () => {
    const now = '2026-12-02T00:00:00.000Z';
    const d = startDomain({ seed: false, now: new Date(now) });
    try {
      addProject(d, 'GF');
      const tickets = [1, 2].map(
        (n) =>
          d.write(OWNER_ACTOR, (w, s) =>
            s.items.create(w, {
              project: 'GF',
              type: 'Task',
              title: `Sample ${n}`,
              priority: 2,
              status: 'planning',
            }),
          ).id,
      );
      const t = (minute: number) => new Date(Date.UTC(2026, 11, 1, 12, minute)).toISOString();
      d.sql
        .prepare('INSERT INTO settings (key,value,created_at,updated_at) VALUES (?,?,?,?)')
        .run('github_connection', JSON.stringify({ enabled: true }), now, now);
      d.sql
        .prepare(
          'INSERT INTO project_git (project_key,github_repo,branch_rule,created_at,updated_at) VALUES (?,?,?,?,?)',
        )
        .run('GF', 'acme/gameflow', 'warn', now, now);
      const pr = d.sql.prepare(`INSERT INTO github_prs
        (id,repo,number,title,head_branch,state,draft,head_sha,merged_at,ci,opened_at,remote_updated_at,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
      const link = d.sql.prepare(`INSERT INTO github_pr_links
        (id,pr_id,item_id,kind,created_at,updated_at) VALUES (?,?,?,?,?,?)`);
      const head = 'a'.repeat(40);
      for (const [number, state, opened, merged] of [
        [1, 'merged', 0, 20],
        [2, 'open', 5, null],
        [3, 'closed', 7, null],
        [4, 'open', 8, null],
      ] as const) {
        const id = `acme/gameflow#${number}`;
        pr.run(
          id,
          'acme/gameflow',
          number,
          `PR ${number}`,
          `dev/GF-${number}`,
          state,
          0,
          head,
          merged === null ? null : t(merged),
          'pending',
          t(opened),
          state === 'closed' ? t(10) : now,
          now,
          now,
        );
        link.run(`${id}|${tickets[0]}`, id, tickets[0], 'primary', now, now);
      }
      link.run(`acme/gameflow#1|${tickets[1]}`, 'acme/gameflow#1', tickets[1], 'related', now, now);
      const fact = (
        run: number,
        attempt: number,
        outcome: string,
        terminal: number | null,
        created: number | null,
        first: number | null,
        last: number | null,
        complete = true,
      ) => ({
        phase: 'pr_head',
        run_id: run,
        attempt,
        head_sha: head,
        outcome,
        observed_at: now,
        ...(terminal === null ? {} : { terminal_at: t(terminal) }),
        ...(created === null ? {} : { created_at: t(created) }),
        jobs_complete: complete,
        jobs_observed_at: now,
        ...(first === null ? {} : { first_job_started_at: t(first) }),
        ...(last === null ? {} : { last_job_completed_at: t(last) }),
      });
      const snapshot = (attempts: object[], missing = 'none') => ({
        head_sha: head,
        merged_sha: null,
        attempts,
        missing,
        observed_at: now,
      });
      const detail = {
        repos: { 'acme/gameflow': { last_sync_at: now, error: null } },
        delivery_ci_by_pr: {
          'acme/gameflow#1': snapshot(
            [fact(101, 1, 'failed', 12, 1, 2, 11), fact(101, 2, 'passed', 18, null, 15, 17)],
            'missing',
          ), // A merge-batch PR has no individual main-phase run.
          'acme/gameflow#2': snapshot([
            fact(102, 1, 'pending', null, 6, 8, null, false),
            fact(103, 1, 'skipped', 10, 7, null, null, false),
          ]),
          'acme/gameflow#3': snapshot([]),
          'acme/gameflow#4': snapshot([], 'ambiguous'),
        },
      };
      d.sql
        .prepare(
          `INSERT INTO sync_sources
        (name,interval_ms,last_report_at,last_success_at,records_total,detail,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?)`,
        )
        .run('github', 300_000, now, now, 4, JSON.stringify(detail), now, now);
      const report = d.services.delivery.get(d.read(), { project: 'GF', start: t(0), end: t(30) });
      expect(report.pr).toMatchObject({
        merged: { count: 1, p50_ms: 20 * 60_000, p90_ms: 20 * 60_000 },
        open_count: 2,
        closed_unmerged_count: 1,
      });
      expect(report.pr.records.find((r) => r.number === 1)?.ticket_ids).toEqual(tickets);
      expect(report.ci).toMatchObject({
        total_attempts: 4,
        pending_count: 1,
        incomplete_job_count: 0,
        skipped_canceled_count: 1,
        retry_count: 1,
        failures: { failed: 1, total: 2 },
        queue: { count: 1, p50_ms: 60_000 },
        execution: { count: 2, p50_ms: 2 * 60_000, p90_ms: 9 * 60_000 },
        wall: { count: 1, p50_ms: 10 * 60_000 },
      });
      expect(report.ci.missing_sources).toContainEqual(
        expect.objectContaining({
          number: 4,
          reason: 'Ambiguous exact workflow association',
        }),
      );
      expect(report.ci.missing_sources.some((gap) => gap.number === 1 || gap.number === 3)).toBe(
        false,
      );
      const laterWindow = d.services.delivery.get(d.read(), {
        project: 'GF',
        start: t(30),
        end: t(60),
      });
      expect(laterWindow.pr.closed_unmerged_count).toBe(0);
      expect(laterWindow.pr.records.some((row) => row.number === 3)).toBe(false);
      expect(laterWindow.ci.missing_sources.some((gap) => gap.number === 3)).toBe(false);
      expect(report.ci.records.find((r) => r.attempt === 2)?.queue_ms).toBeNull();
      d.sql.prepare("UPDATE github_prs SET state='merged',merged_at=? WHERE number=2").run(t(40));
      const mergedLater = d.services.delivery.get(d.read(), {
        project: 'GF',
        start: t(0),
        end: t(30),
      });
      expect(mergedLater.pr.open_count).toBe(2);
      expect(mergedLater.pr.records.find((r) => r.number === 2)).toMatchObject({
        censored: true,
        duration_ms: null,
      });
      d.sql.prepare("UPDATE github_prs SET state='open',merged_at=NULL WHERE number=2").run();
      d.sql.prepare('UPDATE github_prs SET head_sha=? WHERE number=1').run('abc1234');
      const shortHead = d.services.delivery.get(d.read(), {
        project: 'GF',
        start: t(0),
        end: t(30),
      });
      expect(shortHead.pr).toMatchObject({ merged: { count: 0 }, missing_head_count: 1 });
      expect(shortHead.ci.records.some((r) => r.run_id === 101)).toBe(false);
      d.sql.prepare('UPDATE github_prs SET head_sha=? WHERE number=1').run(head);
      detail.delivery_ci_by_pr['acme/gameflow#2'] = snapshot([
        fact(101, 1, 'failed', 12, 1, 2, 11),
      ]);
      d.sql
        .prepare("UPDATE sync_sources SET detail=? WHERE name='github'")
        .run(JSON.stringify(detail));
      const sharedRun = d.services.delivery.get(d.read(), {
        project: 'GF',
        start: t(0),
        end: t(30),
      });
      expect(sharedRun.ci.records.some((r) => r.run_id === 101 && r.attempt === 1)).toBe(false);
      expect(sharedRun.ci.missing_sources).toContainEqual(
        expect.objectContaining({
          reason: 'Ambiguous shared workflow run 101 attempt 1',
        }),
      );
      d.sql.prepare("UPDATE sync_sources SET last_success_at=? WHERE name='github'").run(t(0));
      expect(
        d.services.delivery.get(d.read(), { project: 'GF', start: t(0), end: t(30) }).pr.source
          .state,
      ).toBe('partial');
    } finally {
      await d.cleanup();
    }
  });
  it('counts reopenings as separate completed attempts and keeps open attempts censored', () => {
    const status = (seq: number, minute: number, old: string, next: string) =>
      event(seq, 'GF-1', at(minute), 'item.status_changed', { status: { old, new: next } });
    const rows = [
      status(1, 0, 'planning', 'ready'),
      status(2, 20, 'progress', 'done'),
      status(3, 25, 'done', 'planning'),
      status(4, 30, 'planning', 'ready'),
      status(5, 50, 'progress', 'done'),
      status(6, 55, 'done', 'ready'),
      status(7, 58, 'progress', 'done'),
      event(8, 'GF-2', at(59), 'item.status_changed', { status: { old: 'progress', new: 'done' } }),
    ];
    const result = attemptsFromEvents(
      rows,
      new Map([
        ['GF-1', 'One'],
        ['GF-2', 'Two'],
      ]),
      Date.parse(at(10)),
      Date.parse(at(60)),
    );
    expect(result.completed.map((a) => a.duration_ms)).toEqual([
      20 * 60_000,
      20 * 60_000,
      3 * 60_000,
    ]);
    expect(result.missing_start_count).toBe(1);
    expect(percentiles(result.completed.map((a) => a.duration_ms!))).toEqual({
      count: 3,
      p50_ms: 20 * 60_000,
      p90_ms: 20 * 60_000,
    });
  });

  it('keeps the first Ready across returns to Ready and closes cancellation separately', () => {
    const rows = [
      event(1, 'GF-1', at(0), 'item.status_changed', { status: { old: 'planning', new: 'ready' } }),
      event(2, 'GF-1', at(5), 'item.status_changed', { status: { old: 'ready', new: 'progress' } }),
      event(3, 'GF-1', at(30), 'item.status_changed', {
        status: { old: 'progress', new: 'ready' },
      }),
      event(4, 'GF-1', at(60), 'item.status_changed', { status: { old: 'progress', new: 'done' } }),
      event(5, 'GF-2', at(0), 'item.status_changed', { status: { old: 'planning', new: 'ready' } }),
      event(6, 'GF-2', at(10), 'item.status_changed', {
        status: { old: 'ready', new: 'canceled' },
      }),
    ];
    const result = attemptsFromEvents(
      rows,
      new Map([
        ['GF-1', 'One'],
        ['GF-2', 'Two'],
      ]),
      Date.parse(at(0)),
      Date.parse(at(120)),
    );
    expect(result.completed).toMatchObject([{ ready_seq: 1, duration_ms: 60 * 60_000 }]);
    expect(result.canceled).toMatchObject([{ item_id: 'GF-2', ready_seq: 5, canceled_seq: 6 }]);
    expect(result.open).toHaveLength(0);
  });

  it('keeps the end exclusive, flags clock skew, and uses nearest-rank p90', () => {
    const rows = [
      event(1, 'GF-1', at(10), 'item.status_changed', {
        status: { old: 'planning', new: 'ready' },
      }),
      event(2, 'GF-1', at(5), 'item.status_changed', { status: { old: 'progress', new: 'done' } }),
      event(3, 'GF-1', at(20), 'item.status_changed', { status: { old: 'done', new: 'ready' } }),
      event(4, 'GF-1', at(30), 'item.status_changed', { status: { old: 'progress', new: 'done' } }),
    ];
    const result = attemptsFromEvents(
      rows,
      new Map([['GF-1', 'One']]),
      Date.parse(at(0)),
      Date.parse(at(30)),
    );
    expect(result.completed).toMatchObject([{ duration_ms: 0, clock_skew: true }]);
    expect(result.open).toMatchObject([{ ready_seq: 3 }]);
    expect(percentiles([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).toEqual({
      count: 10,
      p50_ms: 5,
      p90_ms: 9,
    });
  });

  it('partitions overlapping observed and declared wait without double counting', () => {
    const rows = [
      event(1, 'GF-1', at(0), 'run.activity_declared', {
        run_id: 'run_a',
        phase: 'ci',
        own_session: true,
        due_at: at(10),
      }),
      event(2, 'GF-1', at(8), 'run.activity_declared', {
        run_id: 'run_a',
        phase: 'review',
        own_session: false,
        due_at: at(14),
      }),
      event(3, 'GF-1', at(12), 'run.status_updated', { run_id: 'run_a', source: 'orca-presence' }),
      event(4, 'GF-1', at(15), 'run.ended', { run_id: 'run_a' }),
      event(5, 'GF-1', at(16), 'run.check_in_overdue', { run_id: 'run_a', due_at: at(14) }),
    ];
    const result = activityForAttempt(
      'GF-1',
      Date.parse(at(0)),
      Date.parse(at(20)),
      rows,
      2 * 60_000,
    );
    expect(result).toMatchObject({
      observed_ms: 4 * 60_000,
      declared_wait_ms: 10 * 60_000,
      unknown_ms: 6 * 60_000,
    });
    expect(result.observed_ms + result.declared_wait_ms + result.unknown_ms).toBe(20 * 60_000);
    expect(result.evidence_seq).toContain(5);
  });

  it('stops each declaration at its first park even when the same run resumes', () => {
    const rows = [
      event(1, 'GF-1', at(0), 'run.activity_declared', {
        run_id: 'run_a',
        phase: 'ci',
        own_session: true,
        due_at: at(15),
      }),
      event(2, 'GF-1', at(5), 'run.parked', { run_id: 'run_a' }),
      event(3, 'GF-1', at(10), 'run.activity_declared', {
        run_id: 'run_a',
        phase: 'review',
        own_session: false,
        due_at: at(18),
      }),
      event(4, 'GF-1', at(20), 'run.ended', { run_id: 'run_a' }),
    ];
    const result = activityForAttempt(
      'GF-1',
      Date.parse(at(0)),
      Date.parse(at(20)),
      rows,
      10 * 60_000,
    );
    expect(result).toMatchObject({
      observed_ms: 5 * 60_000,
      declared_wait_ms: 8 * 60_000,
      unknown_ms: 7 * 60_000,
    });
  });

  it('reads Gameflow ticket events and all four usage categories with explicit collector coverage', async () => {
    const d = startDomain({ seed: false, now: new Date('2026-12-02T00:00:00.000Z') });
    try {
      addProject(d, 'GF');
      const id = d.write(OWNER_ACTOR, (w, s) =>
        s.items.create(w, {
          project: 'GF',
          type: 'Task',
          title: 'Controlled sample',
          priority: 2,
          status: 'planning',
        }),
      ).id;
      const t = (minute: number) => new Date(Date.UTC(2026, 10, 30, 12, minute)).toISOString();
      const addEvent = (type: string, at: string, data: object) =>
        d.sql
          .prepare(
            'INSERT INTO events (at,actor_kind,project_key,item_id,type,summary,data,mutation_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .run(at, 'system', 'GF', id, type, type, JSON.stringify(data), `fixture_${type}_${at}`);
      addEvent('item.status_changed', t(0), { status: { old: 'planning', new: 'ready' } });
      addEvent('run.activity_declared', t(2), {
        run_id: 'run_sample',
        phase: 'ci',
        own_session: true,
        due_at: t(12),
      });
      addEvent('item.status_changed', t(20), { status: { old: 'progress', new: 'done' } });
      const query = { project: 'GF', start: t(0), end: t(30) };
      expect(d.services.delivery.get(d.read(), query).usage).toMatchObject({
        collector: 'off',
        tokens: null,
      });
      d.write(OWNER_ACTOR, (w, s) =>
        s.usage.setSettings(w, {
          enabled: true,
          coordinator_folders: [{ project: 'GF', path: 'c:/coordinator' }],
        }),
      );
      expect(d.services.delivery.get(d.read(), query).usage).toMatchObject({
        collector: 'zero_turn',
        tokens: null,
      });
      for (const [index, link] of ['ticket', 'overhead', 'unlinked'].entries()) {
        d.sql
          .prepare(
            'INSERT INTO usage_turns (key,project_key,item_id,link,client,session_id,at,workspace,model,fresh_input,cached_input,cache_write,cache_write_1h,output,received_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
          )
          .run(
            `record_${index}`,
            'GF',
            link === 'ticket' ? id : null,
            link,
            'codex',
            `session_${index}`,
            t(4 + index),
            link === 'overhead' ? 'c:/coordinator' : 'c:/sample',
            'model',
            10,
            20,
            30,
            0,
            40,
            t(10),
          );
      }
      d.services.usage.ingest(d.read(), {
        records: [],
        run: { ok: true, coverage_complete: false, interval_ms: 300_000 },
      });
      const partial = d.services.delivery.get(d.read(), query);
      expect(partial.usage).toMatchObject({
        collector: 'incomplete',
        source: { state: 'unavailable' },
        tokens: null,
        turns: 3,
        linked: { turns: 1 },
        overhead: { turns: 1 },
        unlinked: { turns: 1 },
      });
      d.services.usage.ingest(d.read(), {
        records: [],
        run: { ok: true, coverage_complete: true, interval_ms: 300_000 },
      });
      const beforeCoverage = d.services.delivery.get(d.read(), query);
      expect(beforeCoverage.usage).toMatchObject({ collector: 'incomplete', tokens: null });
      d.sql
        .prepare(
          "UPDATE settings SET value = json_set(value, '$.coverage_start_at', ?) WHERE key = 'usage_helper_pass'",
        )
        .run(t(0));
      const report = d.services.delivery.get(d.read(), query);
      expect(report.tickets.completed).toEqual({
        count: 1,
        p50_ms: 20 * 60_000,
        p90_ms: 20 * 60_000,
      });
      expect(report.activity).toMatchObject({
        eligible_ms: 20 * 60_000,
        observed_ms: 2 * 60_000,
        declared_wait_ms: 8 * 60_000,
        unknown_ms: 10 * 60_000,
      });
      expect(report.usage).toMatchObject({
        collector: 'complete',
        turns: 3,
        tokens: { fresh_input: 30, cached_input: 60, cache_write: 90, output: 120 },
        linked: { turns: 1 },
        overhead: { turns: 1 },
        unlinked: { turns: 1 },
      });
      d.services.usage.ingest(d.read(), {
        records: [],
        run: { ok: false, partial: true, interval_ms: 300_000 },
      });
      expect(d.services.delivery.get(d.read(), query).usage.collector).toBe('incomplete');
      d.services.usage.ingest(d.read(), {
        records: [],
        run: { ok: true, coverage_complete: true, interval_ms: 300_000 },
      });
      expect(d.services.delivery.get(d.read(), query).usage.collector).toBe('complete');
      expect(report.tickets.attempts[0]?.item_id).toBe(id);
      expect(report.activity.intervals[0]?.evidence_seq).toHaveLength(1);
      const old = d.services.delivery.get(d.read(), {
        project: 'GF',
        start: '2026-08-01T00:00:00Z',
        end: '2026-08-02T00:00:00Z',
      });
      expect(old.usage).toMatchObject({
        collector: 'incomplete',
        tokens: null,
        source: { state: 'unavailable' },
      });
      const boundary = d.services.delivery.get(d.read(), {
        project: 'GF',
        start: t(4).replace('.000Z', 'Z'),
        end: t(5).replace('.000Z', 'Z'),
      });
      expect(boundary.usage).toMatchObject({ collector: 'complete', turns: 1 });
    } finally {
      await d.cleanup();
    }
  });

  it('stops canceled attempts and excludes future time from open attempts', async () => {
    const d = startDomain({ seed: false, now: new Date('2026-12-02T00:00:00.000Z') });
    try {
      addProject(d, 'GF');
      const id = d.write(OWNER_ACTOR, (w, s) =>
        s.items.create(w, {
          project: 'GF',
          type: 'Task',
          title: 'Open sample',
          priority: 2,
          status: 'planning',
        }),
      ).id;
      const canceledId = d.write(OWNER_ACTOR, (w, s) =>
        s.items.create(w, {
          project: 'GF',
          type: 'Task',
          title: 'Canceled sample',
          priority: 2,
          status: 'planning',
        }),
      ).id;
      const insert = d.sql.prepare(
        'INSERT INTO events (at,actor_kind,project_key,item_id,type,summary,data,mutation_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      );
      const transition = (item: string, at: string, old: string, next: string) =>
        insert.run(
          at,
          'system',
          'GF',
          item,
          'item.status_changed',
          next,
          JSON.stringify({ status: { old, new: next } }),
          `${item}_${next}`,
        );
      transition(id, '2026-12-01T23:00:00.000Z', 'planning', 'ready');
      transition(canceledId, '2026-12-01T22:30:00.000Z', 'planning', 'ready');
      transition(canceledId, '2026-12-01T22:40:00.000Z', 'ready', 'canceled');
      const report = d.services.delivery.get(d.read(), {
        project: 'GF',
        start: '2026-12-01T22:00:00.000Z',
        end: '2026-12-02T12:00:00.000Z',
      });
      expect(report.effective_end).toBe('2026-12-02T00:00:00.000Z');
      expect(report.tickets).toMatchObject({ open_count: 1, canceled_count: 1 });
      expect(report.activity).toMatchObject({ eligible_ms: 70 * 60_000, unknown_ms: 70 * 60_000 });
    } finally {
      await d.cleanup();
    }
  });
});
