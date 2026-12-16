import type { ReactNode, RefObject } from 'react';
import { RECOMMEND_MAX, type QuestionEntryItem, type QuestionKind } from '@docket/shared';
import { Button, Callout } from '../../components/kit';
import { waitWords } from '../needs-you/QuestionEntry';
import { ruleWhere, useProjectName } from './ReachLine';
import type { WindowEntry } from './windowState';
import './lastPage.css';

/** The project an item belongs to: its ID without the number. */
const projectOf = (itemId: string) => itemId.slice(0, itemId.lastIndexOf('-'));

/** The owner's answer in their own words: the choice and the note, or *None of these*. */
export function answerWords(question: QuestionEntryItem): string {
  const answer = question.answer!;
  const note = answer.note ?? answer.choice?.note ?? null;
  if (answer.choice) return note ? `${answer.choice.option}. Note: ${note}` : answer.choice.option;
  if (answer.none) return note ? `None of these: ${note}` : 'None of these';
  return answer.text;
}

/** How far a saved answer reaches: smaller than the question's after *Only this epic*. */
function AnswerReach({ question }: { question: QuestionEntryItem }) {
  const reach = question.answer?.reach ?? question.reach;
  const project = useProjectName(reach === 'project' ? projectOf(question.item_id) : null);
  switch (reach) {
    case null:
      return <>Reach not recorded. Kept on {question.item_id}</>;
    case 'ticket':
      return <>Applies to this ticket only</>;
    case 'epic':
      return <>Applies to this epic only</>;
    default:
      return <>A rule for {ruleWhere(reach, project)}</>;
  }
}

/** Why a question that is still needed has no recommendation to take. */
const OWN_ANSWER: Partial<Record<QuestionKind, string>> = {
  rule: 'Sets a rule, so it needs your own answer',
  permission: 'Asks for a permission, so it needs your own answer',
  approval: 'Asks for your approval, so it needs your own answer',
  outcomes: 'Asks for your approval, so it needs your own answer',
  known_gaps: 'Asks for your approval, so it needs your own answer',
  scope: 'Asks for your approval, so it needs your own answer',
};

function stillNeededLine(question: QuestionEntryItem): string | null {
  if (question.state === 'discussion') return 'In discussion';
  const own = OWN_ANSWER[question.kind];
  if (own) return own;
  const recommended = question.form?.options.find((o) => o.recommended);
  return recommended ? `Recommended: ${recommended.label}` : null;
}

function Row({
  question,
  children,
  line,
  action,
  onAction,
}: {
  question: QuestionEntryItem;
  children: ReactNode;
  line: ReactNode;
  action: 'Change' | 'Answer';
  onAction: () => void;
}) {
  return (
    <li>
      <div>
        {children}
        {line && <p className="qw-sum-line">{line}</p>}
      </div>
      <Button size="sm" aria-label={`${action}: ${question.text}`} onClick={onAction}>
        {action}
      </Button>
    </li>
  );
}

/**
 * The page after the last question (DKT-652, FR-011, FR-012, FR-013; UI_SPEC
 * §6.3): every answer with its reach and *Change*, what is still needed, and
 * what can wait. It is an overview, not another approval: each answer counted
 * when it was saved. *Take the recommendation* answers the plain questions
 * still needed when there are two or more; a rule, a permission or an
 * approval always needs the owner's own answer, and the server refuses it too.
 */
export function LastPage({
  entries,
  unsent,
  busy,
  headingRef,
  onOpen,
  onRecommend,
  notRead,
}: {
  entries: readonly WindowEntry[];
  /** Saved answers that wait for *Send* (`QuestionSet.unsent`). */
  unsent: number;
  /** A save runs: the buttons that write wait for it. */
  busy: boolean;
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** *Change* or *Answer*: that question's step. */
  onOpen: (id: string) => void;
  /** *Take the recommendation* for exactly these. */
  onRecommend: (questions: QuestionEntryItem[]) => void;
  /** *Change* couldn't read this answer again, so its step stays shut; `busy` while it tries again. */
  notRead: { id: string; busy: boolean } | null;
}) {
  const open = (q: QuestionEntryItem) => !q.answer && !q.closed;
  const done = entries.filter((e) => e.question.answer && !e.question.closed);
  const left = entries.filter((e) => !e.wait && open(e.question)).map((e) => e.question);
  const waiting = entries.filter((e) => e.wait && open(e.question)).map((e) => e.question);
  const rest = left.filter((q) => q.can.recommendation);
  const unread = notRead && done.find((e) => e.question.id === notRead.id)?.question;

  return (
    <>
      <h3 className="qw-question" tabIndex={-1} ref={headingRef}>
        {left.length ? 'Your answers so far' : 'You answered everything that is needed now'}
      </h3>
      {unread && (
        <Callout tone="bad" role="alert" className="qw-notice">
          <p>
            Couldn’t check your answer to “{unread.text}” with Docket, so it can’t be changed yet.
            Check your connection and try again.
          </p>
          <Button
            size="sm"
            aria-disabled={notRead.busy || undefined}
            onClick={() => {
              if (!notRead.busy) onOpen(unread.id);
            }}
          >
            Try again
          </Button>
        </Callout>
      )}
      {done.length > 0 && (
        <p className="qw-text">
          {unsent === 0
            ? 'The agent has your answers.'
            : left.length
              ? 'The agent gets these together with the rest. You can also send them now.'
              : 'The agent gets your answers when you press Send, or 2 minutes after your last answer.'}
        </p>
      )}
      {done.length > 0 && (
        <ul className="qw-sum" aria-label="Your answers">
          {done.map(({ question }) => (
            <Row
              key={question.id}
              question={question}
              line={<AnswerReach question={question} />}
              action="Change"
              onAction={() => onOpen(question.id)}
            >
              <p className="qw-sum-line">{question.text}</p>
              <p>
                <b>{answerWords(question)}</b>
              </p>
            </Row>
          ))}
        </ul>
      )}
      {left.length > 0 && (
        <>
          <h4>Still needed</h4>
          <ul className="qw-sum" aria-label="Still needed">
            {left.map((question) => (
              <Row
                key={question.id}
                question={question}
                line={stillNeededLine(question)}
                action="Answer"
                onAction={() => onOpen(question.id)}
              >
                <p>{question.text}</p>
              </Row>
            ))}
          </ul>
          {/* The server offers none above RECOMMEND_MAX either: the page never asks for more. */}
          {rest.length > 1 && rest.length <= RECOMMEND_MAX && (
            <Button
              className="qw-sum-take"
              aria-disabled={busy || undefined}
              onClick={() => {
                if (!busy) onRecommend(rest);
              }}
            >
              Take the recommendation for {rest.length} of these
            </Button>
          )}
        </>
      )}
      {waiting.length > 0 && (
        <>
          <h4>Can wait</h4>
          <ul className="qw-sum" aria-label="Can wait">
            {waiting.map((question) => (
              <Row
                key={question.id}
                question={question}
                line={question.waits_for && waitWords(question.waits_for)}
                action="Answer"
                onAction={() => onOpen(question.id)}
              >
                <p>{question.text}</p>
              </Row>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
