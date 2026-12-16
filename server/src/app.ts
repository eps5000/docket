import { randomUUID } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { createApiApp, errorResponse } from './api/app.js';
import { allowedOriginsFor, bearerAuth, errorBody, hostGuard, originGuard } from './api/guards.js';
import { ensureLocalCsrfCookie, sessionCookieValue } from './api/session.js';
import { changesWait } from './api/agent-wait.js';
import { hostPromoteAuthorized, promoteConfig, promoteResult } from './api/agent-promote.js';
import { producerReplace } from './api/producer-replace.js';
import { standaloneLeadRelease } from './api/standalone-lead-release.js';
import { agentUpdate, agentUpdateScript } from './api/agent-update.js';
import { agentChatsRoutes } from './api/agent-chats.js';
import { agentWorkersRoutes } from './api/agent-workers.js';
import { agentWorkerBriefRoutes } from './api/agent-worker-briefs.js';
import { installRoutes } from './api/routes/install.js';
import { uploadRoutes } from './api/routes/upload.js';
import { migrationStatus } from './db/client.js';
import type { Runtime } from './runtime.js';

export interface AppOptions {
  /** Directory holding the web build (index.html and assets/). */
  webRoot: string;
}

/** Paths owned by the server. They never fall back to the SPA. */
const SERVER_PREFIXES = [
  '/api',
  '/mcp',
  '/agent',
  '/agent-upload',
  '/install',
  '/uninstall',
  '/healthz',
  '/readyz',
];

function isServerPath(path: string): boolean {
  return SERVER_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));
}

/** True when the last path segment looks like a file (`app.js`), not a client route. */
function looksLikeFile(path: string): boolean {
  const last = path.slice(path.lastIndexOf('/') + 1);
  return last.includes('.');
}

/** Write and remove a probe file: proves the directory is writable, not just present. */
async function checkWritable(dir: string): Promise<string> {
  const probe = join(dir, `.readyz-${randomUUID()}`);
  try {
    await writeFile(probe, '');
    await rm(probe, { force: true });
    return 'ok';
  } catch (err) {
    return (err as NodeJS.ErrnoException).code ?? 'error';
  }
}

/** Take the write lock and write a row, then roll back: proves the database accepts writes. */
function checkDatabaseWritable(runtime: Runtime): string {
  const { sqlite } = runtime.db;
  try {
    sqlite
      .transaction(() => {
        const now = new Date().toISOString();
        sqlite
          .prepare(
            "INSERT INTO settings (key, value, created_at, updated_at) VALUES ('__readyz', 'null', ?, ?)",
          )
          .run(now, now);
        throw new RollbackProbe();
      })
      .immediate();
    return 'error';
  } catch (err) {
    if (err instanceof RollbackProbe) return 'ok';
    return (err as { code?: string }).code ?? 'error';
  }
}

class RollbackProbe extends Error {}

export function createApp(runtime: Runtime, { webRoot }: AppOptions): Hono {
  const { config } = runtime;
  const app = new Hono();

  // DNS-rebinding and cross-origin guards on everything except the liveness
  // probe, which the container healthcheck calls on its internal port.
  app.use('*', hostGuard(config.allowedHosts, { exempt: (path) => path === '/healthz' }));
  app.use('*', originGuard(allowedOriginsFor(config.allowedHosts)));

  // Prototype prerender hints can bypass the frame CSP. Refuse speculative
  // loads before the owner API, agent routes, or MCP can serve any data.
  app.use('*', async (c, next) => {
    const path = c.req.path;
    const protectedPath =
      path === '/api' ||
      path.startsWith('/api/') ||
      path === '/agent' ||
      path.startsWith('/agent/') ||
      path === '/mcp';
    const purpose = c.req.header('sec-purpose') ?? '';
    if (protectedPath && /(?:^|[\s;,])(?:prefetch|prerender)(?:$|[\s;,])/i.test(purpose))
      return c.json(errorBody('forbidden', 'Speculative requests are not allowed.'), 403);
    return next();
  });

  // Liveness: the process is up and answering. Used by the compose healthcheck.
  app.get('/healthz', (c) => c.text('ok'));

  // Readiness: the volume, the database and the docs directory are writable,
  // and the database schema matches this build's migrations.
  app.get('/readyz', async (c) => {
    let migrations = 'error';
    try {
      migrations = migrationStatus(runtime.db).current ? 'ok' : 'pending';
    } catch {
      // Reported as 'error'.
    }
    const checks = {
      data_dir: await checkWritable(config.dataDir),
      database: checkDatabaseWritable(runtime),
      docs_dir: await checkWritable(config.paths.docs),
      migrations,
    };
    const ready = Object.values(checks).every((v) => v === 'ok');
    return c.json({ status: ready ? 'ready' : 'not_ready', checks }, ready ? 200 : 503);
  });

  // Agents: MCP over Streamable HTTP. Protected mode puts it behind the bearer token;
  // local trust (decision 32) needs none and ignores one if sent.
  if (config.protectedMode) {
    app.use(
      '/mcp',
      bearerAuth(() => runtime.secrets.agentToken()),
    );
  }
  app.all('/mcp', (c) => runtime.mcp.handle(c.req.raw));

  // Agents: wait on the change feed (decision 40), behind the same rule as /mcp.
  if (config.protectedMode) {
    app.use('/agent/*', async (c, next) => {
      if (
        c.req.path === '/agent/promote-result' ||
        c.req.path === '/agent/promote-config' ||
        c.req.path === '/agent/producer-replace' ||
        c.req.path === '/agent/standalone-lead-release' ||
        c.req.path.startsWith('/agent/chats/') ||
        c.req.path.startsWith('/agent/dispatches/') ||
        c.req.path === '/agent/workers/heartbeat' ||
        c.req.path === '/agent/workers/machines' ||
        c.req.path.startsWith('/agent/boxes/') ||
        // DKT-775: an SSH worker's remote worktree, behind the host capability like the box routes.
        c.req.path.startsWith('/agent/worktrees/')
      )
        return next();
      if (c.req.path === '/agent/changes/wait' && c.req.header('x-docket-host-capability')) {
        if (!hostPromoteAuthorized(runtime, c))
          return c.json(
            { error: { code: 'forbidden', message: 'Host capability is unavailable or invalid.' } },
            403,
          );
        return next();
      }
      return bearerAuth(() => runtime.secrets.agentToken())(c, next);
    });
  }
  app.get('/agent/changes/wait', (c) => changesWait(runtime, c));
  app.get('/agent/promote-config', (c) => promoteConfig(runtime, c));
  app.post('/agent/promote-result', (c) => promoteResult(runtime, c));
  app.post('/agent/producer-replace', (c) => producerReplace(runtime, c));
  app.post('/agent/standalone-lead-release', (c) => standaloneLeadRelease(runtime, c));
  agentChatsRoutes(app, runtime);
  agentWorkersRoutes(app, runtime);
  agentWorkerBriefRoutes(app, runtime);
  // Decision 56: a project takes its own update, behind the same guards.
  app.get('/agent/update/:script', (c) => agentUpdateScript(c));
  app.post('/agent/update', (c) => agentUpdate(runtime, c));

  // Agents: bulk document upload (BUILD_SPEC §5.10), behind the same rule as /mcp.
  if (config.protectedMode) {
    app.use(
      '/agent-upload',
      bearerAuth(() => runtime.secrets.agentToken()),
    );
  }
  const uploadApp = new Hono();
  uploadApp.onError((err, c) => errorResponse(c, err, runtime.log));
  uploadRoutes(uploadApp, { services: runtime.services, write: runtime.write, log: runtime.log });
  app.route('/', uploadApp);

  // The install bundle (decision 29, BUILD_SPEC §5.17): no session or bearer; the
  // single-use token in the path is the credential, behind the Host and Origin guards above.
  const installApp = new Hono();
  installApp.onError((err, c) => errorResponse(c, err, runtime.log));
  installRoutes(installApp, { services: runtime.services, write: runtime.write, log: runtime.log });
  app.route('/', installApp);

  // The owner: the UI API, behind the owner session.
  app.route(
    '/api',
    createApiApp({
      db: runtime.db,
      write: runtime.write,
      sessions: runtime.sessions,
      protectedMode: config.protectedMode,
      hostReceiptKey: config.hostReceiptKey,
      services: runtime.services,
      agentSession: (id) => {
        const session = runtime.mcp.session(id);
        return session
          ? { client: session.client, stream_open: runtime.mcp.hasStream(id) }
          : undefined;
      },
      agentSessions: () =>
        runtime.mcp.sessions().map((session) => ({
          session_id: session.session_id,
          client: session.client,
          started_at: session.started_at,
          last_seen_at: session.last_seen_at,
          stream_open: runtime.mcp.hasStream(session.session_id),
        })),
      bus: runtime.bus,
      streamKeepAliveMs: runtime.streamKeepAliveMs,
      log: runtime.log,
      agentToken: () => runtime.secrets.agentToken(),
    }),
  );

  // The web build. Hashed assets are immutable; index.html is always revalidated.
  app.use(
    '/assets/*',
    serveStatic({
      root: webRoot,
      onFound: (_path, c) => {
        c.header('Cache-Control', 'public, max-age=31536000, immutable');
      },
    }),
  );
  // This small pre-app entry must be re-fetched after an Update even if its
  // path stays the same; the HTML is already revalidated separately.
  app.get('/work-early.js', async (c) => {
    try {
      const script = await readFile(join(webRoot, 'work-early.js'));
      return new Response(new Uint8Array(script), {
        headers: {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    } catch {
      return c.notFound();
    }
  });
  app.use('*', serveStatic({ root: webRoot }));

  // Local trust (decision 32): there is nothing to unlock, so the Unlock screen goes home.
  if (!config.protectedMode) {
    app.get('/unlock', (c) => {
      c.header('Cache-Control', 'no-store');
      return c.redirect('/', 302);
    });
  }

  // SPA fallback: unknown GET paths that look like client routes get index.html.
  app.get('*', async (c, next) => {
    if (isServerPath(c.req.path) || looksLikeFile(c.req.path)) return next();
    try {
      // Eligibility is read-only: the following API read owns the sliding
      // session refresh and its Set-Cookie header.
      const session = runtime.sessions.verify(sessionCookieValue(c, runtime.sessions), {
        touch: false,
      });
      const html = (await readFile(join(webRoot, 'index.html'), 'utf8')).replace(
        '__DOCKET_EARLY_WORK_AUTH__',
        !config.protectedMode || session ? 'yes' : 'no',
      );
      c.header('Cache-Control', 'no-cache');
      // Local trust: the page gets its CSRF cookie with the HTML, before its first mutation.
      if (!config.protectedMode) {
        ensureLocalCsrfCookie(c, runtime.sessions, session);
      }
      return c.html(html);
    } catch {
      return next();
    }
  });

  return app;
}
