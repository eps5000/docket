/** Owner actions for a selected worker. DKT-452 adds Start and Stop here. */
import type { Env, Hono } from 'hono';
import { dispatchesService } from '../../domain/dispatches.js';
import { defineRoute, type RouteDeps } from '../define.js';

export function workerActionsRoutes<E extends Env>(api: Hono<E>, deps: RouteDeps): void {
  defineRoute(api, 'workers.message', deps, ({ mutate, params, body }) => {
    const { result, mutation_id } = mutate(
      (w) => dispatchesService.ownerMessage(w, params.id, body.text, body.expected_version),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
}
