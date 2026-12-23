import type { Env, Hono } from 'hono';
import { defineRoute, type RouteDeps } from '../define.js';
import { answer, listNotices, readNotice } from '../../domain/notices/service.js';

export function noticesRoutes<E extends Env>(api: Hono<E>, deps: RouteDeps): void {
  defineRoute(api, 'notices.list', deps, ({ read, query }) => listNotices(read, query));
  defineRoute(api, 'notices.read', deps, ({ read, params }) => ({
    notice: readNotice(read, params.id),
  }));
  for (const action of ['acknowledge', 'undo', 'useful'] as const) {
    defineRoute(api, `notices.${action}`, deps, ({ mutate, body, params }) => {
      const { result, mutation_id } = mutate(
        (w) =>
          answer(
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
