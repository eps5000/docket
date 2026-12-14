/** *Answer later* (DKT-306): the question waits for the ticket the owner picked. DKT-655 fills it. */
import { notImplemented, type ServiceDeps } from '../contracts.js';
import type { WriteContext } from '../write.js';
import type { StoredQuestion } from './state.js';

/** Sets `waits_for` through `saved` (answers.ts) and tells the agent. */
export function putOff(
  _w: WriteContext,
  _deps: ServiceDeps,
  _question: StoredQuestion,
  _ticketId: string,
): void {
  notImplemented('questions.putOff')();
}
