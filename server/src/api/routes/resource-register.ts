/** DKT-174 private register routes. The HTTP receipt is a client declaration, never host attestation. */
import type { Env, Hono } from 'hono';
import { defineRoute, type RouteDeps } from '../define.js';

export function resourceRegisterRoutes<E extends Env>(api: Hono<E>, deps: RouteDeps): void {
  defineRoute(api, 'resourceRegister.hostList', deps, ({ services, read, query }) =>
    services.resourceRegister.list(read, query),
  );
  defineRoute(api, 'resourceRegister.coverage', deps, ({ services, read }) =>
    services.resourceRegister.coverageList(read),
  );
  defineRoute(
    api,
    'resourceRegister.hostCoverage',
    deps,
    ({ services, mutate, body }) =>
      mutate((w) => services.resourceRegister.hostCoverage(w, body)).result,
  );
  defineRoute(api, 'resourceRegister.list', deps, ({ services, read, query }) =>
    services.resourceRegister.list(read, query),
  );
  defineRoute(api, 'resourceRegister.intent', deps, ({ services, mutate, body }) => {
    const { result, mutation_id } = mutate((w) => services.resourceRegister.intent(w, body));
    return { mutation_id, resource: result };
  });
  defineRoute(api, 'resourceRegister.hostIntent', deps, ({ services, mutate, body }) => {
    const { result, mutation_id } = mutate((w) => services.resourceRegister.hostIntent(w, body));
    return { mutation_id, ...result };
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
  defineRoute(api, 'resourceRegister.hostReceipt', deps, ({ services, mutate, params, body }) => {
    const { result, mutation_id } = mutate((w) =>
      services.resourceRegister.hostReceipt(w, params.id, body),
    );
    return { mutation_id, resource: result };
  });
  defineRoute(api, 'resourceRegister.hostOutcome', deps, ({ services, mutate, params, body }) => {
    const { result, mutation_id } = mutate((w) =>
      services.resourceRegister.outcome(w, params.id, body, true),
    );
    return { mutation_id, resource: result };
  });
  defineRoute(api, 'resourceRegister.hostRenew', deps, ({ services, mutate, params, body }) => {
    const { result, mutation_id } = mutate((w) =>
      services.resourceRegister.renew(w, params.id, body, true),
    );
    return { mutation_id, resource: result };
  });
  defineRoute(api, 'resourceRegister.hostRelease', deps, ({ services, mutate, params, body }) => {
    const { result, mutation_id } = mutate((w) =>
      services.resourceRegister.release(w, params.id, body, true),
    );
    return { mutation_id, resource: result };
  });
  defineRoute(api, 'resourceRegister.hostSettle', deps, ({ services, mutate, params, body }) => {
    const { result, mutation_id } = mutate((w) =>
      services.resourceRegister.settle(w, params.id, body),
    );
    return { mutation_id, resource: result };
  });
  defineRoute(
    api,
    'resourceRegister.ownerDisposition',
    deps,
    ({ services, mutate, params, body }) => {
      const { result, mutation_id } = mutate((w) =>
        services.resourceRegister.ownerDisposition(w, params.id, body),
      );
      return { mutation_id, resource: result };
    },
  );
}
