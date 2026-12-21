/** Owner notice routes. DKT-599 establishes the contract before storage lands. */
import type { Env, Hono } from 'hono';
import { ToolError } from '@docket/shared';
import { defineRoute, type RouteDeps } from '../define.js';

const absent = (): never => {
  throw new ToolError('not_found', 'Notice not found.');
};

export function noticesRoutes<E extends Env>(api: Hono<E>, deps: RouteDeps): void {
  defineRoute(api, 'notices.list', deps, () => ({ notices: [], next_cursor: null }));
  defineRoute(api, 'notices.read', deps, absent);
  defineRoute(api, 'notices.acknowledge', deps, absent);
  defineRoute(api, 'notices.undo', deps, absent);
  defineRoute(api, 'notices.useful', deps, absent);
}
