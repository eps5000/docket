import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addProject, forceStatus, startDomain, type Domain } from '../us1-helpers.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';

const now = new Date('2026-11-26T06:45:00.000Z');
const session = 'b56ba7cc-27d3-43e8-b910-810e6230b9fd';
const path = 'C:/Users/sample/orca/workspaces/gameflow-app/gf-346-release';

describe('orca-presence sync contract', () => {
  let d: Domain;
  let run: string;

  beforeEach(() => {
    d = startDomain({ seed: false, now });
    addProject(d, 'GF');
    const id = d.write(d.agent('codex'), (w, s) =>
      s.items.create(w, {
        project: 'GF',
        type: 'Epic',
        title: 'Synthetic release',
        priority: 2,
        status: 'planning',
      }),
    ).id;
    forceStatus(d, id, 'progress');
    run = d.write(d.agent('codex'), (w, s) => s.runs.claim(w, { id })).run_id;
    d.sql.prepare('UPDATE runs SET workspace = ? WHERE id = ?').run(JSON.stringify({ path }), run);
  });
  afterEach(async () => d.cleanup());

  const events = (d: Domain) =>
    d
      .rows<{ type: string }>(
        "SELECT type FROM events WHERE type IN ('run.status_updated', 'sync.ingested') ORDER BY seq",
      )
      .map((event) => event.type);
  const eventCount = (d: Domain) => d.row<{ n: number }>('SELECT count(*) AS n FROM events').n;

  async function post(d: Domain) {
    const boot = await d.server.request('/api/bootstrap');
    const csrf = parseSetCookies(boot).docket_csrf!.value;
    const res = await d.server.request('/api/sync/orca-presence', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: ORIGIN,
        'sec-fetch-site': 'same-origin',
        cookie: `docket_csrf=${csrf}`,
        'x-docket-csrf': csrf,
      },
      body: JSON.stringify({
        records: [
          {
            key: `orca:${session}`,
            session,
            client: 'codex',
            item: 'GF-1',
            path,
            observed_at: d.clock.now().toISOString(),
          },
        ],
        run: { ok: true, interval_ms: 30_000 },
      }),
    });
    return { status: res.status, body: await res.json() };
  }

  it('accepts repeat passes without events and keeps presence and source health fresh', async () => {
    expect(await post(d)).toMatchObject({ status: 200, body: { accepted: 1, changed: 1 } });
    expect(events(d)).toEqual(['run.status_updated']);
    const firstAt = d.row<{ orca_presence_at: string }>(
      'SELECT orca_presence_at FROM runs WHERE id = ?',
      run,
    ).orca_presence_at;
    const afterFirstPost = eventCount(d);

    d.clock.advance(60_000);
    expect(await post(d)).toMatchObject({ status: 200, body: { accepted: 1, changed: 0 } });
    expect(eventCount(d)).toBe(afterFirstPost);
    expect(events(d)).toEqual(['run.status_updated']);
    const secondAt = d.row<{ orca_presence_at: string }>(
      'SELECT orca_presence_at FROM runs WHERE id = ?',
      run,
    ).orca_presence_at;
    expect(Date.parse(secondAt)).toBeGreaterThan(Date.parse(firstAt));
    expect(d.services.sync.source(d.read(), 'orca-presence').status).toMatchObject({
      last_success_at: d.clock.now().toISOString(),
      last_error: null,
      stale: false,
    });

    d.clock.advance(70_000);
    const id = d.row<{ item_id: string }>('SELECT item_id FROM runs WHERE id = ?', run).item_id;
    expect(d.services.items.get(d.read(), { id, view: 'summary' }).item.lead?.run_state).toBe(
      'live',
    );
    expect(await post(d)).toMatchObject({ status: 200, body: { accepted: 1, changed: 0 } });
    expect(eventCount(d)).toBe(afterFirstPost);
    expect(events(d)).toEqual(['run.status_updated']);
  });

  it('still records an event when presence becomes live again after aging out', async () => {
    expect(await post(d)).toMatchObject({ status: 200, body: { changed: 1 } });
    d.clock.advance(121_000);
    expect(await post(d)).toMatchObject({ status: 200, body: { changed: 1 } });
    expect(events(d)).toEqual(['run.status_updated', 'run.status_updated']);
  });
});
