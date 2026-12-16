/**
 * The owner's routes for several questions (DKT-306): read the set, save or
 * change an answer, undo it, send now, put off and discuss. Every reply is the
 * new set. The schemas are in shared/src/questions.ts.
 *
 * Sending now, taking the recommendation (DKT-652), putting off and
 * discussing answer "not available" while `severalQuestions` is off; DKT-663
 * removes the guard. Reading the set,
 * saving or changing an answer and taking it back work without the switch,
 * because changing an answer does (DKT-668).
 */
import { ToolError } from '@docket/shared';
import type { Env, Hono } from 'hono';
import { defineRoute, type RouteDeps } from '../define.js';

export function questionsRoutes<E extends Env>(api: Hono<E>, deps: RouteDeps): void {
  const guard = () => {
    if (!deps.services.questions.several())
      throw new ToolError(
        'unavailable',
        'Answering several questions in one window is not available yet. Nothing was changed.',
      );
  };

  defineRoute(api, 'questions.set', deps, ({ services, read, params, query }) => {
    return { set: services.questions.set(read, { item_id: params.id, ...query }) };
  });

  defineRoute(api, 'questions.answer', deps, ({ services, mutate, params, body }) => {
    const { result, mutation_id } = mutate((w) =>
      services.questions.answer(w, { question_id: params.id, ...body }),
    );
    return { mutation_id, set: result };
  });

  defineRoute(api, 'questions.undo', deps, ({ services, mutate, params, body }) => {
    const { result, mutation_id } = mutate((w) =>
      services.questions.undo(w, { question_id: params.id, ...body }),
    );
    return { mutation_id, set: result };
  });

  defineRoute(api, 'questions.sendNow', deps, ({ services, mutate, params }) => {
    guard();
    const { result, mutation_id } = mutate((w) =>
      services.questions.sendNow(w, { item_id: params.id }),
    );
    return { mutation_id, set: result };
  });

  // DKT-652: the recommendation is never taken for a rule, a permission or an
  // approval; `recommendRefusals` decides, in the same write as the answers.
  defineRoute(api, 'questions.recommend', deps, ({ services, mutate, params, body }) => {
    guard();
    const { result, mutation_id } = mutate((w) =>
      services.questions.recommend(w, { item_id: params.id, ...body }),
    );
    return { mutation_id, set: result };
  });

  defineRoute(api, 'questions.later', deps, ({ services, mutate, params, body }) => {
    guard();
    const { result, mutation_id } = mutate((w) =>
      services.questions.putOff(w, { question_id: params.id, ...body }),
    );
    return { mutation_id, set: result };
  });

  defineRoute(api, 'questions.discuss', deps, ({ services, mutate, body }) => {
    guard();
    const { result, mutation_id } = mutate((w) => services.questions.discuss(w, body));
    return { mutation_id, set: result };
  });
}
