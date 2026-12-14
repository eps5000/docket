/**
 * *Let's discuss* (DKT-306), on a question or a review packet: it stops being
 * counted, still holds its work, and only ends in an answer, a new request
 * that lists what was agreed, or a withdrawal. DKT-608 fills it for questions,
 * DKT-657 for packets.
 */
import type { DiscussRequest } from '@docket/shared';
import { notImplemented, type ServiceDeps } from '../contracts.js';
import type { InverseOp, WriteContext } from '../write.js';

/** How a discussion ends. A talk by itself never ends it. */
export type DiscussionEnd =
  | { kind: 'answered' }
  /** The agent asked again; `by` is the new question or packet. */
  | { kind: 'replaced'; by: string; agreed: readonly string[] }
  | { kind: 'withdrawn'; reason: string };

/** `text`: what the owner wrote, or null. */
export function start(
  _w: WriteContext,
  _deps: ServiceDeps,
  _request: DiscussRequest,
  _text: string | null,
): void {
  notImplemented('questions.startDiscussion')();
}

/**
 * Does nothing when the request isn't being discussed. Returns what undoing
 * restores. Takes no `deps`: closing an item has none to give.
 */
export function end(_w: WriteContext, _request: DiscussRequest, _how: DiscussionEnd): InverseOp[] {
  return []; // No discussion can start yet.
}
