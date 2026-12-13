/**
 * The UI JSON API, mounted at /api (BUILD_SPEC §7).
 *
 * - Protected mode: every route needs an unlocked owner session, except
 *   `POST /api/session/unlock` (constitution Principle VI). Local trust (the
 *   default; decision 32): no session is needed (session.ts).
 * - Browser mutations need the CSRF double-submit header; in local trust a
 *   script (no browser headers) doesn't, and is recorded as one.
 * - Every route is registered from its shared definition (define.ts):
 *   strict path, query and body validation, then the handler, which calls
 *   only the domain services (domain/contracts.ts). Stubs answer 501.
 * - Errors map to the shared error codes,
 *   as `{error: {code, message, details?, current?}}` with the matching
 *   HTTP status. Unexpected errors are logged by reference only, never with
 *   request content.
 */
import type { EventEmitter } from 'node:events';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { HTTP_STATUS, SYNC_BODY_MAX_BYTES, isToolError } from '@docket/shared';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { Db } from '../db/client.js';
import type { Services } from '../domain/contracts.js';
import type { LiveQuestionSession } from '../domain/contracts.js';
import { newId } from '../domain/ids.js';
import { mapDbError, type WritePath } from '../domain/write.js';
import type { RouteDeps } from './define.js';
import { errorBody } from './guards.js';
import { decisionsRoutes } from './routes/decisions.js';
import { chatsRoutes } from './routes/chats.js';
import { workersRoutes } from './routes/workers.js';
import { depsRoutes } from './routes/deps.js';
import { diagnosticsRoutes } from './routes/diagnostics.js';
import { importRoutes } from './routes/import.js';
import { onboardingRoutes } from './routes/onboarding.js';
import { sharedRoutes } from './routes/shared.js';
import { planningRoutes } from './routes/planning.js';
import { readRoutes } from './routes/read.js';
import { recoveryRoutes } from './routes/recovery.js';
import { resourceRegisterRoutes } from './routes/resource-register.js';
import { reviewRoutes } from './routes/review.js';
import { settingsRoutes } from './routes/settings.js';
import { setupRoutes } from './routes/setup.js';
import { steerRoutes } from './routes/steer.js';
import { syncRoutes } from './routes/sync.js';
import { timelineRoutes } from './routes/timeline.js';
import { undoRoutes } from './routes/undo.js';
import { updaterRoutes } from './routes/updater.js';
import { usageRoutes, usageSyncRoutes } from './routes/usage.js';
import {
  requireCsrf,
  requireSession,
  sessionRoutes,
  type ApiEnv,
  type OwnerSessions,
} from './session.js';
import { streamRoute } from './stream.js';

export interface ApiDeps {
  db: Db;
  write: WritePath;
  sessions: OwnerSessions;
  /** `DOCKET_PROTECTED_MODE` (decision 32): require the owner session. */
  protectedMode: boolean;
  hostReceiptKey?: string | null;
  services: Services;
  agentSession?: (id: string) => { client: string; stream_open: boolean } | undefined;
  agentSessions?: () => LiveQuestionSession[];
  bus: EventEmitter;
  streamKeepAliveMs?: number;
  log?: (line: string) => void;
  /** The agent token, for *Reveal token* only (never logged); protected mode only. */
  agentToken?: () => string;
}

export function errorResponse(c: Context, err: unknown, log: (line: string) => void): Response {
  const mapped = mapDbError(err);
  if (isToolError(mapped)) {
    return c.json({ error: mapped.toJSON() }, HTTP_STATUS[mapped.code] as ContentfulStatusCode);
  }
  const ref = newId('mut').replace(/^mut_/, 'e_');
  // Log the reference and the error class only: messages can quote input.
  log(
    `internal error ${ref}: ${(mapped as Error)?.name ?? 'Error'} at ${c.req.method} ${c.req.path}`,
  );
  return c.json(
    errorBody('internal', `Unexpected error (ref ${ref}). It has been logged.`, { ref }),
    500,
  );
}

export function createApiApp(deps: ApiDeps): Hono<ApiEnv> {
  const log = deps.log ?? ((line: string) => console.error(line));
  const api = new Hono<ApiEnv>();

  api.onError((err, c) => errorResponse(c, err, log));
  api.notFound((c) =>
    c.json(errorBody('not_found', `No API route ${c.req.method} ${c.req.path}.`), 404),
  );

  // Speculative browser loads can bypass a prototype frame's CSP. Never serve API data to them.
  api.use('*', async (c, next) => {
    const purpose = c.req.header('sec-purpose') ?? '';
    if (/(?:^|[\s;,])(?:prefetch|prerender)(?:$|[\s;,])/i.test(purpose))
      return c.json(errorBody('forbidden', 'Speculative API requests are not allowed.'), 403);
    return next();
  });

  // Guards first: the owner session (protected mode; except unlock), then CSRF on browser mutations.
  const trust = { protectedMode: deps.protectedMode, hostReceiptKey: deps.hostReceiptKey };
  api.use('*', requireSession(deps.sessions, trust));
  api.use('*', requireCsrf(deps.sessions, trust));

  const routeDeps: RouteDeps = {
    services: deps.services,
    write: deps.write,
    log,
    agentSession: deps.agentSession,
    agentSessions: deps.agentSessions,
    // Local trust: no route reveals the token (decision 32); see settings.ts.
    agentToken: deps.protectedMode ? deps.agentToken : undefined,
  };

  // B2's routes.
  sessionRoutes(api, { ...routeDeps, sessions: deps.sessions });
  undoRoutes(api, routeDeps);
  streamRoute(api, {
    ...routeDeps,
    db: deps.db,
    bus: deps.bus,
    keepAliveMs: deps.streamKeepAliveMs,
  });

  // Decision 49: the collector's batches are capped while they are read, however they're framed.
  api.post(
    '/sync/*',
    bodyLimit({
      maxSize: SYNC_BODY_MAX_BYTES,
      onError: (c) => c.json(errorBody('validation', 'This sync batch is too large.'), 413),
    }),
  );
  // Before any general `/api/sync/:source` route, so the usage source keeps its own contract.
  usageSyncRoutes(api, routeDeps);

  // One file per group (contracts/ui-api.md); slices fill in the services behind them.
  readRoutes(api, routeDeps);
  chatsRoutes(api, routeDeps);
  workersRoutes(api, routeDeps);
  reviewRoutes(api, routeDeps);
  depsRoutes(api, routeDeps);
  decisionsRoutes(api, routeDeps);
  steerRoutes(api, routeDeps);
  planningRoutes(api, routeDeps);
  timelineRoutes(api, routeDeps);
  importRoutes(api, routeDeps);
  settingsRoutes(api, routeDeps);
  diagnosticsRoutes(api, routeDeps);
  recoveryRoutes(api, routeDeps);
  resourceRegisterRoutes(api, routeDeps);
  setupRoutes(api, routeDeps);
  onboardingRoutes(api, routeDeps);
  sharedRoutes(api, routeDeps);
  syncRoutes(api, routeDeps);
  usageRoutes(api, routeDeps);
  // DKT-100: the owner's update request and the host updater's polls and reports.
  updaterRoutes(api, routeDeps);

  return api;
}
