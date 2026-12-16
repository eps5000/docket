import { useId, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { NONE_OF_THESE, QUESTION_FORM, type QuestionEntryItem } from '@docket/shared';
import { Button, Callout, Chip } from '../../components/kit';
import { formatClock, isoTitle } from '../../lib/format';
import { neededWords } from '../needs-you/QuestionEntry';
import { PlanningDocumentLinks } from '../shared/PlanningDocumentLinks';
import { QuestionFields } from '../shared/QuestionFields';
import { ChangedNotice, WithdrawnNotice, type QuestionChange } from './ChangedNotice';
import { Agreed } from './Discuss';
import { ReachLine } from './ReachLine';
import { mayShow, type FreshAnswer } from './openQuestions';
import { RuleStep } from './RuleStep';
import { NONE, formDraft, hasOwnStep, type StepDraft } from './stepDraft';

/** Why the answer on screen isn't saved. */
export interface StepError {
  title: string;
  text?: string;
}

const isLong = (text: string) => text.length > 360 || text.split('\n').length > 3;

/** The first lines of a long text; the rest opens in place, so the choices stay close. */
function LongText({ text }: { text: string }) {
  const id = useId();
  const [all, setAll] = useState(false);
  if (!isLong(text)) return <p className="qw-text">{text}</p>;
  return (
    <>
      <p id={id} className={all ? 'qw-text' : 'qw-text qw-clamp'}>
        {text}
      </p>
      <Button
        variant="ghost"
        size="sm"
        className="qw-more"
        aria-expanded={all}
        aria-controls={id}
        onClick={() => setAll(!all)}
      >
        {all ? 'Show less' : 'Show all'}
      </Button>
    </>
  );
}

function StateChip({ question }: { question: QuestionEntryItem }) {
  if (question.closed) return <Chip>Withdrawn</Chip>;
  if (question.answer) return <Chip kind="ok">Answered</Chip>;
  if (question.state === 'discussion') return <Chip>In discussion</Chip>;
  if (question.state !== 'waiting') return <Chip kind="warn">Needed now</Chip>;
  const ticket = question.waits_for;
  return (
    <Chip>{ticket?.item_id ? `Can wait until ${ticket.item_id} ${ticket.title}` : 'Can wait'}</Chip>
  );
}

/** DKT-655: a question that could wait and is needed now says which ticket, and why. */
function NeededWhy({ question }: { question: QuestionEntryItem }) {
  if (question.state !== 'needed' || !question.needed_reason) return null;
  if (question.answer || question.closed) return null;
  return (
    <p className="src qw-needed-why">{neededWords(question.waits_for, question.needed_reason)}</p>
  );
}

/** One question of the window, with everything the owner needs to answer it. */
type StepProps = Parameters<typeof Step>[0];

/**
 * One question of the window. An answered one shows only with the proof that
 * it was just read again (`readAnswered`, DKT-652): whatever opens it, never
 * from what the window had.
 */
export function QuestionStep({ fresh, ...props }: StepProps & { fresh: FreshAnswer | null }) {
  return mayShow(props.question, fresh) ? <Step {...props} /> : null;
}

function Step({
  question,
  draft,
  onDraft,
  locked,
  error,
  change,
  openedAt,
  formId,
  onSubmit,
  editingGrant,
  onEditingGrant,
  headingRef,
  panelRef,
}: {
  question: QuestionEntryItem;
  draft: StepDraft;
  onDraft: (draft: StepDraft) => void;
  /** Its save runs: everything stays readable and in place, and nothing can be changed. */
  locked: boolean;
  error: StepError | null;
  /** What changed while the window was open (DKT-656). */
  change: QuestionChange | null;
  openedAt: number;
  formId: string;
  onSubmit: () => void;
  editingGrant: boolean;
  onEditingGrant: (editing: boolean) => void;
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** Where a footer button opens its fields (`StepPanel`). */
  panelRef: (element: HTMLElement | null) => void;
}) {
  const group = useId();
  const noteId = useId();
  const noticeId = useId();
  const checkedRef = useRef<HTMLInputElement>(null);
  const otherRef = useRef<HTMLTextAreaElement>(null);
  const { answer, closed } = question;
  // A saved answer can be changed while the server says so (DKT-668); else it is read only.
  const asks = question.can.answer;
  const own = hasOwnStep(question);
  const none = draft.picked === NONE;
  // A question about an action is a permission, which has today's form.
  const gap = question.form?.gap?.kind === 'non_action' ? question.form.gap : null;
  const sendOnCtrlEnter = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.repeat) return;
    event.preventDefault();
    onSubmit();
  };

  const heading = (
    <h3
      className="qw-question"
      tabIndex={-1}
      ref={headingRef}
      aria-describedby={closed || answer ? noticeId : undefined}
    >
      {question.text}
    </h3>
  );
  const body = own ? (
    <>
      {heading}
      <div className="qw-meta">
        <ReachLine reach={question.reach} ticketId={question.item_id} />
        <StateChip question={question} />
        <span>
          Asked on {question.item_id} at{' '}
          <time dateTime={question.asked_at} title={isoTitle(question.asked_at)}>
            {formatClock(question.asked_at)}
          </time>
        </span>
      </div>
      <NeededWhy question={question} />
      <PlanningDocumentLinks itemId={question.item_id} documents={question.documents} />
      <h4>Background</h4>
      <LongText text={question.form.context} />
      <h4>Why this matters</h4>
      <p className="qw-text">{question.form.why_it_matters}</p>
      {asks && (
        <fieldset className="q-options">
          <legend className="q-head">Your choice</legend>
          {question.form.options.map((option) => {
            const checked = draft.picked === option.label;
            return (
              <label key={option.label} className={checked ? 'q-option on' : 'q-option'}>
                <input
                  type="radio"
                  name={group}
                  checked={checked}
                  aria-disabled={locked || undefined}
                  onChange={() => onDraft({ ...draft, picked: option.label })}
                />
                <span className="q-option-body">
                  <span className="q-option-title">
                    <b>{option.label}</b>
                    {option.recommended && <span className="q-rec-tag">Recommended</span>}
                  </span>
                  <span className="q-option-line">{option.description}</span>
                  <span className="q-option-line">
                    <b>If you choose this:</b> {option.consequences}
                  </span>
                  {option.recommended && (
                    <span className="q-option-line">
                      <b>Why it’s recommended:</b> {question.form.recommendation_reason}
                    </span>
                  )}
                </span>
              </label>
            );
          })}
          <label className={none ? 'q-option on' : 'q-option'}>
            <input
              type="radio"
              name={group}
              checked={none}
              aria-disabled={locked || undefined}
              onChange={() => onDraft({ ...draft, picked: NONE })}
            />
            <span className="q-option-body">
              <span className="q-option-title">
                <b>{NONE_OF_THESE}</b>
              </span>
              <span className="q-option-line">Say what you want instead, or just say no.</span>
            </span>
          </label>
        </fieldset>
      )}
    </>
  ) : (
    <>
      {heading}
      <div className="qw-meta">
        <StateChip question={question} />
        <span>On {question.item_id}</span>
      </div>
      <NeededWhy question={question} />
    </>
  );

  return (
    <>
      <ChangedNotice question={question} change={change} note={!!draft.note.trim()} />
      <Agreed question={question} />
      {error && (
        <Callout tone="bad" role="alert" className="qw-notice">
          <b>{error.title}</b>
          {error.text && <p>{error.text}</p>}
        </Callout>
      )}
      {closed ? (
        <WithdrawnNotice
          id={noticeId}
          question={question}
          // Nothing the owner wrote is lost with it (DKT-656).
          wrote={(draft.note || draft.other).trim() || undefined}
        />
      ) : (
        answer && (
          <Callout className="qw-notice">
            <div id={noticeId}>
              {asks && answer.given ? (
                <>
                  <b>The agent already has this answer</b>
                  <p>Your answer: {answer.text}</p>
                  <p>
                    If you change it, the agent is told and the earlier decision is marked as
                    replaced.
                  </p>
                </>
              ) : (
                <>
                  <b>You already answered this</b>
                  <p>Your answer: {answer.text}</p>
                  {asks && <p>Pick something else below to change it.</p>}
                  {!asks && question.can.answer_refusal && <p>{question.can.answer_refusal}</p>}
                </>
              )}
            </div>
          </Callout>
        )
      )}
      <form
        id={formId}
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        {question.rule ? (
          <RuleStep
            rule={question.rule.text}
            affected={question.rule.affected}
            replaces={question.rule.replaces}
            picked={draft.onlyEpic ? 'epic' : null}
            onPick={(reach) => onDraft({ ...draft, onlyEpic: reach === 'epic' })}
            reach={question.reach}
            offered={asks && question.can.only_epic}
          >
            {body}
          </RuleStep>
        ) : (
          body
        )}
        {!own && asks && (
          <QuestionFields
            itemId={question.item_id}
            agent={question.asked_by}
            askedAt={question.asked_at}
            documents={question.documents}
            form={question.form}
            entry={question}
            draft={formDraft(draft)}
            locked={locked}
            onDraft={(next) => onDraft({ ...draft, ...next })}
            grant={draft.grant}
            onGrant={(grant) => onDraft({ ...draft, grant })}
            openedAt={openedAt}
            editingGrant={editingGrant}
            onEditingGrant={onEditingGrant}
            checkedRef={checkedRef}
            otherRef={otherRef}
            onKeyDown={sendOnCtrlEnter}
          />
        )}
        {own && asks && (
          <>
            <label className="f" htmlFor={noteId}>
              {none ? 'What do you want instead? (optional)' : 'Add a note (optional)'}
            </label>
            <textarea
              id={noteId}
              className="input"
              value={draft.note}
              readOnly={locked}
              maxLength={QUESTION_FORM.note}
              onChange={(event) => onDraft({ ...draft, note: event.target.value })}
              onKeyDown={sendOnCtrlEnter}
            />
          </>
        )}
        {own && (question.form.details || gap) && (
          <details className="q-details">
            <summary>Technical details</summary>
            {gap && (
              <p className="q-text" data-question-boundary="non-action">
                Uncovered choice: {gap.choice}. Boundary: {gap.boundary}.
              </p>
            )}
            {question.form.details && <div className="q-text mono">{question.form.details}</div>}
          </details>
        )}
      </form>
      <div ref={panelRef} />
    </>
  );
}
