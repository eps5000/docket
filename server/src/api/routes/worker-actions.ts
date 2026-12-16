/** Owner actions for workers: a message, Stop (DKT-687), Start (DKT-738) and a box gone (DKT-701). */
import type { Env, Hono } from 'hono';
import { defineRoute, type RouteDeps } from '../define.js';

export function workerActionsRoutes<E extends Env>(api: Hono<E>, deps: RouteDeps): void {
  defineRoute(api, 'workers.message', deps, ({ mutate, params, body, services }) => {
    const { result, mutation_id } = mutate(
      (w) => services.dispatches.ownerMessage(w, params.id, body.text, body.expected_version),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
  defineRoute(api, 'workers.start', deps, ({ mutate, params, body, services }) => {
    const { result, mutation_id } = mutate(
      (w) => services.workerMachines.start(w, params.id, body.over_cap === true),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
  defineRoute(api, 'workers.boxGone', deps, ({ mutate, params, body, services }) => {
    const { result, mutation_id } = mutate(
      (w) => services.workerMachines.boxGone(w, params.id),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
  defineRoute(api, 'workers.stop', deps, ({ mutate, params, body, services }) => {
    const { result, mutation_id } = mutate(
      (w) => services.dispatches.ownerStop(w, params.id, body.expected_version),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
}
