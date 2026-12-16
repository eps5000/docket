/**
 * DKT-779: the docket-sync GitHub source's GraphQL quota becomes one github
 * capacity fact, and the dispatcher (unchanged) holds new starts below 500 until
 * GitHub's reset. Fake clock; no GitHub call. Docket's timer runs no pass here:
 * the test watches the commit bus that drives it and runs each pass itself.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readWorkers, runDispatcherPass } from '../../src/domain/dispatcher.js';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer, type TestServer } from './harness.js';

const MINUTE = 60_000;
const HOLD = /^Starts wait for GitHub's limit until \d\d:\d\d UTC$/;
let s: TestServer;
let commits = 0;
const sql = () => s.runtime.db.sqlite;
const now = () => s.clock.now().toISOString();
const at = (ms: number) => new Date(s.clock.now().getTime() + ms).toISOString();
const pass = () => runDispatcherPass(s.runtime.write, s.runtime.config);
const reading = (remaining: number, resetIn = 40 * MINUTE, observedIn = 0) => ({
  key: 'rate:graphql',
  kind: 'rate_limit',
  remaining,
  reset_at: at(resetIn),
  observed_at: at(observedIn),
});
const ingest = (...records: ({ key: string } & Record<string, unknown>)[]) =>
  s.runtime.services.sync.ingest(s.runtime.write, 'github', {
    records,
    run: { ok: true, interval_ms: MINUTE },
  });
const facts = () =>
  sql()
    .prepare('SELECT kind, key, value_json, reset_at, observed_at FROM capacity_facts')
    .all() as Record<string, string>[];
const events = () =>
  (
    sql().prepare("SELECT count(*) AS n FROM events WHERE type = 'sync.ingested'").get() as {
      n: number;
    }
  ).n;
const waitOf = (plan: ReturnType<typeof pass>) => plan.waits.find((w) => w.item_id === 'RCP-2');
const started = (plan: ReturnType<typeof pass>) =>
  plan.starts.some((start) => start.item_id === 'RCP-2');

beforeEach(() => {
  s = createTestServer({ env: { DOCKET_RUN_ADMISSION: '2' }, dispatcher: false });
  commits = 0;
  s.runtime.bus.on('change', () => {
    commits += 1;
  });
  insertProject(s.runtime.db, 'RCP');
  insertItem(s.runtime.db, { id: 'RCP-1', status: 'ready' });
  insertItem(s.runtime.db, { id: 'RCP-2', status: 'ready' });
  sql().prepare("UPDATE items SET type = 'Epic', producer = 'producer' WHERE id = 'RCP-1'").run();
  sql().prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = 'RCP-2'").run();
  sql()
    .prepare(
      "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_epic','RCP-1','codex','producer',1,'open',?,'session',?,?)",
    )
    .run(now(), now(), now());
  sql()
    .prepare(
      "UPDATE worker_settings SET started_by = 'docket', role_agents_json = '{\"implementer\":\"codex\"}' WHERE project_key = 'RCP'",
    )
    .run();
  sql()
    .prepare(
      "INSERT INTO settings (key, value, created_at, updated_at) VALUES ('github_connection', ?, ?, ?)",
    )
    .run(JSON.stringify({ enabled: true }), now(), now());
});
afterEach(async () => s.cleanup());

describe('DKT-779 GitHub capacity fact', () => {
  it('stores a low reading as one fact and holds new starts until the reset', () => {
    const low = reading(120);
    const before = commits;
    // GitHub sends whole seconds; Docket stores the dispatcher's own ISO form.
    expect(ingest({ ...low, reset_at: low.reset_at.replace('.000Z', 'Z') })).toMatchObject({
      accepted: 1,
      changed: 1,
    });
    expect(facts()).toEqual([
      {
        kind: 'github',
        key: 'graphql',
        value_json: JSON.stringify({ remaining: 120 }),
        reset_at: low.reset_at,
        observed_at: low.observed_at,
      },
    ]);
    // The commit reaches the bus that schedules the dispatcher's pass.
    expect(commits).toBeGreaterThan(before);
    const plan = pass();
    expect(started(plan)).toBe(false);
    expect(waitOf(plan)?.reason).toMatch(HOLD);
    expect(
      readWorkers(s.runtime.db, s.runtime.config, now(), 'RCP').waiting.find(
        (w) => w.item_id === 'RCP-2',
      ),
    ).toMatchObject({ reason: expect.stringMatching(HOLD), until: low.reset_at });
  });

  it('lets starts go ahead at or above 500, and once the reset has passed', () => {
    ingest(reading(499));
    expect(started(pass())).toBe(false);
    s.clock.advance(MINUTE);
    ingest(reading(500));
    expect(facts()).toHaveLength(1);
    expect(started(pass())).toBe(true);
  });

  it('lets starts go ahead once a low reading reaches its reset', () => {
    ingest(reading(10, 5 * MINUTE));
    expect(started(pass())).toBe(false);
    s.clock.advance(5 * MINUTE);
    expect(started(pass())).toBe(true);
  });

  it('never stops a running worker, only new starts wait', () => {
    expect(started(pass())).toBe(true);
    const dispatches = () =>
      sql().prepare("SELECT id, state FROM dispatches WHERE item_id = 'RCP-2'").all();
    const running = dispatches();
    expect(running).toHaveLength(1);
    ingest(reading(3));
    pass();
    expect(dispatches()).toEqual(running);
  });

  it('commits an event only when the hold decision changes', () => {
    // Resets are fixed times; the clock moves a minute each step.
    const base = s.clock.now().getTime();
    const resetAt = (ms: number) => new Date(base + ms).toISOString();
    const step = (remaining: number, reset: number) => {
      s.clock.advance(MINUTE);
      const [e, c] = [events(), commits];
      const out = ingest({ ...reading(remaining), reset_at: resetAt(reset) });
      expect(facts()).toHaveLength(1);
      expect(JSON.parse(facts()[0]!.value_json!)).toEqual({ remaining });
      return { event: events() - e, commit: commits - c, changed: out.changed };
    };
    const quiet = { event: 0, commit: 0, changed: 0 };
    const loud = { event: 1, commit: 1, changed: 1 };
    expect(step(4000, 40 * MINUTE)).toEqual(loud); // the first fact
    expect(step(3000, 40 * MINUTE)).toEqual(quiet); // same side of 500
    expect(step(2900, 50 * MINUTE)).toEqual(quiet); // a new reset while not holding
    expect(step(400, 50 * MINUTE)).toEqual(loud); // crossing 500 down
    expect(step(300, 50 * MINUTE)).toEqual(quiet); // still holding, same reset
    expect(step(200, 55 * MINUTE)).toEqual(loud); // a new reset while holding
    expect(facts()[0]!.reset_at).toBe(resetAt(55 * MINUTE));
    expect(step(4999, 55 * MINUTE)).toEqual(loud); // crossing 500 up
  });

  it('stores nothing without a reset, and ignores a reading it cannot trust', () => {
    const noReset: { key: string; reset_at?: string } = reading(100);
    delete noReset.reset_at;
    expect(ingest(noReset)).toMatchObject({ accepted: 0, changed: 0 });
    expect(facts()).toEqual([]);
    for (const [name, bad] of [
      ['reset not ahead', reading(100, 0)],
      ['reset more than 2 h ahead', reading(100, 2 * 60 * MINUTE + 1000)],
      ['observed more than 5 min ahead', reading(100, 40 * MINUTE, 5 * MINUTE + 1000)],
    ] as const) {
      expect({ name, out: ingest(bad) }).toMatchObject({ name, out: { changed: 0 } });
      expect(facts()).toEqual([]);
    }
    // A reading just inside each bound is stored.
    expect(ingest(reading(100, 5 * MINUTE + 2 * 60 * MINUTE, 5 * MINUTE))).toMatchObject({
      changed: 1,
    });
    expect(facts()).toHaveLength(1);
  });

  it('ignores a reading older than, or as old as, the stored one', () => {
    s.clock.advance(MINUTE);
    const newer = reading(4000);
    ingest(newer);
    expect(ingest(reading(100, 40 * MINUTE, -30_000))).toMatchObject({ changed: 0 });
    expect(ingest(reading(100, 40 * MINUTE, 0))).toMatchObject({ changed: 0 });
    expect(facts()[0]).toMatchObject({ value_json: '{"remaining":4000}' });
    expect(started(pass())).toBe(true);
  });

  it('replaces a stored fact it cannot read, with an event', () => {
    ingest(reading(4000));
    sql().prepare("UPDATE capacity_facts SET value_json = '{' WHERE key = 'graphql'").run();
    s.clock.advance(MINUTE);
    const before = events();
    expect(ingest(reading(4000))).toMatchObject({ changed: 1 });
    expect(events()).toBe(before + 1);
    expect(facts()[0]).toMatchObject({ value_json: '{"remaining":4000}' });
  });

  it('ignores the reading while GitHub sync is off', () => {
    sql()
      .prepare("UPDATE settings SET value = ? WHERE key = 'github_connection'")
      .run('{"enabled":false}');
    expect(ingest(reading(100))).toMatchObject({ changed: 0, ignored: 1 });
    expect(facts()).toEqual([]);
  });
});
