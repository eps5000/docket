/**
 * Updating Docket from its UI (DKT-100; BUILD_SPEC §5.50). The owner's routes
 * and the host updater's poll and report, behind `/api`'s owner guards. The
 * updater reaches Docket over loopback HTTP, like docket-sync; the container
 * gets no Docker socket and calls nothing outside itself.
 */
import type { Env, Hono } from 'hono';
import { defineRoute, type RouteDeps } from '../define.js';

export function updaterRoutes<E extends Env>(api: Hono<E>, deps: RouteDeps): void {
  defineRoute(api, 'updater.get', deps, ({ services, read }) => services.updater.status(read));

  /** The owner's browser only: the service refuses a script (`via: script`). */
  defineRoute(api, 'updater.request', deps, ({ services, mutate, body }) => {
    const { result, mutation_id } = mutate((w) => services.updater.request(w, body));
    return { mutation_id, ...result };
  });

  defineRoute(api, 'updater.cancel', deps, ({ services, mutate }) => {
    const { result, mutation_id } = mutate((w) => services.updater.cancel(w));
    return { mutation_id, ...result };
  });

  defineRoute(api, 'updater.acknowledge', deps, ({ services, read }) =>
    services.updater.acknowledge(read),
  );

  defineRoute(api, 'updater.next', deps, ({ services, read }) => services.updater.next(read));

  /** Writes as the system through the write path: the updater's report, not the owner's action. */
  defineRoute(api, 'updater.report', deps, ({ services, body }) =>
    services.updater.report(deps.write, body),
  );
}
