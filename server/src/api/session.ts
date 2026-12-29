/**
 * Owner sessions (BUILD_SPEC §3; decision T2; constitution Principle VI).
 *
 * - `POST /api/session/unlock {key}` checks the owner key and sets
 *   `docket_owner`: a signed session ID (HttpOnly, SameSite=Strict, Path=/,
 *   30-day sliding expiry). Sessions live in `owner_sessions`, stored by the
 *   sha256 of their ID, so the database never holds a usable cookie.
 * - It also sets `docket_csrf` (readable by the UI, SameSite=Strict). Mutating
 *   API calls must echo it in `X-Docket-CSRF` (double submit). The value is
 *   derived from the session, so a planted cookie can't forge it.
 * - `POST /api/session/lock` ends this browser's session.
 * - `POST /api/session/rotate-key` writes a new owner key and ends every
 *   session, the caller's included. It never returns the key; the owner
 *   reads it with `docket owner-key`.
 * - The signing key is derived from the owner key, so rotation also
 *   invalidates every outstanding signature.
 *
 * **Trust mode** (owner decision 32; BUILD_SPEC §3). All of the above is
 * protected mode (`DOCKET_PROTECTED_MODE=on`), unchanged. In local trust (the
 * default) `/api` needs no session, and what each mutation must carry is:
 * - **from a browser** (the request has an `Origin` or `Sec-Fetch-Site`
 *   header, or an `X-Docket-CSRF` header): the CSRF double submit, as before.
 *   Without a session the `docket_csrf` cookie is a signed local value
 *   (`<nonce>.<hmac>`), set on the first `/api` response or page load that
 *   lacks a valid one. Browsers send `Origin` on every POST, PUT, PATCH and
 *   DELETE, same-origin included, so a page can't skip the check, and a
 *   foreign `Origin` is refused by the Origin guard before this runs;
 * - **from anything else** (no `Origin`, no `Sec-Fetch-Site`, no CSRF header:
 *   curl, scripts, an agent's shell): nothing more; it is recorded as a script.
 * A request presenting an agent bearer credential or MCP session identity is
 * an agent request, so the owner API refuses it in either mode.
 * Every owner mutation records how it was made (`via`): `browser`, or
 * `script` with the first token of its user agent (`curl/8.4.0`), shown in
 * Activity as "owner (script: curl/8.4.0)". In protected mode every owner
 * mutation carries the session and CSRF, so it is `browser`.
 */
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { maxHeaderSize } from 'node:http';
import type { Context, Env, Hono, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import {
  CSRF_COOKIE_NAME,
  CSRF_COOKIE_HINT_HEADER_NAME,
  SESSION_COOKIE_NAME,
  ToolError,
  findSecret,
} from '@docket/shared';
import type { SecretStore } from '../config.js';
import type { Db } from '../db/client.js';
import { hostCapabilityConfigured } from '../domain/resource-cleanup.js';
import type { OwnerVia } from '../domain/write.js';
import { defineRoute, type RouteDeps } from './define.js';
import { errorBody, safeEqual } from './guards.js';

export const SESSION_COOKIE = SESSION_COOKIE_NAME;
export const CSRF_COOKIE = CSRF_COOKIE_NAME;
export const CSRF_HEADER = 'x-docket-csrf';
export const SESSION_MAX_AGE_S = 30 * 24 * 60 * 60;
/** How often a busy session's `last_seen_at` and cookie expiry are refreshed. */
const TOUCH_INTERVAL_MS = 60_000;

export interface OwnerSession {
  /** sha256 of the session ID (the database key). */
  id: string;
  csrf: string;
  /** True when the cookies should be re-sent to slide their expiry. */
  refreshed: boolean;
  token: string;
}

export interface ApiEnv {
  /** `session` is null in local trust without one; `via` is set on mutations. */
  Variables: { session: OwnerSession | null; via: OwnerVia; hostVerified?: boolean };
}

/** How long a user agent is kept on an owner event (its first token). */
const AGENT_MAX = 40;

/**
 * The short user agent recorded for an owner script: the header's first
 * token (`curl/8.4.0`, `python-requests/2.32`), printable ASCII only, at most
 * 40 characters; `unknown` without one, and `redacted` if it holds anything
 * that looks like a secret (never stored).
 */
export function shortUserAgent(header: string | undefined, known: readonly string[] = []): string {
  const first = (header ?? '').trim().split(/\s+/)[0] ?? '';
  if (findSecret(header ?? '', { known })) return 'redacted';
  const clean = first.replace(/[^\x21-\x7e]/g, '').slice(0, AGENT_MAX);
  return clean === '' ? 'unknown' : clean;
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** Owner keys are base32: accept them in any case and with stray whitespace. */
const normaliseKey = (key: string) => key.replace(/\s+/g, '').toUpperCase();

export class OwnerSessions {
  private readonly cookieScope: string;
  private readonly legacy7420: boolean;

  constructor(
    private readonly deps: {
      db: Db;
      secrets: SecretStore;
      clock: () => Date;
      canonicalHost: string;
    },
  ) {
    this.cookieScope = createHash('sha256')
      .update(
        `docket-browser-cookie\0${deps.secrets.browserInstanceId()}\0${deps.canonicalHost.toLowerCase()}`,
      )
      .digest('hex')
      .slice(0, 24);
    this.legacy7420 = new URL(`http://${deps.canonicalHost}`).port === '7420';
  }

  cookieName(base: string): string {
    return `${base}_${this.cookieScope}`;
  }

  /** Existing 7420 sessions keep working while clients learn the scoped name. */
  usesLegacyCookies(): boolean {
    return this.legacy7420;
  }

  private signingKey(): Buffer {
    return createHash('sha256')
      .update(`docket-owner-session\0${this.deps.secrets.ownerKey()}`)
      .digest();
  }

  private mac(value: string): string {
    return createHmac('sha256', this.signingKey()).update(value).digest('base64url');
  }

  /** The service's own secrets, which a recorded user agent must never hold. */
  knownSecrets(): string[] {
    return this.deps.secrets.known();
  }

  /** Local trust: a signed CSRF value for a browser without a session (`<nonce>.<hmac>`). */
  localCsrf(): string {
    const nonce = randomBytes(18).toString('base64url');
    return `${nonce}.${this.mac(`csrf-local:${nonce}`)}`;
  }

  /** Whether `value` is a local CSRF value this service signed (since the last key rotation). */
  checkLocalCsrf(value: string | undefined): boolean {
    if (!value) return false;
    const dot = value.indexOf('.');
    if (dot <= 0) return false;
    return safeEqual(value.slice(dot + 1), this.mac(`csrf-local:${value.slice(0, dot)}`));
  }

  checkKey(key: string): boolean {
    return safeEqual(normaliseKey(key), normaliseKey(this.deps.secrets.ownerKey()));
  }

  create(userAgent: string | null): OwnerSession {
    const sid = randomBytes(32).toString('base64url');
    const now = this.deps.clock().toISOString();
    const id = sha256(sid);
    this.deps.db.sqlite
      .prepare(
        'INSERT INTO owner_sessions (id, last_seen_at, user_agent, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(id, now, userAgent?.slice(0, 300) ?? null, now, now);
    return { id, token: `${sid}.${this.mac(sid)}`, csrf: this.mac(`csrf:${sid}`), refreshed: true };
  }

  /** The session behind a cookie value, or null. Slides the expiry while in use. */
  verify(token: string | undefined, options: { touch?: boolean } = {}): OwnerSession | null {
    if (!token) return null;
    const dot = token.indexOf('.');
    if (dot <= 0) return null;
    const sid = token.slice(0, dot);
    if (!safeEqual(token.slice(dot + 1), this.mac(sid))) return null;
    const id = sha256(sid);
    const row = this.deps.db.sqlite
      .prepare('SELECT last_seen_at FROM owner_sessions WHERE id = ?')
      .get(id) as { last_seen_at: string } | undefined;
    if (!row) return null;
    const now = this.deps.clock();
    const idle = now.getTime() - Date.parse(row.last_seen_at);
    if (idle > SESSION_MAX_AGE_S * 1000) {
      this.end(id);
      return null;
    }
    const refreshed = options.touch !== false && idle > TOUCH_INTERVAL_MS;
    if (refreshed) {
      const iso = now.toISOString();
      this.deps.db.sqlite
        .prepare('UPDATE owner_sessions SET last_seen_at = ?, updated_at = ? WHERE id = ?')
        .run(iso, iso, id);
    }
    return { id, token, csrf: this.mac(`csrf:${sid}`), refreshed };
  }

  end(id: string): void {
    this.deps.db.sqlite.prepare('DELETE FROM owner_sessions WHERE id = ?').run(id);
  }

  endAll(): void {
    this.deps.db.sqlite.prepare('DELETE FROM owner_sessions').run();
  }

  /** New owner key on disk; every session ends. */
  rotateKey(): void {
    this.deps.secrets.rotateOwnerKey();
    this.endAll();
  }
}

// ---- Cookies ----

function cookieValue(c: Context, sessions: OwnerSessions, base: string): string | undefined {
  return (
    getCookie(c, sessions.cookieName(base)) ??
    (sessions.usesLegacyCookies() ? getCookie(c, base) : undefined)
  );
}

export function sessionCookieValue(c: Context, sessions: OwnerSessions): string | undefined {
  return cookieValue(c, sessions, SESSION_COOKIE);
}

// Leave half the parser budget free, plus 1/16 for other headers (551 bytes
// observed) and new cookies. At Node's 16 KiB default this triggers above
// 7168 bytes, below the 8182 bytes curl sent from the oversized test jar.
const COOKIE_PRESSURE_BYTES = Math.floor((maxHeaderSize * 7) / 16);

// Cookie jars span ports. Only expire names generated by cookieName, never
// unscoped compatibility cookies. Hono's deleteCookie reads the old value.
// Local trust calls this via ensureLocalCsrfCookie even without a session.
// Protected mode rejects unauthenticated non-unlock requests first. Keep both
// cookies SameSite=Strict so cross-site requests carry no names to prune.
// Lax or None could let any site trigger pruning through navigation. SameSite
// ignores ports, so another Docket on this host can still prune stale cookies.
function pruneForeignCookies(c: Context, sessions: OwnerSessions): void {
  const header = c.req.header('cookie');
  // HTTP field values are byte strings. Use offsets to measure each pair
  // without extracting or decoding foreign values.
  if (!header || header.length <= COOKIE_PRESSURE_BYTES) return;
  const own = new Set([sessions.cookieName(SESSION_COOKIE), sessions.cookieName(CSRF_COOKIE)]);
  const scopes = new Map<string, number>();
  const scopedNames = /(?:^|;)[ \t]*(docket_(?:owner|csrf)_([a-f0-9]{24}))[ \t]*=/g;
  for (const match of header.matchAll(scopedNames)) {
    const name = match[1]!;
    if (own.has(name)) continue;
    const id = match[2]!;
    const end = header.indexOf(';', match.index + match[0].length);
    let width = (end < 0 ? header.length : end) - match.index;
    // The first pair has no leading separator. Charge its following one.
    if (match.index === 0 && end >= 0) width += header[end + 1] === ' ' ? 2 : 1;
    scopes.set(id, (scopes.get(id) ?? 0) + width);
  }

  // Client application cap, not a transport limit: curl 8.5 captured all 146
  // expiry fields but applied only 50. Chromium applied all 146. Reserve ten
  // slots for current and legacy cookies; later requests drain the rest.
  // curl may omit one half of a stored pair. Expire both names even if only
  // one was sent, charging both fields but only the observed request bytes.
  const bases = [SESSION_COOKIE, CSRF_COOKIE];
  let remaining = 40;
  let bytes = header.length;
  for (const [id, removed] of scopes) {
    if (bytes <= COOKIE_PRESSURE_BYTES || bases.length > remaining) break;
    for (const base of bases) {
      setCookie(c, `${base}_${id}`, '', { path: '/', maxAge: 0, sameSite: 'Strict' });
    }
    remaining -= bases.length;
    bytes -= removed;
  }
}

function setSessionCookies(c: Context, sessions: OwnerSessions, session: OwnerSession): void {
  // pruneForeignCookies relies on SameSite=Strict. Cross-site requests carry
  // no Docket cookies, leaving no names to prune. Relaxing this could let any
  // site the owner visits trigger a logout. See session.test.ts:176 and
  // trust-mode.test.ts:369.
  const common = {
    path: '/',
    sameSite: 'Strict' as const,
    maxAge: SESSION_MAX_AGE_S,
  };
  setCookie(c, sessions.cookieName(SESSION_COOKIE), session.token, { ...common, httpOnly: true });
  setCookie(c, sessions.cookieName(CSRF_COOKIE), session.csrf, common);
  if (sessions.usesLegacyCookies()) {
    setCookie(c, SESSION_COOKIE, session.token, { ...common, httpOnly: true });
    setCookie(c, CSRF_COOKIE, session.csrf, common);
  }
}

function clearSessionCookies(c: Context, sessions: OwnerSessions): void {
  deleteCookie(c, sessions.cookieName(SESSION_COOKIE), {
    path: '/',
    sameSite: 'Strict',
    httpOnly: true,
  });
  deleteCookie(c, sessions.cookieName(CSRF_COOKIE), { path: '/', sameSite: 'Strict' });
  if (sessions.usesLegacyCookies()) {
    deleteCookie(c, SESSION_COOKIE, { path: '/', sameSite: 'Strict', httpOnly: true });
    deleteCookie(c, CSRF_COOKIE, { path: '/', sameSite: 'Strict' });
  }
}

// ---- Middleware ----

const UNLOCK_PATH = '/api/session/unlock';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export interface TrustOptions {
  /** `DOCKET_PROTECTED_MODE=on`: the owner session is required (decision 32). */
  protectedMode: boolean;
  hostReceiptKey?: string | null;
}

const HOST_ROUTE =
  /^\/api\/(?:resource-register\/(?:host-intents|host-list|[^/]+\/host-(?:receipt|outcome|renew|release|settle)|coverage\/host-observation)|runs\/[^/]+\/(?:task-budget|budget-stop))$/;
const HOST_SYNC_PATH = '/api/sync/resource-cleanup';
const HOST_HEADER = 'x-docket-host-capability';
function hostRoute(c: Context): boolean {
  return HOST_ROUTE.test(c.req.path);
}
function validHostCapability(c: Context, key: string | null | undefined): boolean {
  const supplied = c.req.header(HOST_HEADER);
  return hostCapabilityConfigured(key) && !!supplied && safeEqual(supplied, key.trim());
}

/**
 * Local trust: give a browser without a session a signed `docket_csrf`
 * cookie, unless it already has a valid one (its session's, or a local one).
 */
export function ensureLocalCsrfCookie(
  c: Context,
  sessions: OwnerSessions,
  session: OwnerSession | null,
): void {
  if (c.req.path !== UNLOCK_PATH) pruneForeignCookies(c, sessions);
  const scoped = getCookie(c, sessions.cookieName(CSRF_COOKIE));
  const current = scoped ?? (sessions.usesLegacyCookies() ? getCookie(c, CSRF_COOKIE) : undefined);
  if (
    (session && current && safeEqual(current, session.csrf)) ||
    sessions.checkLocalCsrf(current)
  ) {
    // A pre-upgrade 7420 browser may have only the legacy cookie. Give it the
    // new name on this read before the typed client uses the response hint.
    if (!scoped) {
      setCookie(c, sessions.cookieName(CSRF_COOKIE), current!, {
        path: '/',
        sameSite: 'Strict',
        maxAge: SESSION_MAX_AGE_S,
      });
    }
    return;
  }
  const value = session?.csrf ?? sessions.localCsrf();
  const attributes = {
    path: '/',
    sameSite: 'Strict',
    maxAge: SESSION_MAX_AGE_S,
  } as const;
  setCookie(c, sessions.cookieName(CSRF_COOKIE), value, attributes);
  if (sessions.usesLegacyCookies()) setCookie(c, CSRF_COOKIE, value, attributes);
}

/**
 * Protected mode: every /api route except unlock needs an unlocked owner
 * session. Local trust: a session is used when there is one, and none is
 * needed; a browser gets its local CSRF cookie.
 */
export function requireSession(
  sessions: OwnerSessions,
  trust: TrustOptions,
): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    if (hostRoute(c)) {
      if (!validHostCapability(c, trust.hostReceiptKey))
        return c.json(
          errorBody('forbidden', 'Host receipt capability is unavailable or invalid.'),
          403,
        );
      return next();
    }
    if (
      c.req.path === HOST_SYNC_PATH &&
      c.req.method === 'POST' &&
      c.req.header(HOST_HEADER) !== undefined
    ) {
      if (!validHostCapability(c, trust.hostReceiptKey))
        return c.json(
          errorBody('forbidden', 'Host receipt capability is unavailable or invalid.'),
          403,
        );
      c.set('hostVerified', true);
      return next();
    }
    c.header(CSRF_COOKIE_HINT_HEADER_NAME, sessions.cookieName(CSRF_COOKIE));
    const session = sessions.verify(sessionCookieValue(c, sessions));
    c.set('session', session);
    if (session?.refreshed) setSessionCookies(c, sessions, session);
    if (trust.protectedMode && c.req.path !== UNLOCK_PATH && !session) {
      return c.json(
        errorBody(
          'forbidden',
          'Docket is locked. Unlock it with the owner key (docket owner-key).',
        ),
        401,
      );
    }
    // The owner API must never reinterpret an explicitly identified agent as
    // the owner merely because local trust permits credential-free scripts.
    if (
      /^Bearer(?:\s|$)/i.test(c.req.header('authorization') ?? '') ||
      c.req.header('mcp-session-id')
    ) {
      return c.json(
        errorBody('forbidden', 'Agent credentials cannot authorize an owner API request.'),
        403,
      );
    }
    if (!trust.protectedMode) {
      ensureLocalCsrfCookie(c, sessions, session);
      return next();
    }
    if (c.req.path !== UNLOCK_PATH) pruneForeignCookies(c, sessions);
    return next();
  };
}

/**
 * Whether a request came from a browser page: browsers send `Origin` on every
 * mutation (same-origin too) and `Sec-Fetch-Site` on every request; the UI
 * also sends `X-Docket-CSRF`. Scripts send none of them.
 */
function fromBrowser(c: Context): boolean {
  return (
    c.req.header('origin') !== undefined ||
    c.req.header('sec-fetch-site') !== undefined ||
    (c.req.header(CSRF_HEADER) ?? '') !== ''
  );
}

/**
 * Mutations from a browser need X-Docket-CSRF matching the docket_csrf
 * cookie and the session (protected mode), or the session or a signed local
 * value (local trust). In local trust a request with no browser headers is a
 * script, and needs nothing more. Sets `via` for the write path.
 */
export function requireCsrf(
  sessions: OwnerSessions,
  trust: TrustOptions,
): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    if (hostRoute(c) || c.get('hostVerified')) return next();
    if (SAFE_METHODS.has(c.req.method) || c.req.path === UNLOCK_PATH) return next();
    if (!trust.protectedMode && !fromBrowser(c)) {
      c.set('via', {
        via: 'script',
        agent: shortUserAgent(c.req.header('user-agent'), sessions.knownSecrets()),
      });
      return next();
    }
    const session = c.get('session');
    const header = c.req.header(CSRF_HEADER) ?? '';
    const cookie = cookieValue(c, sessions, CSRF_COOKIE) ?? '';
    const matches =
      (session !== null && safeEqual(header, session.csrf)) ||
      (!trust.protectedMode && sessions.checkLocalCsrf(header));
    if (!header || !safeEqual(header, cookie) || !matches) {
      return c.json(
        errorBody(
          'forbidden',
          'Missing or wrong X-Docket-CSRF header. Reload Docket and try again.',
        ),
        403,
      );
    }
    c.set('via', { via: 'browser' });
    return next();
  };
}

// ---- Routes ----

export function sessionRoutes<E extends Env>(
  api: Hono<E>,
  deps: RouteDeps & { sessions: OwnerSessions },
): void {
  defineRoute(api, 'session.unlock', deps, ({ c, body }) => {
    if (!deps.sessions.checkKey(body.key)) {
      return c.json(
        errorBody(
          'forbidden',
          "That isn't the owner key. Print it with: docker compose exec docket docket owner-key",
        ),
        403,
      );
    }
    pruneForeignCookies(c, deps.sessions);
    const session = deps.sessions.create(c.req.header('user-agent') ?? null);
    setSessionCookies(c, deps.sessions, session);
    return { unlocked: true as const };
  });

  defineRoute(api, 'session.lock', deps, ({ c }) => {
    const session = (c as Context<ApiEnv>).get('session');
    if (!session) {
      // Local trust without a session (decision 32): there is nothing to lock.
      throw new ToolError(
        'validation',
        'There is no owner session to lock: protected mode is off (DOCKET_PROTECTED_MODE).',
      );
    }
    deps.sessions.end(session.id);
    clearSessionCookies(c, deps.sessions);
    return { locked: true as const };
  });

  defineRoute(api, 'session.rotateKey', deps, ({ c }) => {
    deps.sessions.rotateKey();
    clearSessionCookies(c, deps.sessions);
    return { rotated: true as const };
  });
}
