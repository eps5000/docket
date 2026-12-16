/**
 * The `questions` service (contracts.ts) behind the owner's window (DKT-306):
 * it finds the question, refuses an out-of-date window, calls the module that
 * decides and replies with the new set, so the window never guesses. The rules
 * are in the modules; filling one is enough to make its method work.
 */
import { ToolError, type DiscussRequest } from '@docket/shared';
import type { QuestionsService, ServiceDeps } from '../contracts.js';
import type { WriteContext } from '../write.js';
import { assertCurrent, save, undo } from './answers.js';
import { anythingDue, readyAnswers, sendDue, sendNow } from './delivery.js';
import { start, tellDiscussions } from './discuss.js';
import { putOff } from './later.js';
import { recommend } from './recommend.js';
import { callingRun } from './rights.js';
import { several } from './rules.js';
import { questionSet } from './set.js';
import type { StoredQuestion } from './state.js';

function load(w: WriteContext, id: string): StoredQuestion {
  const question = w.get('questions', id) as StoredQuestion | undefined;
  if (!question)
    throw new ToolError('not_found', `No question ${id}. Reload the page to see what is asked.`);
  return question;
}

/** The item a discussed request is on, once the version the owner read is still the current one. */
function requestItem(w: WriteContext, request: DiscussRequest, version: number): string {
  if (request.kind === 'question') {
    const question = load(w, request.id);
    assertCurrent(question, version);
    return question.item_id;
  }
  const packet = w.require('packets', request.id) as {
    item_id: string;
    round: number;
    state: string;
    version: number;
  };
  if (packet.version !== version)
    throw new ToolError('conflict', 'This review changed while you read it. Reload it.', {
      current: { state: packet.state, round: packet.round, version: packet.version },
    });
  return packet.item_id;
}

export function createQuestionsService(deps: ServiceDeps): QuestionsService {
  return {
    several: () => several(deps),
    tellDiscussions: (r) => tellDiscussions(r, deps, { run: callingRun(r) }),
    ready: (r, { item_id, coordinator_dispatch_id }) =>
      readyAnswers(r, deps, item_id, {
        run: callingRun(r),
        dispatch_id: coordinator_dispatch_id,
      }).length,
    set: (r, input) => questionSet(r, deps, input.item_id, input.open),
    answer(w, { question_id, expected_version, ...input }) {
      const { question } = save(w, deps, load(w, question_id), input, expected_version);
      return questionSet(w, deps, question.item_id, question.id);
    },
    undo(w, input) {
      const { question } = undo(w, deps, load(w, input.question_id), input.expected_version);
      return questionSet(w, deps, question.item_id, question.id);
    },
    sendNow(w, input) {
      sendNow(w, deps, input.item_id);
      return questionSet(w, deps, input.item_id);
    },
    recommend(w, { item_id, ...input }) {
      recommend(w, deps, item_id, input);
      return questionSet(w, deps, item_id);
    },
    anythingDue: (r) => anythingDue(r, deps),
    sendDue: (w) => sendDue(w, deps),
    putOff(w, input) {
      const question = load(w, input.question_id);
      assertCurrent(question, input.expected_version);
      putOff(w, deps, question, input.ticket_id);
      return questionSet(w, deps, question.item_id, question.id);
    },
    discuss(w, input) {
      const itemId = requestItem(w, input.request, input.expected_version);
      start(w, deps, input.request, input.text ?? null);
      return questionSet(
        w,
        deps,
        itemId,
        input.request.kind === 'question' ? input.request.id : undefined,
      );
    },
  };
}
