/**
 * Review and the owner (MCP_SPEC §5.7): tool handlers.
 *
 * Wired to the domain services (tasks.md T048): each handler calls its
 * service in domain/contracts.ts through `ctx.services`, and mutations go
 * through `ctx.mutate`. While a service is a stub, the tool answers
 * `unavailable` ("Not implemented yet: <tool>"). The slice that owns a tool
 * implements the service; registration, schemas and copy stay as they are.
 */
import { serviceArgs, type ToolHandlers } from '../register.js';

export const reviewHandlers: Pick<
  ToolHandlers,
  | 'submit_packet'
  | 'get_review'
  | 'ask_owner'
  | 'ack_question_relay'
  | 'record_question_relay_attempt'
  | 'record_question_relay_discard'
> = {
  submit_packet: (args, ctx) =>
    ctx.mutate((w) => ctx.services.packets.submit(w, serviceArgs(args))),
  get_review: (args, ctx) => ctx.services.packets.getReview(ctx.read, args),
  ask_owner: (args, ctx) => ctx.mutate((w) => ctx.services.messages.askOwner(w, serviceArgs(args))),
  ack_question_relay: (args, ctx) =>
    ctx.mutate((w) =>
      ctx.services.messages.acknowledgeRelay(w, {
        question_id: args.question_id,
        coordinator: args.coordinator,
        dispatch_id: args.dispatch_id,
      }),
    ),
  record_question_relay_attempt: (args, ctx) =>
    ctx.mutate((w) =>
      ctx.services.messages.recordRelayAttempt(w, {
        relay_id: args.relay_id,
        attempt_key: args.attempt_key,
        dispatch_id: args.dispatch_id,
      }),
    ),
  record_question_relay_discard: (args, ctx) =>
    ctx.mutate((w) => ctx.services.messages.recordRelayDiscard(w, serviceArgs(args))),
};
