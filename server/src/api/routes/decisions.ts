/**
 * Decision records for the owner (BUILD_SPEC §5.14, §7; contracts/ui-api.md
 * US5). The owner's records carry `authority=owner` (from the actor).
 *
 * Placeholders (tasks.md T045): each route is guarded and validated, and
 * calls its service; stubs answer 501 until US5 (T101) implements them.
 */
import { LIMITS, type DecisionRecord } from '@docket/shared';
import type { Env, Hono } from 'hono';
import { defineRoute, type RouteDeps } from '../define.js';
import { decisionChatSources } from '../../domain/decisions.js';
import type { Db } from '../../db/client.js';

function withChatSource(db: Db, records: DecisionRecord[]) {
  const sources = decisionChatSources(db, records);
  return records.map((record) => ({ ...record, ...sources.get(record.id) }));
}

export function decisionsRoutes<E extends Env>(api: Hono<E>, deps: RouteDeps): void {
  defineRoute(api, 'questionSuccessors.list', deps, ({ services, read, params }) =>
    services.messages.listQuestionSuccessors(read, params.id, deps.agentSessions?.() ?? []),
  );
  defineRoute(
    api,
    'questionSuccessors.review',
    deps,
    ({ services, mutate, read, params, body }) => {
      const session = services.messages.resolveQuestionSuccessor(
        read,
        params.id,
        body.handle,
        deps.agentSessions?.() ?? [],
      );
      const { result, mutation_id } = mutate((w) =>
        services.messages.reviewQuestionSuccessor(w, {
          question_id: params.id,
          session_id: session.session_id,
          client: session.client,
          isSessionActive: (id) =>
            deps.agentSessions?.().some((s) => s.session_id === id && s.stream_open) === true,
        }),
      );
      return { mutation_id, ...result };
    },
  );
  defineRoute(api, 'grants.list', deps, ({ services, read, query }) => ({
    grants: services.decisions.listGrants(read, query.item_id),
  }));
  defineRoute(api, 'grants.history', deps, ({ services, read, query }) =>
    services.decisions.grantHistory(read, query.item_id, query.cursor),
  );

  defineRoute(api, 'grants.confirm', deps, ({ services, mutate, body }) => {
    const { result, mutation_id } = mutate((w) => services.decisions.confirmGrant(w, body));
    return { mutation_id, grant: result };
  });
  defineRoute(api, 'ownerSteps.preapprove', deps, ({ services, mutate, params, body }) => {
    const { result, mutation_id } = mutate((w) =>
      services.decisions.preapproveOwnerStep(w, {
        item_id: params.id,
        target: body.target,
        declared_at: body.declared_at,
      }),
    );
    return { mutation_id, grant: result };
  });

  defineRoute(api, 'grants.withdraw', deps, ({ services, mutate, params, body }) => {
    const { result, mutation_id } = mutate((w) =>
      services.decisions.withdrawGrant(w, params.id, body.expected_version),
    );
    return { mutation_id, grant: result };
  });

  defineRoute(api, 'decisions.list', deps, ({ services, read, query }) => {
    const page = services.decisions.list(read, {
      project: query.project,
      scope: query.scope_kind ? { kind: query.scope_kind, id: query.scope_id } : undefined,
      include_inactive: query.include_inactive,
      cursor: query.cursor,
      limit: LIMITS.page_max,
    });
    return { ...page, items: withChatSource(read.db, page.items) };
  });

  defineRoute(api, 'decisions.create', deps, ({ services, mutate, read, body }) => {
    const { result, mutation_id } = mutate((w) => services.decisions.publish(w, body));
    return { mutation_id, decision: withChatSource(read.db, [result])[0]! };
  });
  defineRoute(api, 'decisions.setBuild', deps, ({ services, mutate, read, params, body }) => {
    const { result, mutation_id } = mutate((w) =>
      services.decisions.setBuild(w, { decision_id: params.id, ...body }),
    );
    return { mutation_id, decision: withChatSource(read.db, [result])[0]! };
  });

  defineRoute(api, 'decisions.confirm', deps, ({ services, mutate, read, params, body }) => {
    const { result, mutation_id } = mutate((w) =>
      services.decisions.confirm(w, { decision_id: params.id, ...body }),
    );
    return { mutation_id, decision: withChatSource(read.db, [result])[0]! };
  });

  defineRoute(api, 'decisions.acknowledge', deps, ({ services, mutate, read, body }) => {
    const { result, mutation_id } = mutate((w) => services.decisions.acknowledge(w, body));
    return { mutation_id, decisions: withChatSource(read.db, result) };
  });

  defineRoute(api, 'decisions.withdraw', deps, ({ services, mutate, read, params, body }) => {
    const { result, mutation_id } = mutate((w) =>
      services.decisions.withdraw(w, { decision_id: params.id, ...body }),
    );
    return { mutation_id, decision: withChatSource(read.db, [result])[0]! };
  });
}
