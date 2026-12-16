/**
 * What happened to a question while the owner had it open (DKT-656, FR-014,
 * FR-018): the questions window and today's answer dialog find it the same way
 * (`changeOf`) and say it with the same words.
 */
import type { QuestionEntryItem } from '@docket/shared';
import { Callout } from '../../components/kit';

/**
 * `withdrawn`: it is no longer asked. `replaced`: the agent asked it again, so
 * the new question took its place. `answered`: an answer was saved somewhere
 * else. `joined`: it was asked while the window was open.
 */
export type QuestionChange = 'withdrawn' | 'replaced' | 'answered' | 'joined';

const isOpen = (q: QuestionEntryItem) => !q.answer && !q.closed;

/**
 * What a read found about `before`, which the owner had open: `now` is the
 * question as it is now (absent when the read didn't list it), `successor` the
 * question that replaced it. Null when nothing the owner must know changed.
 */
export function changeOf(
  before: QuestionEntryItem,
  now: QuestionEntryItem | undefined,
  successor: QuestionEntryItem | undefined,
): Exclude<QuestionChange, 'joined'> | null {
  if (!isOpen(before)) return null;
  if (successor) return 'replaced';
  if (now?.closed) return 'withdrawn';
  if (now?.answer) return 'answered';
  return null;
}

/**
 * The newest question in `questions` that took the place of `id`, following
 * each time the agent asked again: A to B to C, also when B isn't listed
 * because C replaced it (DKT-656). Undefined when none did.
 */
export function newestReplacement(
  id: string,
  questions: readonly QuestionEntryItem[],
): QuestionEntryItem | undefined {
  const byId = new Map(questions.map((q) => [q.id, q]));
  const after = new Map(questions.flatMap((q) => (q.replaces ? [[q.replaces, q] as const] : [])));
  let found: QuestionEntryItem | undefined;
  const seen = new Set<string>();
  for (let at: string | null | undefined = id; at && !seen.has(at);) {
    seen.add(at);
    const next = after.get(at);
    if (next) {
      found = next;
      at = next.id;
      continue;
    }
    at = byId.get(at)?.closed?.replaced_by;
    if (at && byId.has(at)) found = byId.get(at);
  }
  return found;
}

/** Who withdrew it, as the start of a sentence. */
export function withdrawer(question: QuestionEntryItem): string {
  const by = question.closed?.by ?? '';
  if (by === 'owner') return 'You';
  if (by === 'Docket' || by === '') return 'Docket';
  if (by === question.asked_by) return 'The agent';
  const coordinator = / \(coordinator\)$/.exec(by);
  return coordinator ? `The coordinator ${by.slice(0, coordinator.index)}` : by;
}

/** "The agent withdrew this question"; the owner's own is a dismissal. */
export const withdrawnTitle = (question: QuestionEntryItem): string =>
  question.closed?.by === 'owner'
    ? 'You dismissed this question'
    : `${withdrawer(question)} withdrew this question`;

/** The same, for a toast that names the question. */
export const withdrawnLine = (question: QuestionEntryItem): string =>
  `${withdrawer(question)} ${question.closed?.by === 'owner' ? 'dismissed' : 'withdrew'} “${question.text}” while you were answering it${question.closed?.reason ? `: ${question.closed.reason}` : '.'}`;

/** Why there is nothing to answer, with what the owner wrote, so none of it is lost. */
export function WithdrawnNotice({
  question,
  wrote,
  id,
}: {
  question: QuestionEntryItem;
  wrote?: string;
  id?: string;
}) {
  return (
    <Callout className="qw-notice">
      <div id={id}>
        <b>{withdrawnTitle(question)}</b>
        {question.closed?.reason && <p>{question.closed.reason}</p>}
        <p>There is nothing to answer.</p>
        {wrote && <p className="qw-wrote">What you wrote: {wrote}</p>}
      </div>
    </Callout>
  );
}

/**
 * Says at once what changed: the agent asked the question again, or it was
 * answered elsewhere. A withdrawal says itself (`WithdrawnNotice`). It also
 * says when the agent that asked has ended, and who gets the answer then.
 */
export function ChangedNotice({
  question,
  change,
  note,
}: {
  question: QuestionEntryItem;
  change: QuestionChange | null;
  /** The owner's note is still there. */
  note: boolean;
}) {
  return (
    <>
      {change === 'replaced' && (
        <Callout tone="warn" className="qw-notice qw-changed">
          <b>The agent changed this question while you were reading</b>
          <p>
            This is the question as the agent asks it now. Please choose again.
            {note && ' Your note is still here.'}
          </p>
        </Callout>
      )}
      {change === 'answered' && question.answer && (
        <Callout className="qw-notice qw-changed">
          <b>This was answered somewhere else while this window was open</b>
          <p>
            {question.can.answer
              ? 'That answer is shown here. Yours isn’t saved; to change the answer, choose again.'
              : 'That answer is shown here. Yours isn’t saved.'}
          </p>
        </Callout>
      )}
      {question.asker_gone && !question.closed && !question.answer?.given && (
        <Callout className="qw-notice">
          <b>The agent that asked is no longer working</b>
          <p>
            The next agent on {question.item_id} gets your answer. It can also withdraw the question
            if it no longer matters.
          </p>
        </Callout>
      )}
    </>
  );
}
