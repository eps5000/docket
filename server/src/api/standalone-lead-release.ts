/** Host-only recovery for a stale standalone lead; never an owner-route release. */
import { z } from 'zod';
import type { Context } from 'hono';
import type { Runtime } from '../runtime.js';
import { releaseStandaloneLeadForHost, TakeoverRefused } from '../domain/claim-takeover.js';
import { SYSTEM_ACTOR } from '../domain/write.js';
import { errorResponse } from './app.js';
import { hostPromoteAuthorized } from './agent-promote.js';
import { errorBody } from './guards.js';

const request = z.strictObject({
  id: z.string().regex(/^[A-Z]{2,5}-\d+$/),
  reason: z.string().trim().min(1).max(500),
});

export async function standaloneLeadRelease(runtime: Runtime, c: Context): Promise<Response> {
  if (!hostPromoteAuthorized(runtime, c))
    return c.json(errorBody('forbidden', 'Host capability is unavailable or invalid.'), 403);
  try {
    const parsed = request.safeParse(await c.req.json());
    if (!parsed.success)
      return c.json(errorBody('validation', 'Supply a ticket ID and reason.'), 400);
    const output = runtime.write.run(
      { actor: SYSTEM_ACTOR, operation: 'agent.standalone-lead-release', args: parsed.data },
      (w) =>
        releaseStandaloneLeadForHost(w, parsed.data, runtime.config, (sessionId) =>
          runtime.mcp.hasStream(sessionId),
        ),
    );
    return c.json(output.result);
  } catch (error) {
    if (error instanceof TakeoverRefused)
      runtime.write.run(
        { actor: SYSTEM_ACTOR, operation: 'agent.standalone-lead-release-refused', args: {} },
        (w) => error.recordRejection(w),
      );
    return errorResponse(c, error, runtime.log);
  }
}
