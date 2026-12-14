/**
 * Claiming and runs (MCP_SPEC §5.4): tool handlers.
 *
 * Wired to the domain services (tasks.md T048): each handler calls its
 * service in domain/contracts.ts through `ctx.services`, and mutations go
 * through `ctx.mutate`. While a service is a stub, the tool answers
 * `unavailable` ("Not implemented yet: <tool>"). The slice that owns a tool
 * implements the service; registration, schemas and copy stay as they are.
 */
import { findSecret, ToolError } from '@docket/shared';
import {
  matchesRunResumeDigest,
  newRunResumeToken,
  RESUME_META_KEY,
  runResumeDigest,
} from '../../run-resume.js';
import { runSignal, serviceArgs, type ToolContext, type ToolHandlers } from '../register.js';

/** The write context `ctx.mutate` hands a service (adapters import no domain module). */
type WriteContext = Parameters<Parameters<ToolContext['mutate']>[0]>[0];

/**
 * A refused claim is recorded as `claim.rejected` (BUILD_SPEC §5.3), but
 * the refusal rolls the claim's own transaction back. The service hands the
 * record back on the error; it is written here through the write path, with
 * no idempotency key, so a retried claim is refused (and recorded) again.
 * Decision 36 reuses it: a `seam_conflict` claim opens the overlap question,
 * and a `set_status` done refused with `not_declared` opens the hold.
 */
export function recordRejection(
  ctx: ToolContext,
  tool: string,
  args: { id: string },
  err: unknown,
): void {
  const record = (err as { recordRejection?: (w: WriteContext) => void } | null)?.recordRejection;
  if (typeof record !== 'function') return;
  try {
    ctx.runtime.write.run(
      { actor: ctx.actor, operation: `${tool}.rejected`, args: { id: args.id } },
      record,
    );
  } catch (logErr) {
    ctx.runtime.log(`${tool}: recording the refusal failed: ${(logErr as Error).message}`);
  }
}

/** The claiming (or starting) call is the new run's first signal: session or report (§5.4). */
function firstSignal(ctx: ToolContext, runId: string): void {
  const { kind } = runSignal(ctx.runtime, runId, ctx.session);
  ctx.services.runs.recordSignal(ctx.read, {
    run_id: runId,
    kind,
    session_id: ctx.session?.session_id ?? null,
  });
}

/** A claim may name a coordinator only through a session issued by this MCP hub. */
function requireCoordinatorSession(
  ctx: ToolContext,
  orchestrator: { dispatch_id?: string; session_id?: string } | undefined,
  child: boolean,
): string | undefined {
  const id = orchestrator?.session_id;
  const session = id ? ctx.runtime.mcp.session(id) : undefined;
  if ((orchestrator && !id) || (id && (!session || !ctx.runtime.mcp.hasStream(id)))) {
    throw new ToolError(
      'validation',
      child
        ? 'If you are a child worker, omit orchestrator; parent_run_id is enough. Only a coordinator attaches orchestrator, using its own live whoami session.'
        : 'If you are the claimed worker, omit orchestrator. Only a coordinator attaches orchestrator, using its own live whoami session.',
    );
  }
  return session?.client;
}

export const runsHandlers: Pick<
  ToolHandlers,
  | 'claim_lead'
  | 'release_lead'
  | 'start_run'
  | 'recover_run_session'
  | 'heartbeat'
  | 'finish_run'
  | 'park_run'
  | 'update_run_status'
> = {
  claim_lead: (args, ctx) => {
    const resumeToken = args.resume_capability ? newRunResumeToken() : undefined;
    const coordinatorClient = requireCoordinatorSession(ctx, args.orchestrator, false);
    // Reporting instructions must never block claiming (decision 30): a reported file
    // whose text looks like a secret keeps its key and hash, and loses its text, before
    // the write check sees the arguments. The text is never stored or logged.
    if (args.instructions) {
      const known = ctx.runtime.secrets.known();
      args.instructions.files = args.instructions.files.map((f) =>
        f.content !== undefined && findSecret(f.content, { known })
          ? ({ key: f.key, sha256: f.sha256, withheld: 'secret' } as typeof f)
          : f,
      );
    }
    let out;
    try {
      const input = {
        ...serviceArgs(args),
        ...(args.orchestrator && coordinatorClient
          ? { orchestrator: { ...args.orchestrator, session_client: coordinatorClient } }
          : {}),
      };
      out = ctx.mutate((w) => ctx.services.runs.claim(w, input, resumeToken));
    } catch (err) {
      recordRejection(ctx, 'claim_lead', args, err);
      throw err;
    }
    firstSignal(ctx, out.run_id);
    if (resumeToken) ctx.privateMeta[RESUME_META_KEY] = resumeToken;
    ctx.privateMeta['docket/run_id'] = out.run_id;
    return out;
  },
  release_lead: (args, ctx) => {
    try {
      return { item: ctx.mutate((w) => ctx.services.runs.release(w, serviceArgs(args))) };
    } catch (err) {
      // DKT-158: a refused takeover is recorded as claim.rejected, like a refused claim.
      recordRejection(ctx, 'release_lead', args, err);
      throw err;
    }
  },
  start_run: (args, ctx) => {
    const resumeToken = args.resume_capability ? newRunResumeToken() : undefined;
    const coordinatorClient = requireCoordinatorSession(ctx, args.orchestrator, true);
    const input = {
      ...serviceArgs(args),
      ...(args.orchestrator && coordinatorClient
        ? { orchestrator: { ...args.orchestrator, session_client: coordinatorClient } }
        : {}),
    };
    const out = ctx.mutate((w) => ctx.services.runs.startRun(w, input, resumeToken));
    firstSignal(ctx, out.run_id);
    if (resumeToken) ctx.privateMeta[RESUME_META_KEY] = resumeToken;
    ctx.privateMeta['docket/run_id'] = out.run_id;
    return out;
  },
  recover_run_session: (args, ctx) => {
    const next = ctx.session?.session_id;
    if (!next || !ctx.runtime.mcp.session(next) || !ctx.runtime.mcp.hasStream(next)) {
      throw new ToolError(
        'forbidden',
        'Session recovery requires an open authenticated MCP stream.',
      );
    }
    // The former session must no longer be a live stream. The service checks
    // the private prior ID against the persisted run inside the write transaction.
    if (args.previous_session_id && ctx.runtime.mcp.hasStream(args.previous_session_id)) {
      throw new ToolError('forbidden', 'The previous MCP session is still active.');
    }
    if (args.resume_token) {
      const stored = ctx.runtime.db.sqlite
        .prepare(
          'SELECT session_id, resume_token_digest, client, label, state, lease_expires_at FROM runs WHERE id = ?',
        )
        .get(args.target_run_id) as
        | {
            session_id: string | null;
            resume_token_digest: string | null;
            client: string;
            label: string | null;
            state: string;
            lease_expires_at: string | null;
          }
        | undefined;
      if (
        stored?.session_id &&
        stored.session_id !== next &&
        ctx.runtime.mcp.hasStream(stored.session_id)
      ) {
        const validHolder =
          args.role === 'implementer' &&
          args.dispatch_id === undefined &&
          ctx.session?.client === stored.client &&
          (args.agent_label ?? null) === stored.label &&
          ['open', 'needs_input', 'parked'].includes(stored.state) &&
          // A child run has no lease of its own.
          (stored.state === 'parked' ||
            stored.lease_expires_at === null ||
            Date.parse(stored.lease_expires_at) > ctx.now.getTime()) &&
          matchesRunResumeDigest(args.target_run_id, args.resume_token, stored.resume_token_digest);
        if (validHolder)
          throw new ToolError(
            'conflict',
            'The bound MCP session still has an open stream; retry after it closes.',
          );
        throw new ToolError('forbidden', 'Session recovery proof does not match this active run.');
      }
    }
    // A valid run-scoped token proves custody even if an abandoned process
    // left the former session registered. The transaction changes the bound
    // session; subsequent writes from the former one are fenced there.
    // The private-ID path is only for legacy runs; it never mints a token.
    const resumeToken = args.resume_token ? args.next_resume_token : undefined;
    const out = ctx.mutate((w) =>
      ctx.services.runs.recoverSession(
        w,
        serviceArgs(args),
        resumeToken ? runResumeDigest(args.target_run_id, resumeToken) : undefined,
      ),
    );
    return out;
  },
  // Heartbeats are not events (contracts/events.md): a receipt write, outside the write path.
  // Declaring or releasing resources is (resource.declared / resource.released), so that part
  // goes through the write path first (MCP_SPEC §5.4; BUILD_SPEC §5.16).
  // DKT-134: a declared phase is an event too (run.activity_declared), in the same write.
  heartbeat: (args, ctx) => {
    const input = serviceArgs(args);
    const phase = input.phase;
    if (input.resources_started || input.resources_released || phase) {
      ctx.mutate((w) => {
        if (input.resources_started || input.resources_released) {
          ctx.services.runs.updateResources(w, {
            run_id: input.run_id,
            resources_started: input.resources_started,
            resources_released: input.resources_released,
          });
        }
        if (phase) {
          ctx.services.runs.declareActivity(w, {
            run_id: input.run_id,
            phase,
            ...(input.check_in_minutes !== undefined
              ? { check_in_minutes: input.check_in_minutes }
              : {}),
            ...(input.current_step_id !== undefined
              ? { current_step_id: input.current_step_id }
              : {}),
            ...(input.external !== undefined ? { external: input.external } : {}),
          });
        }
      });
    }
    return ctx.services.runs.heartbeat(ctx.read, input);
  },
  finish_run: (args, ctx) => ctx.mutate((w) => ctx.services.runs.finish(w, serviceArgs(args))),
  park_run: (args, ctx) => ctx.mutate((w) => ctx.services.runs.park(w, serviceArgs(args))),
  // Decision 42: names the item, never a run_id, so it can't count as the run's own signal.
  update_run_status: (args, ctx) =>
    ctx.mutate((w) => ctx.services.runs.updateStatus(w, serviceArgs(args))),
};
