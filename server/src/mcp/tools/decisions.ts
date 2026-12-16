/**
 * Decisions (MCP_SPEC §5.8): tool handlers.
 *
 * Wired to the domain services (tasks.md T048): each handler calls its
 * service in domain/contracts.ts through `ctx.services`, and mutations go
 * through `ctx.mutate`. While a service is a stub, the tool answers
 * `unavailable` ("Not implemented yet: <tool>"). The slice that owns a tool
 * implements the service; registration, schemas and copy stay as they are.
 */
import { omit, serviceArgs, type ToolHandlers } from '../register.js';

export const decisionsHandlers: Pick<
  ToolHandlers,
  | 'publish_decision'
  | 'set_decision_build'
  | 'list_decisions'
  | 'withdraw_decision'
  | 'list_grants'
  | 'reserve_grant_action'
  | 'reconcile_grant_action'
  | 'record_delegated_choice'
> = {
  list_grants: (args, ctx) => ({
    grants: ctx.services.decisions.listGrants(ctx.read, args.item_id),
  }),
  reserve_grant_action: (args, ctx) =>
    ctx.mutate((w) =>
      ctx.services.decisions.reserveGrant(w, {
        item_id: args.item_id,
        operation: args.operation,
        target: args.target,
        environment: args.environment,
        role: args.role,
        idempotency_key: args.action_key,
      }),
    ),
  reconcile_grant_action: (args, ctx) =>
    ctx.mutate((w) =>
      ctx.services.decisions.reconcileGrant(w, {
        reservation_id: args.reservation_id,
        status: args.status,
        receipt: args.receipt,
      }),
    ),
  record_delegated_choice: (args, ctx) =>
    ctx.mutate((w) =>
      ctx.services.decisions.recordDelegatedChoice(w, {
        reservation_id: args.reservation_id,
        choice_index: args.choice_index,
        reason_code: args.reason_code,
      }),
    ),
  publish_decision: (args, ctx) => ({
    decision: ctx.mutate((w) =>
      ctx.services.decisions.publish(w, omit(serviceArgs(args), 'run_id')),
    ),
  }),
  set_decision_build: (args, ctx) => ({
    decision: ctx.mutate((w) =>
      ctx.services.decisions.setBuild(w, omit(serviceArgs(args), 'run_id')),
    ),
  }),
  list_decisions: (args, ctx) => ctx.services.decisions.list(ctx.read, omit(args, 'run_id')),
  // Decision 48 and DKT-384: retract an unanswered question or settle a moot answer; DKT-657 a discussed packet.
  withdraw_decision: (args, ctx) => {
    const {
      question_id: questionId,
      decision_id: decisionId,
      proposal_id: proposalId,
      packet_id: packetId,
      reason,
      coordinator,
    } = args;
    // DKT-657: a review packet the owner is discussing.
    if (packetId !== undefined) {
      ctx.mutate((w) => ctx.services.packets.withdraw(w, { packet_id: packetId, reason }));
      return { packet: { id: packetId, state: 'withdrawn' } };
    }
    if (proposalId !== undefined) {
      const proposal = ctx.mutate((w) =>
        ctx.services.agentProposals.withdraw(w, { proposal_id: proposalId, reason }),
      );
      return { proposal: { id: proposal.id, state: 'withdrawn' } };
    }
    if (questionId !== undefined) {
      return {
        question: ctx.mutate((w) =>
          ctx.services.messages.withdraw(w, {
            question_id: questionId,
            reason,
            ...(coordinator !== undefined ? { coordinator } : {}),
          }),
        ),
      };
    }
    return {
      decision: ctx.mutate((w) =>
        ctx.services.decisions.withdraw(w, { decision_id: decisionId!, reason }),
      ),
    };
  },
};
