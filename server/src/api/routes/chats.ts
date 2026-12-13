/** Owner chat HTTP routes. All writes use the shared domain and one write path. */
import type { Env, Hono } from 'hono';
import { defineRoute, type RouteDeps } from '../define.js';

export function chatsRoutes<E extends Env>(api: Hono<E>, deps: RouteDeps): void {
  defineRoute(api, 'advisorMemory.get', deps, ({ read, params, services }) =>
    services.advisorMemory.read(read, params.key),
  );
  defineRoute(api, 'advisorMemory.save', deps, ({ mutate, params, body, services }) => {
    const { result, mutation_id } = mutate(
      (w) => services.advisorMemory.save(w, params.key, body.content_md, body.expected_version),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
  defineRoute(api, 'chats.advisor', deps, ({ read, params, services }) =>
    services.chats.advisor(read, params.key),
  );
  defineRoute(api, 'chats.epic', deps, ({ read, params, services }) =>
    services.chats.epic(read, params.id),
  );
  defineRoute(api, 'chats.messages', deps, ({ read, params, query, services }) =>
    services.chats.messages(read, params.id, query.before, query.cards_after),
  );
  defineRoute(api, 'chats.status', deps, ({ read, params, services }) =>
    services.chats.status(read, params.id),
  );
  defineRoute(api, 'chats.selectAgent', deps, ({ mutate, params, body, services }) => {
    const { result, mutation_id } = mutate(
      (w) => services.chats.selectAgent(w, params.id, body.agent, body.expected_version),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
  defineRoute(api, 'chats.markRead', deps, ({ mutate, params, body, services }) => {
    const { result, mutation_id } = mutate(
      (w) => services.chats.markRead(w, params.id, body.message_id, body.expected_version),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
  defineRoute(api, 'chats.send', deps, ({ mutate, params, body, services }) => {
    const { result, mutation_id } = mutate(
      (w) => services.chats.send(w, params.id, body.body, body.expected_version, body),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
  defineRoute(api, 'chats.deleteMessage', deps, ({ mutate, params, body, services }) => {
    const { result, mutation_id } = mutate(
      (w) => services.chats.deleteQueued(w, params.id, params.messageId, body.expected_version),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
  defineRoute(api, 'chats.stop', deps, ({ mutate, params, body, services }) => {
    const { result, mutation_id } = mutate(
      (w) => services.chats.stop(w, params.id, body.expected_version),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
  defineRoute(api, 'chats.retry', deps, ({ mutate, params, body, services }) => {
    const { result, mutation_id } = mutate(
      (w) => services.chatTurns.retry(w, params.id, params.turn, body.expected_version),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
  defineRoute(api, 'chats.settings', deps, ({ read, params, services }) =>
    services.chatTurns.settings(read, params.key),
  );
  defineRoute(api, 'chats.weeklyCost', deps, ({ read, params, services }) =>
    services.chatTurns.weeklyCost(read, params.key),
  );
  defineRoute(api, 'chats.saveSettings', deps, ({ mutate, params, body, services }) => {
    const { result, mutation_id } = mutate(
      (w) => services.chatTurns.saveSettings(w, params.key, body, body.expected_version),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
}
