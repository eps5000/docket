/**
 * One entry for all questions of an epic (DKT-659; UI_SPEC §6.1, §6.3; FR-015,
 * FR-031, FR-032). Needs you and the item page show it with the same words, and
 * every button opens the same questions window. The server says what each
 * entry holds (`question_groups`, item `questions`); nothing here counts or
 * decides whether a question is needed.
 */
import { useState } from 'react';
import { Link } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import type { ForYouRow, QuestionGroup, QuestionNeededReason } from '@docket/shared';
import { Button, Chip, Icon } from '../../components/kit';
import { apiClient } from '../../app/queryClient';
import { queryKeys } from '../../lib/api';
import { paths } from '../../lib/paths';
import { showErrorToast, toastSuccess } from '../../lib/undo';
import { QuestionAnswer } from '../shared/QuestionAnswer';
import { openQuestionWindow, readQuestionSet, startOpening } from '../questions/openQuestions';

type QuestionRow = Extract<ForYouRow, { kind: 'question' }>;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * The entry's words, the same in every place: "4 questions for you", or with
 * saved answers "2 questions left, 2 answered" and *Continue*.
 */
export function entryWords(group: Pick<QuestionGroup, 'needed' | 'unsent'>) {
  const n = group.needed.length;
  const answered = group.unsent;
  return {
    head: `${plural(n, 'question')} ${answered ? 'left' : 'for you'}`,
    answered: answered ? `${answered} answered` : null,
    saved: answered
      ? `Your ${plural(answered, 'answer')} ${answered === 1 ? 'is' : 'are'} saved. The agent gets ${answered === 1 ? 'it' : 'them'} together with the rest.`
      : null,
    action: answered ? ('Continue' as const) : ('Answer' as const),
  };
}

/** Whether one entry stands for more than today's single question (or saved answers wait). */
export const isSeveral = (group: QuestionGroup | null | undefined): group is QuestionGroup =>
  !!group && (group.needed.length > 1 || (group.needed.length > 0 && group.unsent > 0));

/**
 * Opens the questions window on `questionId` (an answered, waiting or
 * discussed one too). False when Docket can't say which questions are open:
 * the caller then goes to the item.
 */
export async function openQuestionOf(itemId: string, questionId?: string): Promise<boolean> {
  const opening = startOpening(() => {});
  if (!opening) return true; // A window or dialog is open already.
  try {
    const set = await readQuestionSet(itemId, questionId);
    if (!opening.isCurrent() || !set || set.questions.length === 0) return false;
    openQuestionWindow(set, questionId);
    return true;
  } finally {
    opening.end();
  }
}

/** *Answer* or *Continue*: the window for the entry, or today's dialog for one question. */
export function EntryAnswer({
  group,
  row,
  label,
}: {
  group: QuestionGroup;
  /** The first question needed now, with what today's dialog needs. */
  row: QuestionRow | null;
  label?: string;
}) {
  const words = entryWords(group);
  const [open, setOpen] = useState(false);
  const [opening, setOpening] = useState(false);
  const name = `${label ?? words.action} the questions on ${group.item_id}`;
  return (
    <>
      <Button
        size="sm"
        variant="primary"
        aria-label={name}
        aria-busy={opening || undefined}
        onClick={() => {
          if (opening) return;
          if (row) {
            // Today's dialog reads the epic's questions first, and hands over to
            // the window when there are several.
            setOpen(true);
            return;
          }
          setOpening(true);
          void openQuestionOf(group.item_id, group.needed[0]?.id).finally(() => setOpening(false));
        }}
      >
        {label ?? words.action}
      </Button>
      {row && open && (
        <QuestionAnswer
          itemId={row.item_id}
          questionId={row.question_id}
          question={row.text}
          form={row.form ?? null}
          agent={row.asked_by}
          askedAt={row.asked_at}
          documents={row.documents}
          buttonLabel={name}
          open={open}
          onOpenChange={(next) => setOpen(next)}
        />
      )}
    </>
  );
}

/** *Send these now*: the agent gets every saved answer of the entry at once (FR-015). */
export function SendTheseNow({ itemId }: { itemId: string }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="sm"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void apiClient['questions.sendNow']({ params: { id: itemId }, body: {} })
          .then((result) => toastSuccess('Sent. The agent has your answers.', result.mutation_id))
          .catch((error: unknown) => showErrorToast(error, 'Couldn’t send. Try again.'))
          .finally(() => {
            setBusy(false);
            void Promise.all([
              queryClient.invalidateQueries({ queryKey: queryKeys.item(itemId) }),
              queryClient.invalidateQueries({ queryKey: queryKeys.family('needsYou') }),
              queryClient.invalidateQueries({ queryKey: queryKeys.bootstrap() }),
            ]);
          });
      }}
    >
      Send these now
    </Button>
  );
}

/** The questions of an entry that count, each in full. */
function NeededList({ group }: { group: QuestionGroup }) {
  return (
    <ul className="q-entry-list">
      {group.needed.map((q) => (
        <li key={q.id}>
          <span>{q.text}</span>
          {q.kind === 'rule' && <Chip kind="info">Sets a rule</Chip>}
          {q.needed_reason && <Chip kind="warn">Needed now</Chip>}
          {q.needed_reason && (
            <span className="src q-entry-why">{neededWords(q.waits_for, q.needed_reason)}</span>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * The entry in Needs you: the epic, how many questions are left, each one in
 * full, and *Send these now* and *Answer* or *Continue*.
 */
export function QuestionEntryCard({
  group,
  rows,
  fresh = false,
}: {
  group: QuestionGroup;
  /** Its questions' rows, in the order asked. */
  rows: readonly QuestionRow[];
  fresh?: boolean;
}) {
  const words = entryWords(group);
  return (
    <div
      className={fresh ? 'att fresh q-entry' : 'att q-entry'}
      data-row="question-entry"
      data-item={group.item_id}
      data-count={group.needed.length}
    >
      <div className="ico ico-warn" aria-hidden="true">
        <Icon name="question" />
      </div>
      <div style={{ minWidth: 0 }}>
        <div className="row" style={{ minWidth: 0 }}>
          <Link to={paths.item(group.item_id)} className="tt">
            {group.title}
          </Link>
          <span className="mono muted">
            {group.project} · {group.item_id}
          </span>
        </div>
        <p className="q-entry-head">
          <b>{words.head}</b>
          {words.answered && `, ${words.answered}`}
        </p>
        <NeededList group={group} />
        {words.saved && <p className="src">{words.saved}</p>}
      </div>
      <div className="row q-entry-acts">
        {group.unsent > 0 && <SendTheseNow itemId={group.item_id} />}
        <EntryAnswer
          group={group}
          row={rows.find((r) => r.question_id === group.needed[0]?.id) ?? rows[0] ?? null}
        />
      </div>
    </div>
  );
}

/** "Docket asks again when RCP-19 Print a list is next." */
export const waitWords = (w: QuestionGroup['waiting'][number]['waits_for']) =>
  w.item_id
    ? `Docket asks again when ${[w.item_id, w.title].filter(Boolean).join(' ')} is next.`
    : 'Docket asks again when the ticket that needs it is planned.';

/** Why a question that could wait is needed now, after the ticket it waited for. */
const NEEDED_BECAUSE: Record<QuestionNeededReason, string> = {
  ticket_next: 'The last thing before that ticket is being built now.',
  ticket_unblocked: 'Nothing is left before that ticket.',
  ticket_started: 'That ticket is being built now.',
  ticket_done: 'That ticket is done.',
  ticket_canceled: 'That ticket was canceled.',
  ticket_left_epic: 'That ticket isn’t in this epic any more.',
  no_ticket: 'Planning is over, and no ticket was named for it.',
};

/**
 * DKT-655: "This could wait until RCP-19 Print a list. The last thing before
 * that ticket is being built now." Docket gives the reason (`stateOf`); these
 * are only its words, the same in Needs you and the window.
 */
export const neededWords = (
  w: QuestionGroup['waiting'][number]['waits_for'] | null | undefined,
  reason: QuestionNeededReason,
) => {
  const ticket = w?.item_id ? [w.item_id, w.title].filter(Boolean).join(' ') : null;
  return `${ticket ? `This could wait until ${ticket}.` : 'This could wait for a later ticket.'} ${NEEDED_BECAUSE[reason]}`;
};

const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

/** A button that opens the window on one question of an entry. */
function OpenOn({
  itemId,
  questionId,
  children,
}: {
  itemId: string;
  questionId: string;
  children: string;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="sm"
      aria-busy={busy || undefined}
      onClick={() => {
        if (busy) return;
        setBusy(true);
        void openQuestionOf(itemId, questionId)
          .then((opened) => {
            if (!opened) window.location.assign(paths.item(itemId));
          })
          .finally(() => setBusy(false));
      }}
    >
      {children}
    </Button>
  );
}

/**
 * What is discussed and what can wait, listed apart from what counts (FR-031):
 * each with its ticket, and a way to answer it now.
 */
export function QuestionsApart({ groups }: { groups: readonly QuestionGroup[] }) {
  const discussed = groups.flatMap((g) => g.discussion.map((x) => ({ group: g, x })));
  const waiting = groups.flatMap((g) => g.waiting.map((q) => ({ group: g, q })));
  if (discussed.length === 0 && waiting.length === 0) return null;
  return (
    <>
      {discussed.length > 0 && (
        <section className="card pad stack" aria-labelledby="ny-discussed" data-section="discussed">
          <h3 id="ny-discussed">In discussion · {discussed.length}</h3>
          {discussed.map(({ group, x }) => (
            <div className="row q-apart" key={`${x.kind}:${x.id}`} data-discussed={x.id}>
              <div className="grow" style={{ minWidth: 0 }}>
                <p>
                  <Link to={paths.item(x.item_id)} className="mono">
                    {x.item_id}
                  </Link>{' '}
                  {x.text}
                </p>
                <p className="src">
                  You asked to talk about this at {clock(x.started_at)}. The agent will ask again,
                  or say why it no longer needs to. The work that needs the answer still waits.
                </p>
              </div>
              <div className="row q-entry-acts">
                {/* Only an epic has a chat tab; a ticket without one has none to open. */}
                {group.epic && (
                  <Link className="btn sm" to={paths.item(group.item_id, 'chat')}>
                    Open the chat
                  </Link>
                )}
                {x.kind === 'question' ? (
                  <OpenOn itemId={group.item_id} questionId={x.id}>
                    Answer after all
                  </OpenOn>
                ) : (
                  <Link className="btn sm" to={paths.review(x.item_id)}>
                    Open review
                  </Link>
                )}
              </div>
            </div>
          ))}
        </section>
      )}
      {waiting.length > 0 && (
        <section className="card pad stack" aria-labelledby="ny-waiting" data-section="can-wait">
          <h3 id="ny-waiting">Can wait · {waiting.length}</h3>
          {waiting.map(({ group, q }) => (
            <div className="row q-apart" key={q.id} data-waiting={q.id}>
              <div className="grow" style={{ minWidth: 0 }}>
                <p>
                  <Link to={paths.item(q.item_id)} className="mono">
                    {q.item_id}
                  </Link>{' '}
                  {q.text}
                </p>
                <p className="src">{waitWords(q.waits_for)}</p>
              </div>
              <OpenOn itemId={group.item_id} questionId={q.id}>
                Answer now
              </OpenOn>
            </div>
          ))}
        </section>
      )}
    </>
  );
}
