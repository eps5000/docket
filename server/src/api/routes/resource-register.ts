/** DKT-174 private register routes. The HTTP receipt is a client declaration, never host attestation. */
import type { Env, Hono } from 'hono';
import { defineRoute, type RouteDeps } from '../define.js';

export function resourceRegisterRoutes<E extends Env>(api: Hono<E>, deps: RouteDeps): void {
  defineRoute(api, 'resourceRegister.list', deps, ({ services, read, query }) =>
    services.resourceRegister.list(read, query),
  );
  defineRoute(api, 'resourceRegister.intent', deps, ({ services, mutate, body }) => {
    const { result, mutation_id } = mutate((w) => services.resourceRegister.intent(w, body));
    return { mutation_id, resource: result };
  });
  defineRoute(api, 'resourceRegister.receipt', deps, ({ services, mutate, params, body }) => {
    const { result, mutation_id } = mutate((w) =>
      services.resourceRegister.clientReceipt(w, params.id, body),
    );
    return { mutation_id, resource: result };
  });
  defineRoute(api, 'resourceRegister.outcome', deps, ({ services, mutate, params, body }) => {
    const { result, mutation_id } = mutate((w) =>
      services.resourceRegister.outcome(w, params.id, body),
    );
    return { mutation_id, resource: result };
  });
  defineRoute(api, 'resourceRegister.renew', deps, ({ services, mutate, params, body }) => {
    const { result, mutation_id } = mutate((w) =>
      services.resourceRegister.renew(w, params.id, body),
    );
    return { mutation_id, resource: result };
  });
  defineRoute(api, 'resourceRegister.transfer', deps, ({ services, mutate, params, body }) => {
    const { result, mutation_id } = mutate((w) =>
      services.resourceRegister.transfer(w, params.id, body),
    );
    return { mutation_id, resource: result };
  });
  defineRoute(api, 'resourceRegister.release', deps, ({ services, mutate, params, body }) => {
    const { result, mutation_id } = mutate((w) =>
      services.resourceRegister.release(w, params.id, body),
    );
    return { mutation_id, resource: result };
  });
}
