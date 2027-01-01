/** DKT-441 owner worker records. The shared /api guards handle session, CSRF and via. */
import type { Env, Hono } from 'hono';
import { defineRoute, type RouteDeps } from '../define.js';

export function workersRoutes<E extends Env>(api: Hono<E>, deps: RouteDeps): void {
  defineRoute(api, 'workers.list', deps, ({ read, query, services }) =>
    services.workerMachines.workers(read, query.project),
  );
  defineRoute(api, 'workers.machines', deps, ({ read, query, services }) =>
    services.workerMachines.machines(read, query.project),
  );
  defineRoute(api, 'workers.createMachine', deps, ({ mutate, body, services }) => {
    const { result, mutation_id } = mutate(
      (w) => services.workerMachines.createMachine(w, body),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
  defineRoute(api, 'workers.updateMachine', deps, ({ mutate, params, body, services }) => {
    const { result, mutation_id } = mutate(
      (w) => services.workerMachines.updateMachine(w, params.id, body, body.expected_version),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
  defineRoute(api, 'workers.sandbox', deps, ({ read, params, services }) =>
    services.workerMachines.sandbox(read, params.id, params.key),
  );
  defineRoute(api, 'workers.saveSandbox', deps, ({ mutate, params, body, services }) => {
    const { result, mutation_id } = mutate(
      (w) => services.workerMachines.saveSandbox(w, params.id, params.key, body),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
  defineRoute(api, 'workers.settings', deps, ({ read, params, services }) =>
    services.workerMachines.settings(read, params.key),
  );
  defineRoute(api, 'workers.saveSettings', deps, ({ mutate, params, body, services }) => {
    const { result, mutation_id } = mutate(
      (w) => services.workerMachines.saveSettings(w, params.key, body),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
  defineRoute(api, 'workers.holdProject', deps, ({ mutate, params, body, services }) => {
    const { result, mutation_id } = mutate(
      (w) => services.workerMachines.holdProject(w, params.key, body.held, body.expected_version),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
  defineRoute(api, 'workers.holdEpic', deps, ({ mutate, params, body, services }) => {
    const { result, mutation_id } = mutate(
      (w) => services.workerMachines.holdEpic(w, params.id, body.held, body.expected_version),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
}
