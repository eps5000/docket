import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { apiClient } from '../../app/queryClient';
import { Button, Chip, type ChipKind } from '../../components/kit';
import { queryKeys } from '../../lib/api';
import { paths } from '../../lib/paths';
import { runOwnerMutation, showToast } from '../../lib/undo';
import { openQuestionOf } from '../needs-you/QuestionEntry';
import { useQuestionWindow } from '../questions/openQuestions';
import { OutcomesToConfirm } from '../questions/OutcomeReach';
import { OUTCOMES_CHANGED, changedOutcomes } from '../questions/outcomesChanged';
import { AnswerBox } from '../shared/AnswerBox';
import { answerQuestion } from '../shared/answerQuestion';
import { QuestionAnswer } from '../shared/QuestionAnswer';
import { useSteer } from '../shared/steer';

type ChatRead = Awaited<ReturnType<(typeof apiClient)['chats.epic']>>;
export type ChatCard = ChatRead['cards'][number];
type Message = ChatRead['messages'][number];

/** A card is a projection of its Docket record, never a second copy of that record. */
export function ChatCards({
  cards,
  messages,
  chat,
}: {
  cards: readonly ChatCard[];
  messages: readonly Message[];
  chat: ChatRead['chat'];
}) {
  const visible = cards.filter(
    (card) =>
      !(card.kind === 'item' && card.record_id === chat.item_id) &&
      !(card.kind === 'document' && /brief-run_/i.test(card.title)),
  );
  if (!visible.length) return null;
  const sourceById = new Map(messages.map((message) => [message.id, message]));
  return (
    <div className="chat-record-cards" aria-label="Records from this chat turn">
      {visible.map((card) =>
        card.questions?.length ? (
          <QuestionsCard
            key={`${card.turn_id}:${card.kind}:${card.record_id}`}
            card={card}
            questions={card.questions}
            chat={chat}
            source={card.source_message_id ? sourceById.get(card.source_message_id) : undefined}
          />
        ) : (
          <ChatCardRow
            key={`${card.turn_id}:${card.kind}:${card.record_id}`}
            card={card}
            chat={chat}
            source={card.source_message_id ? sourceById.get(card.source_message_id) : undefined}
          />
        ),
      )}
    </div>
  );
}

type CardQuestion = NonNullable<ChatCard['questions']>[number];

/** The window's words for each state (`QuestionList`), and Needs you's for one needed now. */
const STATE_WORDS: Record<CardQuestion['state'], { word: string; kind: ChipKind }> = {
  needed: { word: 'Needed now', kind: 'warn' },
  waiting: { word: 'Can wait', kind: 'neutral' },
  discussion: { word: 'In discussion', kind: 'info' },
  answered: { word: 'Answered', kind: 'ok' },
  closed: { word: 'Withdrawn', kind: 'neutral' },
};
const isOpen = (q: CardQuestion) => q.state !== 'answered' && q.state !== 'closed';
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "3 questions for you"; with none needed now, what is left of them. */
function questionsHead(questions: readonly CardQuestion[]): string {
  const needed = questions.filter((q) => q.state === 'needed').length;
  if (needed) return `${plural(needed, 'question')} for you`;
  if (questions.some(isOpen)) return 'No answer needed now';
  return questions.some((q) => q.state === 'answered')
    ? 'All questions answered'
    : 'All questions withdrawn';
}

/**
 * Questions asked together (DKT-660; UI_SPEC §6.1; FR-032): one card with each
 * question and its state as the server read it, also after a reload. *Answer*
 * opens the same questions window as Needs you; nothing is answered in the chat.
 */
function QuestionsCard({
  card,
  questions,
  chat,
  source,
}: {
  card: ChatCard;
  questions: readonly CardQuestion[];
  chat: ChatRead['chat'];
  source?: Message;
}) {
  const open = questions.some(isOpen);
  const itemId =
    decodeURIComponent(/^\/items\/([^/?#]+)/.exec(card.href)?.[1] ?? '') || chat.item_id || '';
  return (
    <article
      className={`chat-record-card chat-questions${open ? ' chat-record-open' : ''}`}
      data-card-kind="questions"
      data-record-id={card.record_id}
      data-source-message-id={source?.id}
    >
      <div className="chat-record-main">
        <p className="chat-questions-head">
          <b>{questionsHead(questions)}</b>
        </p>
        <ul className="chat-questions-list">
          {questions.map((q) => {
            const { word, kind } = STATE_WORDS[q.state];
            return (
              <li key={q.id} data-question-id={q.id} data-state={q.state}>
                <Chip kind={kind}>{word}</Chip>
                <span>
                  {q.text}
                  {q.state === 'answered' && q.answer && (
                    <>
                      {' '}
                      <b>{q.answer}</b>
                    </>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      </div>
      {open && itemId && (
        <div className="chat-record-bottom">
          <QuestionsAnswer
            itemId={itemId}
            chatId={chat.id}
            openOn={(questions.find((q) => q.state === 'needed') ?? questions.find(isOpen))!.id}
          />
        </div>
      )}
    </article>
  );
}

/** *Answer*: the questions window on the first one still needed; the chat reads again once it closes. */
function QuestionsAnswer({
  itemId,
  chatId,
  openOn,
}: {
  itemId: string;
  chatId: string;
  openOn: string;
}) {
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const client = useQueryClient();
  const shown = useQuestionWindow();
  const wasOpen = useRef(false);
  useEffect(() => {
    if (shown) wasOpen.current = true;
    else if (wasOpen.current) {
      wasOpen.current = false;
      void client.invalidateQueries({ queryKey: queryKeys.chat(chatId) });
    }
  }, [shown, client, chatId]);
  return (
    <Button
      size="sm"
      variant="primary"
      aria-label={`Answer the questions on ${itemId}`}
      aria-busy={busy || undefined}
      onClick={() => {
        if (busy) return;
        setBusy(true);
        void openQuestionOf(itemId, openOn)
          .then((opened) => {
            if (!opened) void navigate(paths.item(itemId));
          })
          .finally(() => setBusy(false));
      }}
    >
      Answer
    </Button>
  );
}

function ChatCardRow({
  card,
  chat,
  source,
}: {
  card: ChatCard;
  chat: ChatRead['chat'];
  source?: Message;
}) {
  const openAction =
    (card.kind === 'question' || card.kind === 'planning_form') &&
    (card.state == null || card.state === 'open');
  const state =
    card.state === 'superseded'
      ? 'Replaced'
      : card.state === 'withdrawn'
        ? card.kind === 'decision'
          ? 'Undone'
          : 'Withdrawn'
        : card.state === 'answered'
          ? 'Answered'
          : card.state === 'open'
            ? 'Open'
            : card.state === 'active'
              ? 'Active'
              : null;
  return (
    <article
      className={`chat-record-card${openAction ? ' chat-record-open' : ''}`}
      data-card-kind={card.kind}
      data-record-id={card.record_id}
      data-source-message-id={source?.id}
    >
      <div className="chat-record-main">
        {openAction && (
          <span className="chat-record-label">
            {card.kind === 'question' ? 'Needs your answer' : 'Planning form'}
          </span>
        )}
        {card.kind === 'document' && <span>Saved </span>}
        {card.kind === 'item' && <span>Created </span>}
        {card.kind === 'decision' && (
          <span>
            {state === 'Undone'
              ? 'Undone: '
              : state === 'Replaced'
                ? 'Replaced: '
                : 'Recorded your decision: '}
          </span>
        )}
        {card.kind === 'question' && !openAction && (
          <span>
            {state === 'Answered'
              ? 'You answered: '
              : state === 'Withdrawn'
                ? 'Withdrawn question: '
                : 'Question: '}
          </span>
        )}
        {card.kind === 'planning_form' && !openAction && (
          <span>{state === 'Answered' ? 'You approved: ' : 'Planning form: '}</span>
        )}
        <Link to={card.href} className="chat-record-title">
          {card.title}
        </Link>
        {card.kind === 'item' && !card.title.includes(card.record_id) && (
          <span className="chat-record-id"> {card.record_id}</span>
        )}
        {card.state === 'answered' && card.answer && (
          <>
            <span className="chat-record-answer-label"> — Answer: </span>
            <span className="chat-record-answer">{card.answer}</span>
          </>
        )}
      </div>
      <div className="chat-record-bottom">
        {openAction ? (
          <QuestionCardAction card={card} chat={chat} />
        ) : card.kind === 'decision' ? (
          <DecisionCardAction card={card} project={chat.project_key} />
        ) : null}
      </div>
    </article>
  );
}

function QuestionCardAction({ card, chat }: { card: ChatCard; chat: ChatRead['chat'] }) {
  const [replying, setReplying] = useState(false);
  const [busy, setBusy] = useState(false);
  const needsYou = useQuery({
    queryKey: queryKeys.needsYou({ scope: 'all' }),
    queryFn: () => apiClient['needsYou.get']({ query: { scope: 'all' } }),
  });
  const row = needsYou.data?.for_you_now.find(
    (candidate) => candidate.kind === 'question' && candidate.question_id === card.record_id,
  );
  const itemId = row?.item_id ?? chat.item_id ?? '';
  const steer = useSteer(itemId);
  if (!row || row.kind !== 'question') return null;
  const form = row.form?.form;
  if (form?.kind === 'confirm_outcomes' || form?.kind === 'approve_planning_set') {
    const option = form.kind === 'confirm_outcomes' ? 'Confirm outcomes' : 'Approve planning set';
    if (!row.form?.options.some((candidate) => candidate.label === option)) return null;
    const changeOption = row.form.options.find(
      (candidate) => candidate.label === 'Request changes',
    );
    // DKT-648: outcomes that changed since they were asked can't be confirmed.
    const changed = form.kind === 'confirm_outcomes' ? changedOutcomes(row.form) : '';
    const choose = (picked: string) => {
      setBusy(true);
      const note = changed && picked !== option ? { note: changed } : {};
      void steer(
        () =>
          answerQuestion(itemId, {
            question_id: card.record_id,
            expected_version: row.version ?? null,
            option: picked,
            ...note,
          }),
        `${picked} recorded on ${itemId}.`,
      ).finally(() => setBusy(false));
    };
    return (
      <div className="chat-record-form">
        {form.kind === 'confirm_outcomes' ? (
          <OutcomesToConfirm outcomes={form.outcomes} itemId={itemId} Heading="p" />
        ) : (
          <ul aria-label="Planning set documents">
            {form.documents.map((document) => (
              <li key={document.document_version_id}>
                <Link
                  to={`/documents/${encodeURIComponent(document.document_version_id)}/view?name=${encodeURIComponent(document.name)}`}
                >
                  {document.name}
                </Link>
              </li>
            ))}
          </ul>
        )}
        {changed && <p>{OUTCOMES_CHANGED}</p>}
        <div className="chat-record-choice-actions">
          <Button
            size="sm"
            variant={changed ? 'default' : 'primary'}
            disabled={busy || !!changed}
            onClick={() => choose(option)}
          >
            {option}
          </Button>
          {changeOption && (
            <Button
              size="sm"
              variant={changed ? 'primary' : 'default'}
              disabled={busy}
              onClick={() => choose(changeOption.label)}
            >
              Request changes
            </Button>
          )}
        </div>
      </div>
    );
  }
  if (row.form)
    return (
      <QuestionAnswer
        itemId={itemId}
        questionId={card.record_id}
        question={row.text}
        form={row.form}
        agent={row.asked_by}
        buttonLabel={`Answer ${card.record_id}`}
      />
    );
  return replying ? (
    <AnswerBox
      itemId={itemId}
      questionId={card.record_id}
      version={row.version ?? null}
      agent={row.asked_by}
      label={`Your answer to ${row.asked_by}`}
      hint={`${row.asked_by} reads it on its next query.`}
      onCancel={() => setReplying(false)}
      onSent={() => setReplying(false)}
    />
  ) : (
    <Button
      size="sm"
      variant="primary"
      onClick={() => setReplying(true)}
      aria-label={`Answer ${card.record_id}`}
    >
      Answer
    </Button>
  );
}

function DecisionCardAction({ card, project: chatProject }: { card: ChatCard; project: string }) {
  const project =
    /^\/(?:items|projects|labels)\/([A-Z]{2,5})(?:-|\/|$)/.exec(card.href)?.[1] ?? chatProject;
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const decisions = useQuery({
    // React Query shares this paginated project read across every decision card.
    queryKey: [...queryKeys.all, 'chatCardDecisions', project],
    queryFn: async () => {
      let cursor: string | undefined;
      const seen = new Set<string>();
      const items: Awaited<ReturnType<(typeof apiClient)['decisions.list']>>['items'] = [];
      do {
        const page = await apiClient['decisions.list']({
          query: { project, include_inactive: true, ...(cursor ? { cursor } : {}) },
        });
        items.push(...page.items);
        cursor = page.next_cursor ?? undefined;
        if (!cursor || seen.has(cursor)) break;
        seen.add(cursor);
      } while (cursor);
      return items;
    },
  });
  const decision = decisions.data?.find((item) => item.id === card.record_id);
  if (!decision || decision.status !== 'active') return null;
  const fromOwnerWords =
    decision.chat_provenance?.kind === 'owner_words_via_chat' &&
    decision.chat_provenance.message_id === card.source_message_id;
  const action = fromOwnerWords ? 'Undo' : decision.authority === 'agent' ? 'Confirm' : null;
  if (!action) return null;
  return (
    <Button
      size="sm"
      variant="ghost"
      className="chat-record-link"
      disabled={busy}
      aria-label={`${action} ${card.record_id}`}
      onClick={() => {
        setBusy(true);
        const mutation = fromOwnerWords
          ? () =>
              apiClient['decisions.withdraw']({
                params: { id: card.record_id },
                body: { reason: 'Undone from chat.', expected_version: decision.version },
              })
          : () =>
              apiClient['decisions.confirm']({
                params: { id: card.record_id },
                body: { expected_version: decision.version },
              });
        void runOwnerMutation(mutation, {
          success: `${action} recorded for ${card.record_id}.`,
          refetch: [queryKeys.all],
        })
          .catch((error: unknown) =>
            showToast(error instanceof Error ? error.message : 'Could not update the decision.', {
              tone: 'error',
            }),
          )
          .finally(() => {
            setBusy(false);
            void client.invalidateQueries({
              queryKey: [...queryKeys.all, 'chatCardDecisions', project],
            });
          });
      }}
    >
      {action}
    </Button>
  );
}
