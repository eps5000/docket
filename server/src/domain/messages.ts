/**
 * Questions and owner notes (BUILD_SPEC §5.7): the `messages` service.
 *
 * DKT-665: this file says when something happens to a question; `questions/`
 * decides what (§5.78): who may read or withdraw it (`rights`), what a new one
 * needs (`rules`), saving an answer (`answers`), the run and the relay
 * (`delivery`), the decision (`records`) and a discussion (`discuss`).
 *
 * US6 (T120):
 * - `ask_owner` creates one open question per decision and puts
 *   the asking run in `needs_input` when its answer is needed now: the run the call names, else the
 *   caller's own open lead on the item. A run that has ended gets
 *   `conflict`. An unread answer never blocks another question; get_item
 *   includes every ready answer and every open question in one read.
 * - The owner answers (`question.answered`, undoable) and leaves notes
 *   (`owner_note.added`, undoable). The last needed answer ends the run's
 *   owner wait before the agent reads it (DKT-650).
 *
 * Decision 48 (B61): `withdraw` retracts an unanswered question, for the run
 * that asked it, its recorded coordinator or a registered one, and, once that
 * run has ended, for the item's current lead (DKT-565). It needs a plain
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
  type QuestionForm,
  proposedQuestionGrantSchema,
} from '@docket/shared';
import type { GithubPrRecord } from '@docket/shared';
import { dispatchesService } from './dispatches.js';
import { claimedRunSql } from './requested-workers.js';
import type { WriteContext } from './write.js';
import type { MessagesService, ServiceDeps } from './contracts.js';
import { newId } from './ids.js';
import { evaluateGrant } from './owner-grants.js';
import { activeLead, assertCallerRun, callerName, ms, requireItem } from './model.js';
import { questionView, quote, save } from './questions/answers.js';
import {
  acknowledgeRelay,
  asked,
  give,
  recordRelayAttempt,
  recordRelayDiscard,
} from './questions/delivery.js';
import { end, markTold } from './questions/discuss.js';
import {
  callingRun,
  mayRead,
  mayWithdraw,
  questionSuccessorCandidates,
  stillRelatedSession,
  successorHandle,
  withdrawnBy,
} from './questions/rights.js';
import { PERMISSION_HELD } from './questions/permission.js';
import {
  acceptQuestion,
  assertAnswerVersion,
  grantVersions,
  askGroup as groupOfAsk,
  holdsPermission,
  replaced,
} from './questions/rules.js';
import type { StoredQuestion } from './questions/state.js';
import { storeQuestion } from './questions/store.js';
import { parseQuestionForm } from './question-form.js';
import { withdrawQuestion } from './questions/withdraw.js';
import { preparePlanningForm, recordPlanningQuestion } from './workflow/planning-approval.js';
import { openPendingScopeQuestion, scopeWithdrawalForm } from './workflow/scope.js';

export {
  canDeliverAnswer,
  lostAnsweredQuestions,
  questionSuccessorCandidates,
  type LostAnswerSeed,
} from './questions/rights.js';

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
      const q = w.get('questions', input.question_id) as StoredQuestion | undefined;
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
      const askingSessionId = w.actor.kind === 'agent' ? w.actor.session_id : null;
      // Only a permission question has a gap. The old plain form is ignored here, so
      // nothing after this can take it for one (DKT-647).
      const gap = input.gap?.kind === 'action' ? input.gap : undefined;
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
          !gap ||
          !input.options.some((option) => option.label === proposed.approve_option) ||
          proposed.grant.project !== item.project_key ||
          proposed.grant.operation !== gap.operation ||
          proposed.grant.target !== gap.target ||
          proposed.grant.environment !== gap.environment ||
          proposed.grant.role !== gap.role ||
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
      if (gap) {
        const evaluated = evaluateGrant(
          { db: w.db, actor: w.actor, now: w.now },
          {
            item_id: item.id,
            operation: gap.operation,
            target: gap.target,
            environment: gap.environment,
            role: gap.role,
          },
        );
        if (evaluated.kind === 'covered') {
          if (holdsPermission(w, deps, item.id)) {
            throw new ToolError('conflict', PERMISSION_HELD);
          }
          return { covered: { grant_id: evaluated.grant.id, version: evaluated.grant.version } };
        }
        if (evaluated.kind === 'hold_unknown') {
          throw new ToolError(
            'conflict',
            `Cannot ask for approval while authority is unknown: ${evaluated.reason}`,
          );
        }
        if (gap.uncovered_field !== evaluated.field) {
          throw new ToolError(
            'validation',
            `Current uncovered field is ${evaluated.field}; refresh the grant evaluation.`,
          );
        }
      }
      const accepted = acceptQuestion(w, deps, {
        item,
        ask: { ...input, gap, form: planningForm, proposed_grant: proposedGrant },
        by: { run: askingRun ?? null },
      });
      if (accepted.kind === 'existing') return { question_id: accepted.question.id };
      if (accepted.kind === 'settled') return { settled: accepted.settled };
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
      const form: QuestionForm & { grant_versions: string[] | null } = {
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
        ...(gap ? { gap } : {}),
        ...(proposedGrant ? { proposed_grant: proposedGrant } : {}),
        grant_versions: grantVersions(w, item.id, gap),
        ...(planningForm ? { form: planningForm } : {}),
      };
      const questionInverse = storeQuestion(w, 'agent', {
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
        ...accepted.fields,
      });
      const old = accepted.replace;
      const agreed = JSON.parse(accepted.fields.agreed ?? '[]') as string[];
      const inverses = [
        ...(old
          ? [
              ...replaced(w, deps, old, id),
              ...end(w, { kind: 'question', id: old.id }, { kind: 'replaced', by: id, agreed }),
            ]
          : []),
        ...(planningForm ? [recordPlanningQuestion(w, item.id, id, planningForm)] : []),
        ...asked(w, deps, w.require('questions', id) as StoredQuestion),
      ];
      const askGroup = groupOfAsk(w, deps);
      w.event({
        type: 'question.asked',
        summary: `${who} asks: ${quote(input.question, 200)}`,
        item_id: item.id,
        project_key: item.project_key,
        data: {
          question_id: id,
          run_id: boundRunId,
          ...(midEpicCause ? { mid_epic_cause: midEpicCause } : {}),
          // DKT-660: questions asked in one chat turn are asked together.
          // Only this stored group joins them on one card.
          ...(askGroup ? { ask_group: askGroup } : {}),
        },
        inverse: inverses.length > 0 ? [questionInverse, ...inverses] : undefined,
        objects: [
          { kind: 'question', id },
          ...(boundRunId ? [{ kind: 'run' as const, id: boundRunId }] : []),
        ],
      });
      return { question_id: id };
    },

    answer(w, input) {
      const item = requireItem(w.db, input.id);
      const q = w.get('questions', input.question_id) as StoredQuestion | undefined;
      if (!q || q.item_id !== item.id) {
        throw new ToolError(
          'not_found',
          `No question ${input.question_id} on ${item.id}. Reload the item to see its question.`,
        );
      }
      // The page names the version it read: an older one, or none, is refused (DKT-656).
      assertAnswerVersion(deps, q, input.expected_version);
      // A change goes through the questions window, with the version read (DKT-668).
      if (q.answered_at !== null) {
        throw new ToolError(
          'conflict',
          `You already answered this question: ${quote(q.answer ?? '')}. Leave a note to add to it.`,
          { current: questionView(q) },
        );
      }
      const { text, option, note, grant } = input;
      return questionView(save(w, deps, q, { text, option, note, grant }, q.revision).question);
    },

    withdraw(w, input) {
      const q = w.get('questions', input.question_id) as StoredQuestion | undefined;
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
      const caller = { run: callingRun(w), coordinator: input.coordinator };
      if (!mayWithdraw(w, deps, caller, q)) {
        throw new ToolError(
          'forbidden',
          closingAnswered
            ? 'Only the owner or a named coordinator can close an answered question with no lead.'
            : 'Only the run that asked this question or its coordinator can withdraw an active question. After that run ends, the owner can dismiss it, and so can the item’s current lead unless Docket itself asked it.',
          { details: { question_id: q.id } },
        );
      }
      const who = withdrawnBy(w, caller, q);
      withdrawQuestion(w, deps, q, {
        by: who,
        reason,
        form: scopeWithdrawalForm(w, q.form),
        summary: closingAnswered
          ? `${who} marked an answered question moot: ${quote(q.text, 200)} Reason: ${reason}`
          : `${who} withdrew a question: ${quote(q.text, 200)} Reason: ${reason}`,
        data: { run_id: q.run_id, moot: closingAnswered },
      });
      // The withdrawn_at guard above and the write transaction make this
      // one note per withdrawal, including when the caller retries.
      if (!closingAnswered && item.type === 'Epic') {
        const scope = parseQuestionForm(q.form)?.scope_decision;
        if (scope) {
          const action = w.actor.kind === 'owner' ? 'dismissed by the owner' : 'withdrawn';
          const text = `The scope question for ${scope.ticket_id} was ${action}. Ask a verifier to check scope again. Reason: ${reason}`;
          w.event({
            type: 'producer_note.added',
            item_id: scope.ticket_id,
            project_key: item.project_key,
            summary: text,
            data: { text, to: 'producer', question_id: q.id },
          });
        }
      }
      if (!closingAnswered && item.type === 'Epic' && deps.config.engineWrites.includes('build'))
        openPendingScopeQuestion(w, item.id, deps.config);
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
        const caller = { run: callingRun(r), dispatch_id: receipt.coordinator_dispatch_id };
        const unread = sql.prepare(
          `SELECT * FROM questions WHERE id = ? AND item_id = ? AND answered_at IS NOT NULL
           AND read_by_agent_at IS NULL AND withdrawn_at IS NULL`,
        );
        const answers = receipt.question_ids.flatMap((id) => {
          const q = unread.get(id, receipt.item_id) as StoredQuestion | undefined;
          return q && mayRead(r, deps, caller, q) ? [{ question_id: q.id }] : [];
        });
        if (answers.length > 0) give(r, deps, answers, caller);
        // DKT-608: a read that showed a discussion told its agent.
        if (receipt.discussion_ids?.length) markTold(r, deps, receipt.discussion_ids, caller);
      })();
    },

    acknowledgeRelay: (w, input) => acknowledgeRelay(w, deps, input),
    recordRelayAttempt: (w, input) => recordRelayAttempt(w, deps, input),
    recordRelayDiscard: (w, input) => recordRelayDiscard(w, deps, input),
  };
}

/** A ticket note is also the durable receipt if a collector loses and rediscovers a fact. */
export function alertPrFailure(
  w: WriteContext,
  itemId: string,
  pr: GithubPrRecord,
  kind: 'checks' | 'queue' | 'push' | 'cancelled',
  factId?: string,
) {
  const key = JSON.stringify([
    pr.repo,
    pr.number,
    kind === 'push' ? 'queue' : kind,
    factId ?? pr.head_sha,
  ]);
  if (
    w.db.sqlite
      .prepare(
        "SELECT 1 FROM events WHERE item_id=? AND type IN ('note.added','producer_note.added') AND json_extract(data,'$.pr_failure')=? LIMIT 1",
      )
      .get(itemId, key)
  )
    return false;
  const item = requireItem(w.db, itemId);
  const lead = activeLead(w.db, itemId);
  const dispatch =
    lead &&
    (w.db.sqlite
      .prepare(
        `SELECT d.id FROM dispatches d WHERE d.item_id=? AND ${claimedRunSql('d')}=? AND d.state NOT IN ('queued','ending','ended','lost') AND d.end_outcome IS NULL LIMIT 1`,
      )
      .get(itemId, lead.id) as { id: string } | undefined);
  const reason =
    kind === 'checks'
      ? 'checks failed'
      : kind === 'cancelled'
        ? 'is no longer queued because the queue request was cancelled'
        : kind === 'push'
          ? 'has new commits and is no longer queued'
          : 'left the merge queue without merging';
  const action =
    kind === 'checks'
      ? 'investigate before retrying'
      : 'review the changes and request the queue again';
  const next = lead ? 'Please' : 'Producer, assign someone to';
  const text = `PR #${pr.number} ${reason}. ${next} ${action}. https://github.com/${pr.repo}/pull/${pr.number}${kind === 'checks' ? '/checks' : ''}`;
  if (dispatch) dispatchesService.queueMessage(w, itemId, text, 'docket', dispatch.id);
  w.event({
    type: lead ? 'note.added' : 'producer_note.added',
    item_id: itemId,
    project_key: item.project_key,
    summary: text,
    data: { text, to: lead ? 'worker' : 'producer', pr_failure: key },
  });
  return true;
}
