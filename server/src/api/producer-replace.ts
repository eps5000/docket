/** A host-only route; MCP credentials and browser owner sessions confer no authority. */
import { z } from 'zod';
import type { Context } from 'hono';
import type { Runtime } from '../runtime.js';
import { replaceEpicProducer } from '../domain/producer-replace.js';
import { SYSTEM_ACTOR } from '../domain/write.js';
import { errorResponse } from './app.js';
import { hostPromoteAuthorized } from './agent-promote.js';
import { errorBody } from './guards.js';

const request = z.strictObject({
  epic: z.string().min(1).max(80),
  producer: z.string().trim().min(1).max(40),
});

export async function producerReplace(runtime: Runtime, c: Context): Promise<Response> {
  if (!hostPromoteAuthorized(runtime, c))
    return c.json(errorBody('forbidden', 'Host capability is unavailable or invalid.'), 403);
  try {
    const parsed = request.safeParse(await c.req.json());
    if (!parsed.success)
      return c.json(errorBody('validation', 'Supply an epic and bounded producer label.'), 400);
    const output = runtime.write.run(
      { actor: SYSTEM_ACTOR, operation: 'agent.producer-replace', args: parsed.data },
      (w) => replaceEpicProducer(w, parsed.data, runtime.config.takeoverAfterMs),
    );
    return c.json(output.result);
  } catch (error) {
    return errorResponse(c, error, runtime.log);
  }
}
