/**
 * Reading routes (BUILD_SPEC §7; contracts/ui-api.md US2): the shell, Needs
 * you, Work, the item page, Agents and search. `GET /api/stream` is B2's
 * (api/stream.ts).
 *
 * Placeholders (tasks.md T045): each route is guarded and validated, and
 * calls its service; stubs answer 501 until US2 (T073) implements them.
 * `layout=timeline` takes its `timeline` section from the forecast service (US8).
 */
import type { Env, Hono } from 'hono';
import { createHash, randomUUID } from 'node:crypto';
import type { WorkResponse } from '@docket/shared';
import { defineRoute, type RouteDeps } from '../define.js';

export function readRoutes<E extends Env>(api: Hono<E>, deps: RouteDeps): void {
  // A new server/database must not reuse an old validator with the same counters.
  const workGeneration = randomUUID();
  const workCache = new Map<string, WorkResponse>();
  defineRoute(api, 'bootstrap.get', deps, ({ services, read }) => services.views.bootstrap(read));

  defineRoute(api, 'needsYou.get', deps, ({ services, read, query }) =>
    services.views.needsYou(read, query),
  );

  // Decision 43: the Overview metrics, and the list behind each number.
  defineRoute(api, 'overview.get', deps, ({ services, read, query }) =>
    services.views.overview(read, query),
  );

  defineRoute(api, 'overview.items', deps, ({ services, read, query }) =>
    services.views.overviewItems(read, query),
  );

  defineRoute(api, 'delivery.get', deps, ({ services, read, query }) =>
    services.delivery.get(read, query),
  );
  defineRoute(api, 'estimateTrends.get', deps, ({ services, read, query }) =>
    services.estimateTrends.get(read, query),
  );

  // Decision 48: one day's brief.
  defineRoute(api, 'brief.get', deps, ({ services, read, query }) =>
    services.views.brief(read, query),
  );

  defineRoute(api, 'work.get', deps, ({ c, services, read, query }) => {
    // The event primary key and connection counters answer this without building Work.
    // total_changes catches signal/presence updates that deliberately emit no event;
    // data_version catches commits made by another SQLite connection.
    const latest = read.db.sqlite
      .prepare(
        'SELECT (SELECT seq FROM events ORDER BY seq DESC LIMIT 1) AS seq, total_changes() AS writes',
      )
      .get() as { seq: number | null; writes: number };
    const externalWrites = read.db.sqlite.pragma('data_version', { simple: true }) as number;
    // Current activity, leases, wait kinds and forecasts can change as time passes.
    const minute = Math.floor(Date.parse(read.now) / 60_000);
    const queryHash = createHash('sha256').update(JSON.stringify(query)).digest('hex').slice(0, 16);
    const etag = `"work-${workGeneration}-${queryHash}-${latest.seq ?? 0}-${latest.writes}-${externalWrites}-${minute}"`;
    if (c.req.header('if-none-match') === etag) {
      return new Response(null, {
        status: 304,
        headers: { etag, 'cache-control': 'private, no-cache' },
      });
    }
    c.header('etag', etag);
    c.header('cache-control', 'private, no-cache');
    // The ETag already describes a stable Work projection for this actor and
    // minute. Reuse it for clients requesting a full body during a sync burst.
    const cacheKey = `${etag}:${JSON.stringify(read.actor)}`;
    const cached = query.layout === 'timeline' ? undefined : workCache.get(cacheKey);
    if (cached) return cached;
    const work = services.views.work(read, query);
    if (query.layout !== 'timeline') {
      if (workCache.size >= 8) workCache.delete(workCache.keys().next().value!);
      workCache.set(cacheKey, work);
    }
    if (query.layout !== 'timeline' || query.level === 'epics') return work;
    return { ...work, timeline: services.forecast.timeline(read, query) };
  });

  defineRoute(api, 'items.get', deps, ({ services, read, params }) =>
    services.views.itemDetail(read, params),
  );
  defineRoute(api, 'projects.noEpic', deps, ({ services, read, params }) =>
    services.views.noEpic(read, params),
  );
  defineRoute(api, 'items.activity', deps, ({ services, read, params, query }) =>
    services.views.itemActivity(read, { ...params, ...query }),
  );

  // Decision 48: the longest chain of open blockers to a goal.
  defineRoute(api, 'items.criticalPath', deps, ({ services, read, params }) =>
    services.subgraph.criticalPath(read, params),
  );

  // Decision 54: which open epic a new agent can take without parking.
  defineRoute(api, 'projects.pickEpic', deps, ({ services, read, params }) =>
    services.subgraph.pickEpic(read, params),
  );

  // DKT-301 (DKT-292 S2): the bounded ranked and candidate pages, and next to start.
  defineRoute(api, 'roadmap.get', deps, ({ services, read, query }) =>
    services.views.roadmap(read, query),
  );

  defineRoute(api, 'agents.list', deps, ({ services, read, query }) =>
    services.views.agents(read, query),
  );

  defineRoute(api, 'runs.custody', deps, ({ services, read, params }) =>
    services.views.runCustody(read, params),
  );

  defineRoute(api, 'search.get', deps, ({ services, read, query }) =>
    services.search.palette(read, query),
  );
}
