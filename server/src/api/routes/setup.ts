/**
 * Agent setup (owner decision 29; BUILD_SPEC §5.17, §7; UI_SPEC §6.7b;
 * contracts/ui-api.md US13): agent files and their layers, the project's
 * Workflow notes, installs and their log, the check, and the push folder.
 *
 * Placeholders (tasks.md T150): each route is guarded (owner session, CSRF
 * on mutations) and strictly validated, and calls its service; stubs answer
 * 501 until US13 (T153–T157) implements them.
 *
 * Proposals and drift (owner decision 30; BUILD_SPEC §5.19, §7; UI_SPEC
 * §6.7b-1; tasks.md T159): placeholders the same way, answering 501 until
 * US14 (T160, T161). *Restore* reinstalls, so it runs in two steps too.
 *
 * An install touches the host outside any transaction, so it runs in two
 * steps, like `/agent-upload`: `installs.prepare` builds the bundle (and for
 * push writes the files), then one write records it.
 */
import type { Env, Hono } from 'hono';
import { notAvailableYet } from '@docket/shared';
import { effectiveNotes } from '../../domain/agent-files.js';
import { constitutionNotice, notesNotice } from '../../domain/default-notices.js';
import { defineRoute, type RouteDeps } from '../define.js';

export function setupRoutes<E extends Env>(api: Hono<E>, deps: RouteDeps): void {
  defineRoute(api, 'agentFiles.list', deps, ({ services, read, query }) =>
    services.agentFiles.list(read, query),
  );

  defineRoute(api, 'agentFiles.get', deps, ({ services, read, params, query }) =>
    services.agentFiles.get(read, { ...params, ...query }),
  );

  defineRoute(api, 'agentFiles.put', deps, ({ services, mutate, params, body }) => {
    const { result, mutation_id } = mutate((w) =>
      services.agentFiles.put(w, { ...params, ...body }),
    );
    return { mutation_id, file: result };
  });

  defineRoute(api, 'agentFiles.revert', deps, ({ services, mutate, params, body }) => {
    const { result, mutation_id } = mutate((w) =>
      services.agentFiles.revert(w, { ...params, ...body }),
    );
    return { mutation_id, file: result };
  });

  // DKT-60 FR-209: the reconciliation ticket for notes not based on the default, and the
  // constitution's starter as last read from main.
  defineRoute(api, 'workflow.get', deps, ({ services, read, params }) => {
    const wf = services.agentFiles.workflow(read, params);
    const notes = notesNotice(read.db, params.key);
    const constitution = constitutionNotice(read.db, params.key, read.now);
    return {
      ...wf,
      ...(notes.not_based ? { reconciliation: notes.reconciliation } : {}),
      ...(constitution ? { constitution } : {}),
    };
  });

  defineRoute(api, 'workflow.put', deps, ({ services, mutate, params, body }) => {
    const { result, mutation_id } = mutate((w) =>
      services.agentFiles.putWorkflow(w, { ...params, ...body }),
    );
    return { mutation_id, workflow: result };
  });

  defineRoute(api, 'installs.create', deps, async ({ services, read, mutate, body }) => {
    // DKT-60 FR-208 (contract DKT-73): one-time seeds are DKT-78's. Refused before anything
    // is prepared, so a push writes nothing.
    if (body.seeds !== undefined) notAvailableYet('seeds');
    const prepared = await services.installs.prepare(read, body);
    return mutate((w) => services.installs.record(w, prepared)).result;
  });

  defineRoute(api, 'installs.list', deps, ({ services, read, query }) =>
    services.installs.list(read, query),
  );

  // DKT-60 FR-202: the dialog warns while the project works from Docket's default notes.
  defineRoute(api, 'installs.state', deps, async ({ services, read, query }) => {
    const state = await services.installs.state(read, query);
    if (!query.project) return state;
    const notes = effectiveNotes(read.db, query.project);
    return { ...state, workflow: notes ? notes.source : ('none' as const) };
  });

  defineRoute(api, 'installs.check', deps, ({ services, read, params }) =>
    services.installs.check(read, params),
  );

  // Decision 50: every project's state, uninstall, and marking a legacy install removed.
  defineRoute(api, 'installs.overview', deps, ({ services, read }) =>
    services.installs.overview(read),
  );

  defineRoute(
    api,
    'installs.uninstall',
    deps,
    ({ services, mutate, params }) =>
      mutate((w) => services.installs.issueUninstall(w, params)).result,
  );

  defineRoute(api, 'installs.markRemoved', deps, ({ services, mutate, params }) => {
    const { result, mutation_id } = mutate((w) => services.installs.markRemoved(w, params));
    return { mutation_id, install: result };
  });

  defineRoute(api, 'pushTarget.get', deps, ({ services, read }) =>
    services.installs.pushTarget(read),
  );

  defineRoute(api, 'pushTarget.test', deps, ({ services, read }) =>
    services.installs.testPushTarget(read),
  );

  // ---- Proposals and drift (decision 30) ----

  defineRoute(api, 'proposals.list', deps, ({ services, read, query }) =>
    services.agentProposals.list(read, query),
  );

  defineRoute(api, 'proposals.approve', deps, ({ services, mutate, params, body }) => {
    const { result, mutation_id } = mutate((w) =>
      services.agentProposals.approve(w, { ...params, ...body }),
    );
    return { mutation_id, proposal: result };
  });

  defineRoute(api, 'proposals.decline', deps, ({ services, mutate, params, body }) => {
    const { result, mutation_id } = mutate((w) =>
      services.agentProposals.decline(w, { ...params, ...body }),
    );
    return { mutation_id, proposal: result };
  });

  defineRoute(api, 'drift.list', deps, ({ services, read, query }) =>
    services.drift.list(read, query),
  );

  defineRoute(api, 'drift.adopt', deps, ({ services, mutate, params }) => {
    const { result, mutation_id } = mutate((w) => services.drift.adopt(w, params));
    return { mutation_id, drift: result };
  });

  defineRoute(api, 'drift.restore', deps, async ({ services, read, mutate, params }) => {
    const prepared = await services.drift.restorePrepare(read, params);
    const { result, mutation_id } = mutate((w) => services.drift.restoreRecord(w, prepared));
    return { ...result, mutation_id };
  });

  defineRoute(api, 'drift.keepLocal', deps, ({ services, mutate, params }) => {
    const { result, mutation_id } = mutate((w) => services.drift.keepLocal(w, params));
    return { mutation_id, drift: result };
  });
}
