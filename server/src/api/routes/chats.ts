/** Owner chat HTTP routes. All writes use the shared domain and one write path. */
import type { Env, Hono } from 'hono';
import { defineRoute, type RouteDeps } from '../define.js';
import { chatsService } from '../../domain/chats.js';

export function chatsRoutes<E extends Env>(api: Hono<E>, deps: RouteDeps): void {
  defineRoute(api, 'chats.advisor', deps, ({ read, params }) =>
    chatsService.advisor(read, params.key),
  );
  defineRoute(api, 'chats.epic', deps, ({ read, params }) => chatsService.epic(read, params.id));
  defineRoute(api, 'chats.messages', deps, ({ read, params, query }) =>
    chatsService.messages(read, params.id, query.before),
  );
  defineRoute(api, 'chats.send', deps, ({ mutate, params, body }) => {
    const { result, mutation_id } = mutate(
      (w) => chatsService.send(w, params.id, body.body, body.expected_version, body),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
  defineRoute(api, 'chats.deleteMessage', deps, ({ mutate, params, body }) => {
    const { result, mutation_id } = mutate(
      (w) => chatsService.deleteQueued(w, params.id, params.messageId, body.expected_version),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
  defineRoute(api, 'chats.stop', deps, ({ mutate, params, body }) => {
    const { result, mutation_id } = mutate(
      (w) => chatsService.stop(w, params.id, body.expected_version),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
}
