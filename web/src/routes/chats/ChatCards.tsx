import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { apiClient } from '../../app/queryClient';
import { Button } from '../../components/kit';
import { queryKeys } from '../../lib/api';
import { runOwnerMutation, showToast } from '../../lib/undo';
import { AnswerBox } from '../shared/AnswerBox';
import { QuestionAnswer } from '../shared/QuestionAnswer';
import { useSteer } from '../shared/steer';

type ChatRead = Awaited<ReturnType<(typeof apiClient)['chats.epic']>>;
export type ChatCard = ChatRead['cards'][number];
type Message = ChatRead['messages'][number];

const labels: Record<ChatCard['kind'], string> = {
  decision: 'Decision',
  question: 'Question',
  planning_form: 'Planning form',
  owner_step: 'Owner step',
  document: 'Document',
  item: 'Ticket',
  link: 'Link',
};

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
  if (!cards.length) return null;
  const sourceById = new Map(messages.map((message) => [message.id, message]));
  return (
    <div className="chat-record-cards" aria-label="Records from this chat turn">
      {cards.map((card) => (
        <ChatCardRow
          key={`${card.turn_id}:${card.kind}:${card.record_id}`}
          card={card}
          chat={chat}
          source={card.source_message_id ? sourceById.get(card.source_message_id) : undefined}
        />
      ))}
    </div>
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
  const sourceHref = card.source_message_id
    ? chat.scope === 'epic' && chat.item_id
      ? `/items/${encodeURIComponent(chat.item_id)}?tab=chat&message=${encodeURIComponent(card.source_message_id)}`
      : `/projects/${encodeURIComponent(chat.project_key)}/decisions?advisor=open&message=${encodeURIComponent(card.source_message_id)}`
    : null;
  const sourceTime = source?.created_at ? new Date(source.created_at) : null;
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
      className="chat-record-card"
      data-card-kind={card.kind}
      data-record-id={card.record_id}
    >
      <div className="chat-record-main">
        <span className="chat-record-label">{labels[card.kind]}</span>
        {state && (
          <span className="chat-record-state">
            {state}
            {card.state === 'answered' && card.answer ? ':' : ''}
          </span>
        )}
        {card.state === 'answered' && card.answer && (
          <span className="chat-record-answer">{card.answer}</span>
        )}
        <Link to={card.href} className="chat-record-title">
          {card.title}
        </Link>
        <span className="chat-record-id">{card.record_id}</span>
      </div>
      <div className="chat-record-bottom">
        {sourceHref ? (
          <Link to={sourceHref} className="chat-record-source">
            From your chat message
            {sourceTime && Number.isFinite(sourceTime.valueOf())
              ? ` at ${sourceTime.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`
              : ''}
          </Link>
        ) : (
          <span className="chat-record-source">From this chat turn</span>
        )}
        {card.kind === 'question' || card.kind === 'planning_form' ? (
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
    const choose = (picked: string) => {
      setBusy(true);
      void steer(
        () =>
          apiClient['items.answer']({
            params: { id: itemId },
            body: { question_id: card.record_id, option: picked },
          }),
        `${picked} recorded on ${itemId}.`,
      ).finally(() => setBusy(false));
    };
    return (
      <div className="chat-record-form">
        {form.kind === 'confirm_outcomes' ? (
          <p>{form.outcomes}</p>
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
        <div className="chat-record-choice-actions">
          <Button size="sm" variant="primary" disabled={busy} onClick={() => choose(option)}>
            {option}
          </Button>
          {changeOption && (
            <Button size="sm" disabled={busy} onClick={() => choose(changeOption.label)}>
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
      variant="primary"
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
