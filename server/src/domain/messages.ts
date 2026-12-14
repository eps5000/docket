/**
 * Questions and owner notes (BUILD_SPEC §5.7): the `messages` service.
 *
 * US6 (T120):
 * - `ask_owner` creates an open question (at most one per item) and puts
 *   the asking run in `needs_input`: the run the call names, else the
 *   caller's own open lead on the item. A run that has ended gets
 *   `conflict`. While the item has an answer no agent has read yet,
 *   asking again gets `validation` ("Call get_item first"), so no owner
 *   answer is ever dropped.
 * - The owner answers (`question.answered`, undoable) and leaves notes
 *   (`owner_note.added`, undoable). Answering doesn't touch the run: it
 *   stays `needs_input` until the agent reads the answer.
 *
 * Decision 48 (B61): `withdraw` retracts an unanswered question, for the run
 * that asked it, its recorded coordinator or a registered one. It needs a plain
 * reason, leaves Needs you at once and stays in the item's history. A withdrawn
 * question is never open and is never delivered: `read_by_agent_at` applies only
 * to answers, as before.
 *
 * `markDelivered` is filled by US3 (B9, agreed with the coordinator): the
 * owner note a fresh-packet request posts (§5.6) is delivered by
 * `get_item`, which calls it. US6 reuses it as is. It is a receipt, not an
 * event (contracts/events.md): it sets `read_by_agent_at` on the delivered
 * owner notes and on a delivered answered question, and puts the
 * question's `needs_input` run back to `open`. Only `get_item`'s standard
 * and full views deliver (MCP_SPEC §3.2); summary and `get_context` don't.
 */
import {
  GRANT_ROLE_MESSAGE,
  ToolError,
  findInternalRef,
  formatChoice,
  type QuestionChoice,
  type QuestionForm,
  proposedQuestionGrantSchema,
} from '@docket/shared';
import type { MessagesService, ServiceDeps } from './contracts.js';
import { newId } from './ids.js';
import { applicableGrants, confirmGrant, evaluateGrant } from './owner-grants.js';
import { activeLead, assertCallerRun, callerName, getRun, ms, requireItem } from './model.js';
import { namesCoordinator, projectCoordinators } from './run-activity.js';
import { choiceField, parseQuestionForm } from './question-form.js';
import { saved } from './questions/answers.js';
import {
  canDeliverAnswer,
  questionSuccessorCandidates,
  recordedCoordinator,
  stillRelatedSession,
  successorHandle,
  type QuestionRow,
} from './questions/rights.js';
import { onGapsAnswer } from './epic-readiness.js';
import { settledQuestion } from './settled-question.js';
import {
  onPlanningAnswer,
  preparePlanningForm,
  recordPlanningQuestion,
} from './workflow/planning-approval.js';
import { onScopeAnswer, openPendingScopeQuestion, scopeWithdrawalForm } from './workflow/scope.js';

export {
  canDeliverAnswer,
  lostAnsweredQuestions,
  questionSuccessorCandidates,
  type LostAnswerSeed,
} from './questions/rights.js';

const quote = (text: string, max = 80) =>
  `“${text.length > max ? `${text.slice(0, max - 1)}…` : text}”`;

const questionView = (q: QuestionRow) => ({
  id: q.id,
  text: q.text,
  asked_at: q.created_at,
  answer: q.answer,
  answered_at: q.answered_at,
  ...choiceField(q.answer_choice),
});

/**
 * Decision 47: what the owner's answer stores. A picked option is stored both
 * as a choice and as readable text, so text-only clients see it too.
 */
function resolveAnswer(
  q: QuestionRow,
  input: { text?: string | undefined; option?: string | undefined; note?: string | undefined },
): { answer: string; choice: QuestionChoice | null } {
  if ((input.text === undefined) === (input.option === undefined)) {
    throw new ToolError('validation', 'Pick one of the options or write an answer.', {
      details: { fields: { text: 'pass text or option (one of the two)' } },
    });
  }
  if (input.text !== undefined) {
    if (input.note !== undefined) {
      throw new ToolError('validation', 'A note goes with a picked option. Put it in the answer.', {
        details: { fields: { note: 'only with option' } },
      });
    }
    return { answer: input.text, choice: null };
  }
  const options = parseQuestionForm(q.form)?.options ?? [];
  const picked = options.find((o) => o.label === input.option);
  if (!picked) {
    throw new ToolError(
      'validation',
      options.length > 0
        ? `“${input.option}” isn't one of this question's options. Reload and pick again.`
        : 'This question has no options. Write an answer instead.',
      { details: { fields: { option: 'not an option of this question' } } },
    );
  }
  const choice: QuestionChoice = {
    option: picked.label,
    recommended: picked.recommended === true,
    note: input.note ?? null,
  };
  return { answer: formatChoice(choice), choice };
}

export function createMessagesService(deps: ServiceDeps): MessagesService {
  return {
    listQuestionSuccessors(r, questionId, sessions) {
      if (r.actor.kind !== 'owner') {
        throw new ToolError('forbidden', 'Only the owner can read successor candidates.');
      }
      return questionSuccessorCandidates(
        r.db,
        questionId,
        sessions,
        r.now,
        deps.config.liveWindowMs,
      );
    },
    resolveQuestionSuccessor(r, questionId, handle, sessions) {
      if (r.actor.kind !== 'owner') {
        throw new ToolError('forbidden', 'Only the owner can choose a successor.');
      }
      const view = questionSuccessorCandidates(
        r.db,
        questionId,
        sessions,
        r.now,
        deps.config.liveWindowMs,
      );
      const candidate = view.candidates.find((c) => c.handle === handle);
      const session =
        candidate &&
        sessions.find(
          (s) =>
            s.stream_open &&
            s.client === candidate.client &&
            successorHandle(questionId, s.session_id) === handle,
        );
      if (!session || view.status !== 'lost') {
        throw new ToolError(
          'conflict',
          view.status === 'asker_live'
            ? 'The asking session is available again. Let it read the answer.'
            : view.status === 'delivered'
              ? 'The answer was already delivered.'
              : 'That candidate is no longer available. Refresh the list and choose a live session.',
        );
      }
      return { session_id: session.session_id, client: session.client };
    },
    reviewQuestionSuccessor(w, input) {
      if (w.actor.kind !== 'owner') {
        throw new ToolError(
          'forbidden',
          'Only the owner can review a successor for a lost question session.',
        );
      }
      const q = w.get('questions', input.question_id) as QuestionRow | undefined;
      if (!q) throw new ToolError('not_found', 'No question with that ID. Reload the item.');
      if (q.run_id || !q.asking_session_id || !q.asking_client) {
        throw new ToolError(
          'validation',
          'Only a session-bound no-claim question can name a successor.',
        );
      }
      if (q.withdrawn_at || q.read_by_agent_at || !q.answered_at) {
        throw new ToolError(
          'conflict',
          'This question is unanswered, withdrawn, or its answer was already delivered.',
        );
      }
      if (input.session_id === q.asking_session_id || input.isSessionActive(q.asking_session_id)) {
        throw new ToolError(
          'conflict',
          'The asking MCP session is still available. Let it read the answer.',
        );
      }
      if (
        q.successor_session_id &&
        q.successor_client &&
        input.isSessionActive(q.successor_session_id) &&
        stillRelatedSession(w.db, q.item_id, q.successor_session_id, q.successor_client)
      ) {
        throw new ToolError(
          'conflict',
          'The reviewed successor session is still available. Let it read the answer.',
        );
      }
      const item = requireItem(w.db, q.item_id);
      const inverse = w.update('questions', q.id, {
        successor_session_id: input.session_id,
        successor_client: input.client,
        successor_reviewed_at: w.now,
      });
      w.event({
        type: 'question.successor_reviewed',
        summary: 'You reviewed a successor for a lost no-claim question session.',
        item_id: item.id,
        project_key: item.project_key,
        data: { question_id: q.id, successor_client: input.client },
        objects: [{ kind: 'question', id: q.id }],
        inverse: [inverse],
      });
      return { question_id: q.id, successor_client: input.client, reviewed_at: w.now };
    },
    askOwner(w, input) {
      const named = assertCallerRun(w.db, w.actor, w.now);
      const item = requireItem(w.db, input.id);
      const epicId = item.type === 'Epic' ? item.id : item.epic_id;
      const epic = epicId ? requireItem(w.db, epicId) : null;
      const duringBuild = epic?.status === 'progress';
      if (input.mid_epic_cause && !duringBuild)
        throw new ToolError(
          'validation',
          'mid_epic_cause applies only while the epic is In progress.',
        );
      const midEpicCause = duringBuild ? (input.mid_epic_cause ?? 'planning_gap') : null;
      const lead = !named && w.actor.kind === 'agent' ? activeLead(w.db, item.id) : undefined;
      const askingRun = named ?? lead;
      const runId = askingRun?.id ?? null;
      const askingSessionId = w.actor.kind === 'agent' ? w.actor.session_id : null;
      const planningForm = input.form
        ? preparePlanningForm(w, deps.config.paths.docs, item.id, input.form)
        : undefined;
      const parsedProposal =
        input.proposed_grant !== undefined
          ? proposedQuestionGrantSchema.safeParse(input.proposed_grant)
          : null;
      if (parsedProposal && !parsedProposal.success) {
        throw new ToolError(
          'validation',
          parsedProposal.error.issues.some((issue) => issue.path.join('.') === 'grant.role')
            ? GRANT_ROLE_MESSAGE
            : 'The proposed typed grant has invalid or missing fields.',
        );
      }
      const proposedGrant = parsedProposal?.data;
      if (planningForm && proposedGrant) {
        throw new ToolError('validation', 'A planning form cannot also propose an action grant.');
      }
      if (planningForm) {
        const accept =
          planningForm.kind === 'confirm_outcomes' ? 'Confirm outcomes' : 'Approve planning set';
        if (
          input.options.length !== 2 ||
          input.options[0]?.label !== accept ||
          input.options[1]?.label !== 'Request changes'
        )
          throw new ToolError(
            'validation',
            `Use the ${accept} and Request changes options for this owner form.`,
          );
      }
      if (proposedGrant) {
        const proposed = proposedGrant;
        if (
          input.gap.kind !== 'action' ||
          !input.options.some((option) => option.label === proposed.approve_option) ||
          proposed.grant.project !== item.project_key ||
          proposed.grant.operation !== input.gap.operation ||
          proposed.grant.target !== input.gap.target ||
          proposed.grant.environment !== input.gap.environment ||
          proposed.grant.role !== input.gap.role ||
          proposed.grant.scope.kind !== 'item' ||
          proposed.grant.scope.id !== item.id ||
          proposed.grant.descendants.length !== 0 ||
          proposed.grant.supersedes_id != null ||
          proposed.grant.max_uses !== 1 ||
          Date.parse(proposed.grant.expires_at) <= Date.parse(w.now) ||
          Date.parse(proposed.grant.expires_at) > Date.parse(w.now) + 30 * 86_400_000
        ) {
          throw new ToolError(
            'validation',
            'A proposed grant needs a matching action gap and approval option, and must cover only this item for one use within 30 days.',
          );
        }
      }
      const grantVersions =
        input.gap.kind === 'action'
          ? applicableGrants({ db: w.db, actor: w.actor, now: w.now }, item.id)
              .map((grant) => `${grant.id}:${grant.version}`)
              .sort()
          : null;
      if (input.gap.kind === 'action') {
        const evaluated = evaluateGrant(
          { db: w.db, actor: w.actor, now: w.now },
          {
            item_id: item.id,
            operation: input.gap.operation,
            target: input.gap.target,
            environment: input.gap.environment,
            role: input.gap.role,
          },
        );
        if (evaluated.kind === 'covered') {
          const unresolved = w.db.sqlite
            .prepare(
              'SELECT id FROM questions WHERE item_id = ? AND withdrawn_at IS NULL AND (answered_at IS NULL OR read_by_agent_at IS NULL) LIMIT 1',
            )
            .get(item.id) as { id: string } | undefined;
          if (unresolved) {
            throw new ToolError(
              'conflict',
              'An earlier owner question or answer is unresolved. Deliver or withdraw it before acting on a grant.',
            );
          }
          return { covered: { grant_id: evaluated.grant.id, version: evaluated.grant.version } };
        }
        if (evaluated.kind === 'hold_unknown') {
          throw new ToolError(
            'conflict',
            `Cannot ask for approval while authority is unknown: ${evaluated.reason}`,
          );
        }
        if (input.gap.uncovered_field !== evaluated.field) {
          throw new ToolError(
            'validation',
            `Current uncovered field is ${evaluated.field}; refresh the grant evaluation.`,
          );
        }
      }
      const open = w.db.sqlite
        .prepare(
          'SELECT * FROM questions WHERE item_id = ? AND answered_at IS NULL AND withdrawn_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1',
        )
        .get(item.id) as QuestionRow | undefined;
      if (open) {
        const oldForm = open.form
          ? (JSON.parse(open.form) as {
              gap?: typeof input.gap;
              proposed_grant?: typeof proposedGrant;
              grant_versions?: string[];
            })
          : null;
        const oldGap = oldForm?.gap;
        const currentAction = input.gap.kind === 'action' ? input.gap : null;
        const sameAction =
          !!currentAction &&
          oldGap?.kind === 'action' &&
          oldGap.operation === currentAction.operation &&
          oldGap.target === currentAction.target &&
          oldGap.environment === currentAction.environment &&
          oldGap.role === currentAction.role &&
          oldGap.uncovered_field === currentAction.uncovered_field &&
          JSON.stringify(oldForm?.proposed_grant) === JSON.stringify(proposedGrant) &&
          JSON.stringify(oldForm?.grant_versions) === JSON.stringify(grantVersions);
        const sameNonAction =
          input.gap.kind === 'non_action' &&
          open.text === input.question &&
          JSON.stringify(oldGap) === JSON.stringify(input.gap) &&
          JSON.stringify((oldForm as { form?: unknown } | null)?.form) ===
            JSON.stringify(planningForm);
        if (
          open.run_id === runId &&
          (runId !== null ||
            (open.asking_session_id === askingSessionId &&
              open.asking_client === w.actor.client)) &&
          (sameAction || sameNonAction)
        ) {
          return { question_id: open.id };
        }
        throw new ToolError(
          'validation',
          `${item.id} already has an open question: ${quote(open.text)}. Wait for the answer in get_item (open_question), or if it is out of date, retract it with withdraw_decision (question_id, reason).`,
          { details: { question_id: open.id } },
        );
      }
      // An answer the agent hasn't read yet would never be delivered once a newer question
      // takes its place in get_item, so it must be read first (gate review of B13).
      const unread = w.db.sqlite
        .prepare(
          'SELECT id FROM questions WHERE item_id = ? AND answered_at IS NOT NULL AND read_by_agent_at IS NULL ORDER BY created_at DESC LIMIT 1',
        )
        .get(item.id) as { id: string } | undefined;
      if (unread) {
        throw new ToolError(
          'validation',
          `${item.id} has an answer you haven't read. Call get_item first.`,
          { details: { question_id: unread.id } },
        );
      }
      const settled = planningForm ? null : settledQuestion(w.db, deps, item, input.question);
      if (settled) return { settled };
      // Reads and grant checks can resolve a call without storing a question.
      // A stored question needs either the authenticated run or the exact
      // server-issued session of an unclaimed Planning/onboarding agent.
      if (
        !askingSessionId ||
        (askingRun &&
          (askingRun.item_id !== item.id ||
            askingRun.client !== w.actor.client ||
            askingRun.session_id !== askingSessionId))
      ) {
        throw new ToolError(
          'validation',
          'Ask from your authenticated run on this item, or an exact MCP session before claiming, so the owner answer can be delivered.',
        );
      }
      const boundRunId = askingRun?.id ?? null;
      const id = newId('q', ms(w.now));
      const who = callerName(w.db, w.actor);
      const form: QuestionForm & { gap: typeof input.gap; grant_versions: string[] | null } = {
        context: input.context,
        why_it_matters: input.why_it_matters,
        options: input.options.map(({ label, description, consequences, recommended }) => ({
          label,
          description,
          consequences,
          ...(recommended ? { recommended: true } : {}),
        })),
        recommendation_reason: input.recommendation_reason,
        details: input.details ?? null,
        gap: input.gap,
        ...(proposedGrant ? { proposed_grant: proposedGrant } : {}),
        grant_versions: grantVersions,
        ...(planningForm ? { form: planningForm } : {}),
      };
      const questionInverse = w.insert('questions', {
        id,
        item_id: item.id,
        run_id: boundRunId,
        asking_session_id: boundRunId ? null : askingSessionId,
        asking_client: boundRunId ? null : w.actor.client,
        text: input.question,
        asked_by: who,
        answer: null,
        answered_at: null,
        read_by_agent_at: null,
        form: JSON.stringify(form),
        answer_choice: null,
        mid_epic_cause: midEpicCause,
      });
      const planningInverse = planningForm
        ? recordPlanningQuestion(w, item.id, id, planningForm)
        : null;
      const run = boundRunId
        ? (w.get('runs', boundRunId) as { state: string } | undefined)
        : undefined;
      if (boundRunId && run?.state === 'open')
        w.update('runs', boundRunId, { state: 'needs_input' });
      w.event({
        type: 'question.asked',
        summary: `${who} asks: ${quote(input.question, 200)}`,
        item_id: item.id,
        project_key: item.project_key,
        data: {
          question_id: id,
          run_id: boundRunId,
          ...(midEpicCause ? { mid_epic_cause: midEpicCause } : {}),
        },
        inverse: planningInverse ? [questionInverse, planningInverse] : undefined,
        objects: [
          { kind: 'question', id },
          ...(boundRunId ? [{ kind: 'run' as const, id: boundRunId }] : []),
        ],
      });
      return { question_id: id };
    },

    answer(w, input) {
      const item = requireItem(w.db, input.id);
      const q = w.get('questions', input.question_id) as QuestionRow | undefined;
      if (!q || q.item_id !== item.id) {
        throw new ToolError(
          'not_found',
          `No question ${input.question_id} on ${item.id}. Reload the item to see its question.`,
        );
      }
      if (q.withdrawn_at !== null) {
        throw new ToolError(
          'conflict',
          `This question was withdrawn: ${quote(q.withdrawn_reason ?? '', 200)} It no longer needs an answer.`,
          { current: questionView(q) },
        );
      }
      if (q.answered_at !== null) {
        throw new ToolError(
          'conflict',
          `You already answered this question: ${quote(q.answer ?? '')}. Leave a note to add to it.`,
          { current: questionView(q) },
        );
      }
      const { answer, choice } = resolveAnswer(q, input);
      const questionForm = parseQuestionForm(q.form);
      const proposal = questionForm?.proposed_grant;
      const approving = proposal && choice?.option === proposal.approve_option;
      if ((approving && !input.grant) || (!approving && input.grant)) {
        throw new ToolError(
          'validation',
          approving
            ? 'Approval omitted the typed grant; reload this page, review the grant fields, and send the answer again.'
            : 'Only the proposed approval option can confirm a typed grant.',
        );
      }
      const inverse = saved(w, q, {
        answer,
        answer_choice: choice ? JSON.stringify(choice) : null,
        answered_at: w.now,
      });
      const approvalInverses = onPlanningAnswer(
        w,
        deps,
        item.id,
        q.id,
        parseQuestionForm(q.form)?.form,
        choice,
      );
      const answerSeq = w.event({
        type: 'question.answered',
        summary: `You answered ${q.asked_by}'s question.`,
        item_id: item.id,
        project_key: item.project_key,
        data: { question_id: q.id, run_id: q.run_id },
        objects: [{ kind: 'question', id: q.id }],
        inverse: [inverse, ...approvalInverses],
      });
      if (approving && input.grant) {
        confirmGrant(w, {
          ...input.grant,
          source_event_seq: answerSeq,
          source_version: 1,
          source_ref: q.id,
          source_kind: 'answer',
        });
      }
      const scopeDecision = questionForm?.scope_decision;
      if (scopeDecision)
        onScopeAnswer(
          w,
          deps,
          item.id,
          q.id,
          scopeDecision.ticket_id,
          choice?.option ?? null,
          choice?.note ?? null,
          answerSeq,
        );
      const askingRun = q.run_id ? getRun(w.db, q.run_id) : undefined;
      const coordinator = recordedCoordinator(askingRun);
      if (coordinator) {
        const relayId = newId('qrl', ms(w.now));
        const relayInverse = w.insert('question_relays', {
          id: relayId,
          question_id: q.id,
          coordinator: coordinator.name,
          state: 'pending',
          attempt_count: 0,
          acknowledged_at: null,
        });
        const withRelay = w.update('questions', q.id, { relay_id: relayId });
        w.event({
          type: 'question.relayed',
          summary: `Answer relay ${relayId} for asking run ${q.run_id} ready for named coordinator ${coordinator.name}`,
          item_id: item.id,
          project_key: item.project_key,
          data: {
            question_id: q.id,
            relay_id: relayId,
            coordinator: coordinator.name,
            run_id: q.run_id,
          },
          objects: [{ kind: 'question', id: q.id }],
          inverse: [relayInverse, withRelay],
        });
      }
      // Decision 58: "Approve with these gaps" on Docket's question approves them.
      onGapsAnswer(w, deps, item.id, parseQuestionForm(q.form), choice);
      if (item.type === 'Epic' && deps.config.engineWrites.includes('build'))
        openPendingScopeQuestion(w, item.id);
      return questionView(w.require('questions', q.id) as unknown as QuestionRow);
    },

    withdraw(w, input) {
      const q = w.get('questions', input.question_id) as QuestionRow | undefined;
      if (!q) {
        throw new ToolError(
          'not_found',
          `No question ${input.question_id}. Use the ID in get_item.`,
        );
      }
      const item = requireItem(w.db, q.item_id);
      if (w.actor.kind !== 'owner') assertCallerRun(w.db, w.actor, w.now);
      const internal = findInternalRef(input.reason);
      if (internal) {
        throw new ToolError(
          'validation',
          `reason contains "${internal}". The owner reads it: say it in everyday words.`,
          { details: { fields: { reason: 'plain words, no IDs, hashes, paths or links' } } },
        );
      }
      if (q.withdrawn_at !== null) {
        throw new ToolError('conflict', `This question was already withdrawn.`, {
          current: questionView(q),
        });
      }
      const closingAnswered = q.answered_at !== null;
      const reason =
        input.reason.trim() ||
        (!closingAnswered && w.actor.kind === 'owner'
          ? 'Dismissed by the owner as an older question.'
          : '');
      if (!reason) {
        throw new ToolError('validation', 'Give a reason to mark this answered question moot.');
      }
      if (closingAnswered && q.read_by_agent_at !== null) {
        throw new ToolError(
          'conflict',
          'The answer was already delivered. Leave its history in place.',
          { current: questionView(q) },
        );
      }
      if (closingAnswered && activeLead(w.db, item.id)) {
        throw new ToolError(
          'conflict',
          'This question was already answered and its lead can receive it. Release the lead before closing a moot answer.',
          { current: questionView(q) },
        );
      }
      const run = q.run_id ? getRun(w.db, q.run_id) : undefined;
      const ownerDismiss =
        w.actor.kind === 'owner' &&
        (closingAnswered || (!!run && !['open', 'needs_input', 'parked'].includes(run.state)));
      const asker =
        !closingAnswered &&
        w.actor.kind === 'agent' &&
        !!run &&
        w.actor.run_id === run.id &&
        w.actor.client === run.client;
      const name = input.coordinator;
      const coordinator =
        w.actor.kind === 'agent' &&
        name !== undefined &&
        (run
          ? namesCoordinator(w.db, item.project_key, run, name)
          : projectCoordinators(w.db, item.project_key).includes(name));
      if (!asker && !coordinator && !ownerDismiss) {
        throw new ToolError(
          'forbidden',
          closingAnswered
            ? 'Only the owner or a named coordinator can close an answered question with no lead.'
            : 'Only the run that asked this question or its coordinator can withdraw an active question. The owner can dismiss a question after its run ends.',
          { details: { question_id: q.id } },
        );
      }
      const who = ownerDismiss
        ? 'owner'
        : asker
          ? callerName(w.db, w.actor)
          : `${name!} (coordinator)`;
      const questionInverse = w.update('questions', q.id, {
        withdrawn_at: w.now,
        withdrawn_by: who,
        withdrawn_reason: reason,
        form: scopeWithdrawalForm(w, q.form),
      });
      const runInverse =
        run?.state === 'needs_input' ? w.update('runs', run.id, { state: 'open' }) : null;
      w.event({
        type: 'question.withdrawn',
        summary: closingAnswered
          ? `${who} marked an answered question moot: ${quote(q.text, 200)} Reason: ${reason}`
          : `${who} withdrew a question: ${quote(q.text, 200)} Reason: ${reason}`,
        item_id: item.id,
        project_key: item.project_key,
        data: {
          question_id: q.id,
          run_id: q.run_id,
          withdrawn_by: who,
          reason,
          moot: closingAnswered,
        },
        objects: [
          { kind: 'question', id: q.id },
          ...(run ? [{ kind: 'run' as const, id: run.id }] : []),
        ],
        inverse: runInverse ? [questionInverse, runInverse] : [questionInverse],
      });
      if (!closingAnswered && item.type === 'Epic' && deps.config.engineWrites.includes('build'))
        openPendingScopeQuestion(w, item.id);
      return { id: q.id, text: q.text, withdrawn_at: w.now };
    },

    addOwnerNote(w, input) {
      const item = requireItem(w.db, input.id);
      const id = newId('note', ms(w.now));
      const inverse = w.insert('owner_notes', { id, item_id: item.id, text: input.text });
      w.event({
        type: 'owner_note.added',
        summary: `You left a note: ${input.text}`,
        item_id: item.id,
        project_key: item.project_key,
        data: { note_id: id, text: input.text },
        inverse: [inverse],
      });
      return { id, text: input.text, at: w.now };
    },

    markDelivered(r, receipt) {
      const sql = r.db.sqlite;
      sql.transaction(() => {
        const note = sql.prepare(
          'UPDATE owner_notes SET read_by_agent_at = ? WHERE id = ? AND item_id = ? AND read_by_agent_at IS NULL',
        );
        for (const id of receipt.owner_note_ids) note.run(r.now, id, receipt.item_id);
        if (receipt.question_id) {
          const q = sql
            .prepare(
              `SELECT id, run_id, asked_by, asking_session_id, asking_client,
                      successor_session_id, successor_client, successor_reviewed_at
               FROM questions WHERE id = ? AND item_id = ? AND answered_at IS NOT NULL
               AND read_by_agent_at IS NULL AND withdrawn_at IS NULL`,
            )
            .get(receipt.question_id, receipt.item_id) as QuestionRow | undefined;
          if (q) {
            if (
              !canDeliverAnswer(
                r.db,
                r.actor,
                { ...q, item_id: receipt.item_id },
                receipt.coordinator_dispatch_id,
                r.now,
                q.asking_session_id ? deps.liveSession?.(q.asking_session_id) : undefined,
                deps.config.liveWindowMs,
              )
            )
              return;
            sql.prepare('UPDATE questions SET read_by_agent_at = ? WHERE id = ?').run(r.now, q.id);
            if (q.run_id) {
              sql
                .prepare(
                  "UPDATE runs SET state = 'open', updated_at = ? WHERE id = ? AND state = 'needs_input'",
                )
                .run(r.now, q.run_id);
            }
          }
        }
      })();
    },

    acknowledgeRelay(w, input) {
      if (w.actor.kind !== 'agent' || w.actor.label !== input.coordinator) {
        throw new ToolError('forbidden', 'Only the named coordinator can acknowledge this relay.');
      }
      const relay = w.db.sqlite
        .prepare('SELECT * FROM question_relays WHERE question_id = ? AND coordinator = ?')
        .get(input.question_id, input.coordinator) as
        | { id: string; state: string; acknowledged_at: string | null; attempt_count: number }
        | undefined;
      if (!relay || relay.state === 'withdrawn')
        throw new ToolError('not_found', 'No active relay for this coordinator.');
      const q = w.db.sqlite
        .prepare('SELECT item_id, run_id FROM questions WHERE id = ?')
        .get(input.question_id) as { item_id: string; run_id: string | null } | undefined;
      if (!q) throw new ToolError('not_found', 'Question no longer exists.');
      const item = requireItem(w.db, q.item_id);
      const askingRun = q.run_id ? getRun(w.db, q.run_id) : undefined;
      const coordinator = recordedCoordinator(askingRun);
      if (
        coordinator?.name !== input.coordinator ||
        coordinator.dispatch_id !== input.dispatch_id ||
        !w.actor.session_id ||
        coordinator.session_id !== w.actor.session_id
      ) {
        throw new ToolError(
          'forbidden',
          'This name is not a registered coordinator for the question.',
        );
      }
      if (relay.acknowledged_at)
        return {
          question_id: input.question_id,
          coordinator: input.coordinator,
          acknowledged_at: relay.acknowledged_at,
        };
      if (relay.attempt_count === 0)
        throw new ToolError('conflict', 'No delivery attempt has been recorded for this relay.');
      w.update('question_relays', relay.id, { state: 'acknowledged', acknowledged_at: w.now });
      w.event({
        type: 'question.relay_acknowledged',
        summary: `${input.coordinator} acknowledged the answer relay`,
        item_id: item.id,
        project_key: item.project_key,
        data: {
          question_id: input.question_id,
          relay_id: relay.id,
          coordinator: input.coordinator,
        },
        objects: [{ kind: 'question', id: input.question_id }],
      });
      return {
        question_id: input.question_id,
        coordinator: input.coordinator,
        acknowledged_at: w.now,
      };
    },

    recordRelayAttempt(w, input) {
      if (w.actor.kind !== 'agent' || w.actor.client !== 'docket-relay') {
        throw new ToolError('forbidden', 'Only the Docket relay client records delivery attempts.');
      }
      const relay = w.db.sqlite
        .prepare('SELECT * FROM question_relays WHERE id = ?')
        .get(input.relay_id) as
        | {
            id: string;
            question_id: string;
            coordinator: string;
            state: 'pending' | 'acknowledged' | 'withdrawn';
            attempt_count: number;
          }
        | undefined;
      if (!relay || relay.state === 'withdrawn')
        throw new ToolError('not_found', 'No active answer relay.');
      const q = w.db.sqlite
        .prepare('SELECT item_id, run_id, answered_at, withdrawn_at FROM questions WHERE id = ?')
        .get(relay.question_id) as
        | {
            item_id: string;
            run_id: string | null;
            answered_at: string | null;
            withdrawn_at: string | null;
          }
        | undefined;
      const run = q?.run_id ? getRun(w.db, q.run_id) : undefined;
      const orchestrator = recordedCoordinator(run);
      if (
        !q?.answered_at ||
        q.withdrawn_at ||
        orchestrator?.name !== relay.coordinator ||
        orchestrator.dispatch_id !== input.dispatch_id
      ) {
        throw new ToolError('conflict', 'Relay target or answered question is no longer current.');
      }
      const seen = w.db.sqlite
        .prepare(
          "SELECT 1 FROM events WHERE type = 'question.relay_attempted' AND json_extract(data, '$.relay_id') = ? AND json_extract(data, '$.attempt_key') = ? LIMIT 1",
        )
        .get(relay.id, input.attempt_key);
      if (seen || relay.state === 'acknowledged') {
        return { relay_id: relay.id, attempt_count: relay.attempt_count, state: relay.state };
      }
      const next = relay.attempt_count + 1;
      w.update('question_relays', relay.id, { attempt_count: next });
      w.event({
        type: 'question.relay_attempted',
        summary: 'Attempted a bounded answer relay',
        item_id: q.item_id,
        project_key: requireItem(w.db, q.item_id).project_key,
        data: { relay_id: relay.id, attempt_key: input.attempt_key, attempt_count: next },
        objects: [{ kind: 'question', id: relay.question_id }],
      });
      return { relay_id: relay.id, attempt_count: next, state: relay.state };
    },
  };
}
