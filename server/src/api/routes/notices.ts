import type { Env, Hono } from 'hono';
import { defineRoute, type RouteDeps } from '../define.js';

export function noticesRoutes<E extends Env>(api: Hono<E>, deps: RouteDeps): void {
  defineRoute(api, 'notices.list', deps, ({ services, read, query }) =>
    services.notices.list(read, query),
  );
  defineRoute(api, 'notices.read', deps, ({ services, read, params, query }) => ({
    notice: services.notices.read(read, params.id, query.detail === 'history'),
  }));
  for (const action of ['acknowledge', 'undo', 'useful'] as const) {
    defineRoute(api, `notices.${action}`, deps, ({ services, mutate, body, params }) => {
      const { result, mutation_id } = mutate(
        (w) =>
          services.notices.answer(
            w,
            params.id,
            body.expected_version,
            action,
            'useful' in body ? body.useful : undefined,
          ),
        body.idempotency_key,
      );
      return { mutation_id, ...result };
    });
  }
}
