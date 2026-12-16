import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAui,
  useAuiState,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from '@assistant-ui/react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useLocation } from 'react-router';
import { apiClient } from '../../app/queryClient';
import { CHAT_FILE_MAX_COUNT } from '@docket/shared';
import { Button, ErrorState, Skeleton } from '../../components/kit';
import { ApiError, queryKeys } from '../../lib/api';
import { handleMutationError, toastSuccess } from '../../lib/undo';
import { AgentPicker } from './AgentPicker';
import { ChatStatus } from './ChatStatus';
import { ChatMentions, type MentionRef } from './ChatMentions';
import { QueuedMessageUndo, restoredDraftText } from './chatRetryUndo';
import { ChatAvailability } from './ChatAvailability';
import { ChatCards, type ChatCard } from './ChatCards';
import { useRunnerExpiry } from './useRunnerExpiry';
import { formatChatCost } from './chatCost';
import { Markdown } from '../shared/Markdown';
import { ChatWidth, useChatWidth } from './ChatWidth';
import {
  ChatAttachmentAction,
  ChatAttachmentControls,
  useAttachmentDrop,
} from './ChatAttachmentControls';
import { ChatSentFiles, type SentFile } from './ChatSentFiles';
import {
  attachmentIds,
  createChatAttachmentAdapter,
  type ChatAttachmentAdapter,
} from './chatAttachmentAdapter';
import {
  draftRevision,
  forgetAcknowledgedDraft,
  onChatDraftAcknowledged,
  readChatDraft,
  readChatDraftMentions,
  rememberChatDraft,
  rememberChatDraftMentions,
  retainedDraftMentions,
  visibleMentionCount,
} from './chatDraft';
import {
  buildTurnWork,
  isFoldableLine,
  liveTurnDetails,
  visibleLineParts,
  TurnWork,
  type WorkSummary,
} from './TurnWork';
import './chats.css';

type ChatRead = Awaited<ReturnType<(typeof apiClient)['chats.epic']>>;
type Message = ChatRead['messages'][number];

/** The same stable id is used by the empty read, the first send, and chat.updated. */
const epicChatId = (epicId: string) => `ch_e_${epicId}`;

export function ChatView({ epicId, epicStatus }: { epicId: string; epicStatus: string }) {
  const chatId = epicChatId(epicId);
  const client = useQueryClient();
  const query = useQuery({
    queryKey: queryKeys.chat(chatId),
    queryFn: async () => {
      const next = await apiClient['chats.epic']({ params: { id: epicId } });
      return retainLatest(client.getQueryData<ChatRead>(queryKeys.chat(chatId)), next);
    },
    refetchOnMount: 'always',
  });
  if (query.isError && !query.data)
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (!query.data) return <Skeleton lines={5} label="Loading chat" />;
  return (
    <ChatThread
      key={chatId}
      read={query.data}
      readOnly={epicStatus === 'done' || epicStatus === 'canceled'}
    />
  );
}

function textOf(message: { content: readonly { type: string; text?: string }[] }): string {
  return message.content
    .filter((part) => part.type === 'text')
    .map((part) => part.text ?? '')
    .join('');
}

function convertMessage(message: Message): ThreadMessageLike {
  return {
    id: message.id,
    role: message.author === 'owner' ? 'user' : 'assistant',
    content: [{ type: 'text', text: message.body }],
    createdAt: new Date(message.created_at),
  };
}

function compareMessages(a: Message, b: Message): number {
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

function retainLatest(previous: ChatRead | undefined, next: ChatRead): ChatRead {
  if (!previous || previous.chat.id !== next.chat.id) return next;
  if (previous.chat.version > next.chat.version) return previous;
  const byId = new Map(previous.messages.map((message) => [message.id, message]));
  for (const message of next.messages) byId.set(message.id, message);
  const cards = new Map(
    (previous.cards ?? []).map((card) => [`${card.turn_id}:${card.kind}:${card.record_id}`, card]),
  );
  for (const card of next.cards ?? [])
    cards.set(`${card.turn_id}:${card.kind}:${card.record_id}`, card);
  return {
    ...next,
    messages: [...byId.values()].sort((a, b) => compareMessages(b, a)),
    cards: [...cards.values()].sort((a, b) => a.event_seq - b.event_seq),
  };
}

const StoredMessageContext = createContext(new Map<string, Message>());
const RecordCardsContext = createContext<{
  byMessage: Map<string, ChatCard[]>;
  messages: Message[];
  chat: ChatRead['chat'];
  target: string | null;
  summaries: Map<string, WorkSummary>;
  folded: Set<string>;
  pending: boolean;
  readOnly: boolean;
  retryTurnId: string | null;
  onRetry: () => void;
  onUndoQueued: (message: Message) => void;
} | null>(null);

function ChatMessageRow() {
  const id = useAuiState((state) => state.message.id);
  const role = useAuiState((state) => state.message.role);
  const stored = useContext(StoredMessageContext).get(id);
  const records = useContext(RecordCardsContext);
  const when = stored?.created_at ? new Date(stored.created_at) : null;
  if (records?.folded.has(id)) return null;
  const summary = records?.summaries.get(id);
  if (stored?.kind === 'line') {
    if (isFoldableLine(stored) && !summary) return null;
    const interruptedRetry =
      !!records &&
      /^Interrupted\b/.test(stored.body) &&
      stored.turn_id === records.retryTurnId &&
      !records.readOnly;
    return (
      <MessagePrimitive.Root
        id={`chat-message-${id}`}
        className={`chat-message chat-message-line${interruptedRetry ? ' chat-message-interrupted-retry' : ''}`}
        data-message-id={id}
      >
        {visibleLineParts(stored).map((line, index) => (
          <span key={index}>{line}</span>
        ))}
        {interruptedRetry && (
          <Button size="sm" disabled={records.pending} onClick={records.onRetry}>
            Retry
          </Button>
        )}
        {summary && <TurnWork summary={summary} target={records?.target ?? null} anchorId={id} />}
        {records && (
          <ChatCards
            cards={records.byMessage.get(id) ?? []}
            messages={records.messages}
            chat={records.chat}
          />
        )}
      </MessagePrimitive.Root>
    );
  }
  return (
    <MessagePrimitive.Root
      id={`chat-message-${id}`}
      className={`chat-message chat-message-${role}${records?.target === id ? ' chat-message-highlight' : ''}`}
      data-message-id={id}
    >
      {role === 'user' && <span className="chat-message-author">You</span>}
      {summary && <TurnWork summary={summary} target={records?.target ?? null} anchorId={id} />}
      {stored?.attachments && <ChatSentFiles chatId={stored.chat_id} files={stored.attachments} />}
      {stored?.author === 'agent' ? (
        <Markdown text={stored.body} chat />
      ) : stored?.body ? (
        <span className="chat-owner-text">{stored.body}</span>
      ) : !stored ? (
        <MessagePrimitive.Parts />
      ) : null}
      {role === 'user' && (
        <div className="chat-message-meta">
          {when && Number.isFinite(when.valueOf()) && (
            <time className="chat-message-time" dateTime={stored!.created_at}>
              {when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
            </time>
          )}
          {stored?.turn_state === 'queued' && records && !records.readOnly && (
            <QueuedMessageUndo
              disabled={records.pending}
              onUndo={() => records.onUndoQueued(stored)}
            />
          )}
        </div>
      )}
      {records && (
        <ChatCards
          cards={records.byMessage.get(id) ?? []}
          messages={records.messages}
          chat={records.chat}
        />
      )}
    </MessagePrimitive.Root>
  );
}

function ChatComposer({
  chatId,
  role,
  running,
  pending,
  captureMentions,
  stop,
  restore,
  onRestoreApplied,
  agent,
  attachmentErrors,
  dismissAttachmentError,
  attachmentAdapter,
  onAttachmentError,
}: {
  chatId: string;
  role: string;
  running: boolean;
  pending: boolean;
  captureMentions: (mentions: MentionRef[]) => void;
  stop: () => Promise<void>;
  restore: { id: string; text: string; mentions: MentionRef[]; files: SentFile[] } | null;
  onRestoreApplied: () => void;
  agent: string;
  attachmentErrors: string[];
  dismissAttachmentError: (index: number) => void;
  attachmentAdapter: ChatAttachmentAdapter;
  onAttachmentError: (message: string) => void;
}) {
  const aui = useAui();
  const inputId = useId();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const text = useAuiState((state) => state.composer.text);
  const attachments = useAuiState((state) => state.composer.attachments);
  const drop = useAttachmentDrop();
  const [mentionCursor, setMentionCursor] = useState(0);
  const [forcedMentionCursor, setForcedMentionCursor] = useState<number | null>(null);
  const mentionQuery = /(?:^|\s)@([^\s@]*)$/.exec(text.slice(0, mentionCursor))?.[1] ?? null;
  const latestText = useRef(text);
  const restored = useRef<string | null>(null);
  useEffect(() => {
    if (restored.current === chatId) return;
    restored.current = chatId;
    const draft = readChatDraft(chatId);
    latestText.current = draft;
    setMentionCursor(draft.length);
    aui.composer.setText(draft);
  }, [aui, chatId]);
  useEffect(() => {
    latestText.current = text;
    // The mention adapter edits composer text programmatically, without an input event.
    const previous = readChatDraft(chatId);
    if (text && text !== previous) {
      const refs = retainedDraftMentions(previous, text, readChatDraftMentions(chatId));
      rememberChatDraft(chatId, text);
      rememberChatDraftMentions(chatId, refs);
    }
  }, [chatId, text]);
  useEffect(() => {
    if (!restore) return;
    const next = restoredDraftText(restore.text, latestText.current);
    latestText.current = next;
    rememberChatDraft(chatId, next);
    const nextMentions = [...restore.mentions, ...readChatDraftMentions(chatId)];
    rememberChatDraftMentions(chatId, nextMentions);
    setMentionCursor(next.length);
    aui.composer.setText(next);
    attachmentAdapter.trackRestored(restore.files);
    for (const file of restore.files)
      void aui.composer.addAttachment({
        id: file.id,
        name: file.name,
        type: file.kind === 'image' ? 'image' : 'document',
        contentType: file.mime,
        content: [
          {
            type: 'file',
            filename: file.name,
            mimeType: file.mime,
            data: file.id,
            sourceType: 'id',
          },
        ],
      });
    inputRef.current?.focus({ preventScroll: true });
    onRestoreApplied();
  }, [aui, attachmentAdapter, chatId, onRestoreApplied, restore]);
  useEffect(
    () =>
      onChatDraftAcknowledged(chatId, (sentText) => {
        if (latestText.current === sentText && !readChatDraft(chatId)) {
          latestText.current = '';
          setMentionCursor(0);
          aui.composer.setText('');
        }
      }),
    [aui, chatId],
  );
  const submit = () => {
    if ((!text.trim() && !attachments.length) || pending) return;
    if (attachments.length > CHAT_FILE_MAX_COUNT) {
      onAttachmentError('A message can hold 10 files. Remove extra files before sending.');
      return;
    }
    // Keep the draft until the POST is acknowledged. The runtime composer clears
    // before onNew, which would lose text when Docket rejects a stale version.
    if (readChatDraft(chatId) !== text) rememberChatDraft(chatId, text);
    latestText.current = text;
    const refs = readChatDraftMentions(chatId);
    const chosen = refs.filter(
      (mention, index, all) =>
        visibleMentionCount(text, mention.token) >=
          all.filter((other) => other.token === mention.token).length &&
        all.findIndex((other) => other.kind === mention.kind && other.id === mention.id) === index,
    );
    captureMentions(chosen);
    aui.composer.send();
  };
  const insertMentionTrigger = () => {
    const input = inputRef.current;
    const before = input?.selectionStart ?? text.length;
    const after = input?.selectionEnd ?? before;
    const prefix = text.slice(0, before);
    const addition = `${prefix && !/\s$/.test(prefix) ? ' ' : ''}@`;
    const next = prefix + addition + text.slice(after);
    latestText.current = next;
    setMentionCursor(before + addition.length);
    rememberChatDraft(chatId, next);
    aui.composer.setText(next, { origin: 'user' });
    input?.focus();
    setTimeout(() => {
      input?.setSelectionRange(before + addition.length, before + addition.length);
      input?.dispatchEvent(new Event('select', { bubbles: true }));
      setMentionCursor(before + addition.length);
      setForcedMentionCursor(before + addition.length);
    }, 0);
  };
  const recordInput = (input: HTMLTextAreaElement) => {
    latestText.current = input.value;
    setMentionCursor(input.selectionStart ?? input.value.length);
    setForcedMentionCursor(null);
    const previous = readChatDraft(chatId);
    if (previous !== input.value) {
      const refs = retainedDraftMentions(previous, input.value, readChatDraftMentions(chatId));
      rememberChatDraft(chatId, input.value);
      rememberChatDraftMentions(chatId, refs);
    }
  };
  return (
    <ComposerPrimitive.TriggerPopoverRoot>
      <ComposerPrimitive.Root
        className="chat-composer"
        onSubmit={(event) => event.preventDefault()}
        {...drop}
      >
        <ChatAttachmentControls
          errors={attachmentErrors}
          dismiss={dismissAttachmentError}
          sizeOf={attachmentAdapter.sizeOf}
        />
        <label htmlFor={inputId} className="sr">
          Message the {role}
        </label>
        <ComposerPrimitive.Input
          ref={inputRef}
          id={inputId}
          aria-label={`Message the ${role}`}
          placeholder={`Write a message to the ${role}`}
          rows={1}
          submitMode="none"
          onChange={(event) => recordInput(event.currentTarget)}
          onSelect={(event) => {
            const position = event.currentTarget.selectionStart ?? event.currentTarget.value.length;
            setMentionCursor(position);
            if (position !== forcedMentionCursor) setForcedMentionCursor(null);
          }}
          onInput={(event) => {
            const input = event.currentTarget;
            recordInput(input);
            input.style.height = 'auto';
            input.style.height = `${Math.min(200, input.scrollHeight)}px`;
          }}
          onKeyDown={(event) => {
            if (
              event.key === 'Enter' &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing &&
              !event.currentTarget.hasAttribute('aria-controls')
            ) {
              event.preventDefault();
              submit();
            }
          }}
        />
        <div className="chat-actions">
          <ChatAttachmentAction count={attachments.length} agent={agent} />
          <Button className="chat-mention-button" onClick={insertMentionTrigger}>
            <span aria-hidden="true">@</span> Mention
          </Button>
          <Button
            variant="primary"
            onClick={submit}
            disabled={pending || (!text.trim() && !attachments.length)}
          >
            Send
          </Button>
          {running && (
            <Button onClick={() => void stop()} size="sm">
              Stop reply
            </Button>
          )}
        </div>
        <ChatMentions
          chatId={chatId}
          query={mentionQuery}
          forcedCursor={forcedMentionCursor}
          onInserted={(mention) => {
            // Selections follow their visible token occurrences in insertion order.
            const next = [...readChatDraftMentions(chatId), mention];
            rememberChatDraftMentions(chatId, next);
            setForcedMentionCursor(null);
            setMentionCursor(
              mentionCursor - (mentionQuery?.length ?? 0) - 1 + mention.token.length + 1,
            );
          }}
        />
      </ComposerPrimitive.Root>
    </ComposerPrimitive.TriggerPopoverRoot>
  );
}

/** T9's Advisor panel can reuse this same stored-message thread with its own read route. */
export function ChatThread({ read, readOnly = false }: { read: ChatRead; readOnly?: boolean }) {
  const client = useQueryClient();
  const location = useLocation();
  const requestedMessage = new URLSearchParams(location.search).get('message');
  const target =
    requestedMessage && /^cm_[A-Za-z0-9]+$/.test(requestedMessage) ? requestedMessage : null;
  const viewRef = useRef<HTMLElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const earlierButtonRef = useRef<HTMLButtonElement>(null);
  const [awayFromLatest, setAwayFromLatest] = useState(false);
  const [width, setWidth] = useChatWidth();
  const [older, setOlder] = useState<Message[]>([]);
  const [extraCards, setExtraCards] = useState<ChatCard[]>([]);
  const [cardCursor, setCardCursor] = useState<number | null | undefined>();
  const [loadedCardPages, setLoadedCardPages] = useState(0);
  const [loadingCards, setLoadingCards] = useState(false);
  const reconciledCardRead = useRef<ChatRead | null>(null);
  const [cursor, setCursor] = useState<string | null | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [undoneIds, setUndoneIds] = useState<Set<string>>(() => new Set());
  const [restore, setRestore] = useState<{
    id: string;
    text: string;
    mentions: MentionRef[];
    files: SentFile[];
  } | null>(null);
  const [attachmentErrors, setAttachmentErrors] = useState<string[]>([]);
  const pendingMentions = useRef<MentionRef[]>([]);
  const chat = read.chat;
  const attachmentAdapter = useMemo(
    () =>
      createChatAttachmentAdapter(chat.id, (reason) =>
        setAttachmentErrors((current) => [...current, reason]),
      ),
    [chat.id],
  );
  const statusQuery = useQuery({
    queryKey: queryKeys.chatStatus(chat.id),
    queryFn: () => apiClient['chats.status']({ params: { id: chat.id } }),
    refetchOnMount: 'always',
  });
  const status = statusQuery.data;
  useRunnerExpiry(chat.id, status?.runner?.last_seen_at);
  const currentVersion = Math.max(chat.version, status?.chat.version ?? 0);
  const [chosenAgent, setChosenAgent] = useState<string | null>(null);
  const readAttempt = useRef<string | null>(null);
  const readFailures = useRef({ key: '', count: 0 });
  const exhaustedFetchAt = useRef(0);
  const nextEventRetryAt = useRef(0);
  const readRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [readRetry, setReadRetry] = useState(0);
  useEffect(
    () => () => {
      if (readRetryTimer.current) clearTimeout(readRetryTimer.current);
    },
    [],
  );
  useLayoutEffect(() => {
    if (chat.scope !== 'epic') return;
    const view = viewRef.current;
    if (!view) return;
    const fit = () => {
      const page = view.closest<HTMLElement>('.view');
      const bottomPadding = page ? parseFloat(getComputedStyle(page).paddingBottom) || 0 : 0;
      const minimumHeight = 500;
      let available = window.innerHeight - view.getBoundingClientRect().top - bottomPadding;
      if (available < minimumHeight) {
        // The epic header and oversight roll-up can be taller than the viewport.
        // Bring the tabs into view once, then keep scrolling inside the chat.
        view
          .closest('[role="tabpanel"]')
          ?.previousElementSibling?.scrollIntoView({ block: 'start' });
        available = window.innerHeight - view.getBoundingClientRect().top - bottomPadding;
      }
      view.style.setProperty('--chat-height', `${Math.max(minimumHeight, available)}px`);
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [chat.scope]);
  const messages = useMemo(() => {
    const byId = new Map(older.map((message) => [message.id, message]));
    for (const message of read.messages) byId.set(message.id, message);
    // DKT-424 orders by created_at DESC, id DESC; the transcript is ascending.
    return [...byId.values()].filter((message) => !undoneIds.has(message.id)).sort(compareMessages);
  }, [older, read.messages, undoneIds]);
  const turnWork = useMemo(() => buildTurnWork(messages, chat.role), [messages, chat.role]);
  const cards = useMemo(() => {
    const byRecord = new Map<string, ChatCard>();
    for (const card of [...extraCards, ...(read.cards ?? [])])
      byRecord.set(`${card.turn_id}:${card.kind}:${card.record_id}`, card);
    return [...byRecord.values()].sort((a, b) => a.event_seq - b.event_seq);
  }, [extraCards, read.cards]);
  const recordPlacement = useMemo(() => {
    const byMessage = new Map<string, ChatCard[]>();
    const orphan: ChatCard[] = [];
    for (const card of cards) {
      const agentMessage = [...messages]
        .reverse()
        .find(
          (message) =>
            message.turn_id === card.turn_id &&
            message.author === 'agent' &&
            message.kind === 'text',
        );
      const visible = (message: Message) => !turnWork.folded.has(message.id);
      const attachment =
        agentMessage ??
        messages.find((message) => message.id === card.source_message_id && visible(message)) ??
        [...messages]
          .reverse()
          .find((message) => message.turn_id === card.turn_id && visible(message));
      if (attachment) byMessage.set(attachment.id, [...(byMessage.get(attachment.id) ?? []), card]);
      else orphan.push(card);
    }
    return { byMessage, orphan };
  }, [cards, turnWork, messages]);
  useEffect(() => {
    if (!status?.unread_count || !status.latest_agent_message_id) return;
    // The status read can race ahead of the transcript read. Only a reply
    // present in this committed thread can clear the owner's unread signal.
    if (
      !messages.some(
        (message) => message.id === status.latest_agent_message_id && message.author === 'agent',
      )
    )
      return;
    const attempt = `${status.chat.version}/${status.latest_agent_message_id}`;
    if (readAttempt.current === attempt) {
      if (readFailures.current.count <= 3 || statusQuery.dataUpdatedAt <= exhaustedFetchAt.current)
        return;
      // After the automatic retries, a later status read may try once more.
      // Repeated heartbeat events cannot create a tight mutation loop.
      if (Date.now() < nextEventRetryAt.current) {
        if (!readRetryTimer.current)
          readRetryTimer.current = setTimeout(() => {
            readRetryTimer.current = null;
            setReadRetry((count) => count + 1);
          }, nextEventRetryAt.current - Date.now());
        return;
      }
      readFailures.current.count = 3;
    }
    readAttempt.current = attempt;
    void apiClient['chats.markRead']({
      params: { id: chat.id },
      body: {
        message_id: status.latest_agent_message_id,
        expected_version: status.chat.version,
        idempotency_key: crypto.randomUUID(),
      },
    })
      .then((result) => {
        readFailures.current = { key: '', count: 0 };
        // A newer agent reply may have arrived while this mutation was in flight.
        // Read the server count again instead of replacing it with stale zero.
        void client.invalidateQueries({ queryKey: queryKeys.chatStatus(chat.id) });
        client.setQueryData<ChatRead>(queryKeys.chat(chat.id), (current) =>
          current && current.chat.version < result.chat.version
            ? { ...current, chat: result.chat }
            : current,
        );
      })
      .catch(() => {
        const failures = readFailures.current.key === attempt ? readFailures.current.count + 1 : 1;
        readFailures.current = { key: attempt, count: failures };
        // A conflict may have come from another tab. Refresh the version before
        // each bounded retry, and use a new idempotency key for a new attempt.
        if (failures > 3) {
          exhaustedFetchAt.current = statusQuery.dataUpdatedAt;
          nextEventRetryAt.current = Date.now() + 1_000;
          return;
        }
        readRetryTimer.current = setTimeout(
          () => {
            readRetryTimer.current = null;
            void client
              .invalidateQueries({ queryKey: queryKeys.chatStatus(chat.id) })
              .finally(() => {
                readAttempt.current = null;
                setReadRetry((count) => count + 1);
              });
          },
          500 * 2 ** (failures - 1),
        );
      });
  }, [chat.id, client, messages, readRetry, status, statusQuery.dataUpdatedAt]);
  const before = cursor === undefined ? read.next_before : cursor;
  const running = chat.status === 'running';
  const stoppable = running || chat.status === 'queued';
  const closed = readOnly;
  const messageById = useMemo(
    () => new Map(messages.map((message) => [message.id, message])),
    [messages],
  );
  const role =
    chat.scope === 'advisor' ? 'advisor' : chat.role === 'producer' ? 'producer' : 'planner';
  const liveTurn = liveTurnDetails(messages, status?.chat.status === 'running');
  const interruptedRecorded = messages.some(
    (message) =>
      message.turn_id === status?.chat.retry_turn_id &&
      message.kind === 'line' &&
      /^Interrupted\b/.test(message.body),
  );
  const workingAgents = status?.runner?.agents ?? [];
  const defaultAgent = status?.default_agent;
  const working = (state: string) => ['configured', 'ready', 'auth_unknown'].includes(state);
  const selectedAgent =
    chosenAgent ??
    (chat.status === 'empty'
      ? workingAgents.some((agent) => agent.name === defaultAgent && working(agent.state))
        ? defaultAgent
        : workingAgents.find((agent) => working(agent.state))?.name
      : (chat.agent ?? defaultAgent)) ??
    '';

  const refreshConflict = useCallback(
    async (cause: unknown) => {
      const conflict = await handleMutationError(cause, { refetch: [] });
      if (conflict) {
        // The event that changed the version may have been missed while offline.
        // One fallback read lets the kept draft use the current version on retry.
        try {
          await client.invalidateQueries({ queryKey: queryKeys.chat(chat.id) });
        } catch {
          // Keep the draft and conflict message if the read is still unavailable.
        }
      }
      return conflict;
    },
    [chat.id, client],
  );

  const send = useCallback(
    async (message: {
      content: readonly { type: string; text?: string }[];
      attachments?: readonly {
        name: string;
        type: string;
        contentType?: string;
        file?: File;
        content: readonly { type: string; data?: string; mimeType?: string }[];
      }[];
    }) => {
      const mentions = pendingMentions.current;
      pendingMentions.current = [];
      const submittedText = textOf(message);
      const body = submittedText.trim();
      const ids = attachmentIds(message);
      if ((!body && !ids.length) || closed) return;
      const sentRevision = draftRevision(chat.id);
      setPending(true);
      setError(null);
      let result: Awaited<ReturnType<(typeof apiClient)['chats.send']>>;
      try {
        result = await apiClient['chats.send']({
          params: { id: chat.id },
          body: {
            body,
            attachment_ids: ids,
            ...(mentions.length
              ? { mentions: mentions.map(({ kind, id, token }) => ({ kind, id, token })) }
              : {}),
            ...(chat.version === 0 && selectedAgent ? { agent: selectedAgent } : {}),
            expected_version: currentVersion,
            idempotency_key: crypto.randomUUID(),
          },
        });
      } catch (cause) {
        const conflict = await refreshConflict(cause);
        setRestore({
          id: `failed-${crypto.randomUUID()}`,
          text: submittedText,
          mentions: [],
          files: (message.attachments ?? []).flatMap((attachment) =>
            attachment.content
              .filter((part) => part.type === 'file' && ids.includes(part.data ?? ''))
              .map((part) => ({
                id: part.data!,
                name: attachment.name,
                mime: part.mimeType ?? attachment.contentType ?? 'application/octet-stream',
                size: attachment.file?.size ?? attachmentAdapter.sizeOf(part.data!) ?? 0,
                kind:
                  attachment.type === 'image'
                    ? ('image' as const)
                    : (part.mimeType ?? attachment.contentType) === 'application/pdf'
                      ? ('pdf' as const)
                      : ('text' as const),
              })),
          ),
        });
        setError(
          conflict
            ? 'Chat changed. Review the latest messages, then send again.'
            : cause instanceof ApiError && cause.code === 'validation'
              ? cause.message
              : 'Could not send the message. Try again.',
        );
        throw cause;
      } finally {
        setPending(false);
      }
      attachmentAdapter.markSent(ids);
      forgetAcknowledgedDraft(chat.id, submittedText, sentRevision);
      // The POST is acknowledged. A later cache/read failure must never turn
      // this into a failed mutation or invite a retry with a fresh key.
      try {
        client.setQueryData<ChatRead>(queryKeys.chat(chat.id), (current) => {
          if (!current || current.chat.version > result.chat.version) return current;
          if (current.messages.some((item) => item.id === result.message.id)) return current;
          const all = [
            { ...result.message, turn_state: result.turn.state },
            ...current.messages,
          ].sort((a, b) => compareMessages(b, a));
          return {
            ...current,
            chat: result.chat,
            messages: all,
            next_before: all.length > 50 ? all[49]!.id : current.next_before,
          };
        });
      } catch {
        setError('Message sent. The chat will update when the connection recovers.');
      }
      toastSuccess('Message sent.', result.mutation_id);
    },
    [
      attachmentAdapter,
      chat.id,
      chat.version,
      client,
      closed,
      currentVersion,
      refreshConflict,
      selectedAgent,
    ],
  );
  const stop = useCallback(async () => {
    setError(null);
    try {
      const result = await apiClient['chats.stop']({
        params: { id: chat.id },
        body: { expected_version: currentVersion, idempotency_key: crypto.randomUUID() },
      });
      toastSuccess('Reply stopped.', result.mutation_id);
    } catch (cause) {
      const conflict = await refreshConflict(cause);
      setError(
        conflict
          ? 'Chat changed. Review the latest messages, then stop again.'
          : 'Could not stop the reply. Try again.',
      );
    }
  }, [chat.id, currentVersion, refreshConflict]);
  const undoQueued = async (message: Message) => {
    if (pending || closed) return;
    setPending(true);
    setError(null);
    try {
      const removed = await apiClient['chats.deleteMessage']({
        params: { id: chat.id, messageId: message.id },
        body: { expected_version: currentVersion, idempotency_key: crypto.randomUUID() },
      });
      setUndoneIds((current) => new Set(current).add(message.id));
      setOlder((current) => current.filter((item) => item.id !== message.id));
      client.setQueryData<ChatRead>(queryKeys.chat(chat.id), (current) =>
        current
          ? { ...current, messages: current.messages.filter((item) => item.id !== message.id) }
          : current,
      );
      let restoredMentions: MentionRef[] = [];
      try {
        const refs: unknown = JSON.parse(message.ref_json ?? '[]');
        if (Array.isArray(refs))
          restoredMentions = refs.filter(
            (ref): ref is MentionRef =>
              !!ref &&
              typeof ref === 'object' &&
              (ref.kind === 'file' || ref.kind === 'ticket' || ref.kind === 'document') &&
              typeof ref.id === 'string' &&
              typeof ref.token === 'string' &&
              message.body.includes(ref.token),
          );
      } catch {
        // Older messages have no saved mention tokens.
      }
      setRestore({
        id: message.id,
        text: message.body,
        mentions: restoredMentions,
        files: removed.attachments ?? [],
      });
      void client.invalidateQueries({ queryKey: queryKeys.chatStatus(chat.id) });
      void client.invalidateQueries({ queryKey: queryKeys.chat(chat.id) });
    } catch (cause) {
      const conflict = await refreshConflict(cause);
      const latest = client
        .getQueryData<ChatRead>(queryKeys.chat(chat.id))
        ?.messages.find((item) => item.id === message.id);
      setError(
        conflict && latest?.turn_state !== 'queued'
          ? 'Too late to undo. The agent already has this message.'
          : conflict
            ? 'Chat changed. Review the latest message, then undo again.'
            : 'Could not undo the message. Try again.',
      );
    } finally {
      setPending(false);
    }
  };
  const loadEarlier = useCallback(async () => {
    if (!before) return;
    setError(null);
    try {
      const page = await apiClient['chats.messages']({
        params: { id: chat.id },
        query: { before },
      });
      if (page.next_before === null && document.activeElement === earlierButtonRef.current)
        logRef.current?.focus({ preventScroll: true });
      setOlder((current) => {
        const byId = new Map(current.map((message) => [message.id, message]));
        for (const message of page.messages)
          if (!byId.has(message.id)) byId.set(message.id, message);
        return [...byId.values()];
      });
      setCursor(page.next_before);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load earlier messages.');
      throw cause;
    }
  }, [before, chat.id]);
  const loadingTarget = useRef(false);
  const scrolledTarget = useRef<string | null>(null);
  useEffect(() => {
    if (!target) {
      scrolledTarget.current = null;
      return;
    }
    const scrollToTarget = () => {
      const element = document.getElementById(`chat-message-${target}`);
      if (!element) return false;
      if (scrolledTarget.current !== target) {
        element.scrollIntoView?.({ block: 'center' });
        scrolledTarget.current = target;
      }
      return true;
    };
    if (scrollToTarget()) return;
    if (messages.some((message) => message.id === target)) {
      // assistant-ui commits its external-store rows after the parent render.
      const log = viewRef.current?.querySelector('.chat-log');
      if (!log) return;
      const observer = new MutationObserver(() => {
        if (scrollToTarget()) observer.disconnect();
      });
      observer.observe(log, { childList: true, subtree: true });
      return () => observer.disconnect();
    }
    if (!before || loadingTarget.current) return;
    loadingTarget.current = true;
    void loadEarlier()
      .catch(() => undefined)
      .finally(() => {
        loadingTarget.current = false;
      });
  }, [before, loadEarlier, messages, target]);
  const moreCards = cardCursor === undefined ? read.cards_next_after : cardCursor;
  const loadMoreCards = async () => {
    if (!moreCards || loadingCards) return;
    setLoadingCards(true);
    try {
      const page = await apiClient['chats.messages']({
        params: { id: chat.id },
        query: { cards_after: moreCards },
      });
      setExtraCards((current) => [...current, ...page.cards]);
      setCardCursor(page.cards_next_after);
      setLoadedCardPages((count) => count + 1);
      reconciledCardRead.current = read;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load more records.');
    } finally {
      setLoadingCards(false);
    }
  };
  useEffect(() => {
    if (!loadedCardPages || reconciledCardRead.current === read) return;
    reconciledCardRead.current = read;
    setLoadingCards(true);
    let cancelled = false;
    const refresh = async () => {
      const refreshed: ChatCard[] = [];
      let after = read.cards_next_after;
      for (let pageIndex = 0; pageIndex < loadedCardPages && after; pageIndex++) {
        const page = await apiClient['chats.messages']({
          params: { id: chat.id },
          query: { cards_after: after },
        });
        refreshed.push(...page.cards);
        after = page.cards_next_after;
      }
      if (cardCursor === null && read.cards_next_after) {
        // The loaded pages can change in place, while new records can arrive
        // beyond the last one already shown.
        const newest = cards.at(-1)?.event_seq ?? 0;
        const page = await apiClient['chats.messages']({
          params: { id: chat.id },
          query: { cards_after: newest },
        });
        refreshed.push(...page.cards);
        after = page.cards_next_after;
      }
      if (!cancelled) {
        setExtraCards((current) => {
          if (!read.cards_next_after) return [];
          const byRecord = new Map<string, ChatCard>();
          for (const card of [...current, ...refreshed])
            byRecord.set(`${card.turn_id}:${card.kind}:${card.record_id}`, card);
          return [...byRecord.values()];
        });
        setCardCursor(after);
      }
    };
    void refresh()
      .catch((cause: unknown) => {
        if (!cancelled)
          setError(cause instanceof Error ? cause.message : 'Could not refresh records.');
      })
      .finally(() => {
        if (!cancelled) setLoadingCards(false);
      });
    return () => {
      cancelled = true;
    };
  }, [cardCursor, cards, chat.id, loadedCardPages, read]);

  const runtime = useExternalStoreRuntime<Message>({
    messages,
    convertMessage,
    isRunning: running,
    isDisabled: closed,
    isSendDisabled: pending,
    hasEarlier: !!before,
    onLoadEarlier: loadEarlier,
    onNew: send,
    onCancel: stop,
    adapters: { attachments: attachmentAdapter },
  });
  const selectAgent = async (agent: string) => {
    if (chat.status === 'empty') {
      setChosenAgent(agent);
      return;
    }
    setPending(true);
    setError(null);
    try {
      const result = await apiClient['chats.selectAgent']({
        params: { id: chat.id },
        body: { agent, expected_version: currentVersion, idempotency_key: crypto.randomUUID() },
      });
      setChosenAgent(null);
      client.setQueryData<ChatRead>(queryKeys.chat(chat.id), (current) =>
        current && current.chat.version <= result.chat.version
          ? { ...current, chat: result.chat }
          : current,
      );
      client.setQueryData(queryKeys.chatStatus(chat.id), (current: typeof status) =>
        current && current.chat.version <= result.chat.version
          ? { ...current, chat: result.chat }
          : current,
      );
    } catch (cause) {
      const conflict = await refreshConflict(cause);
      setError(
        conflict
          ? 'Chat changed. Choose an agent again.'
          : 'Could not change the agent. Try again.',
      );
    } finally {
      setPending(false);
    }
  };
  const retrySignedOut = async () => {
    const turn = status?.chat.retry_turn_id;
    if (!turn || pending) return;
    setPending(true);
    setError(null);
    try {
      let version = currentVersion;
      if (status?.chat.status === 'failed' && !chat.agent && selectedAgent) {
        const selected = await apiClient['chats.selectAgent']({
          params: { id: chat.id },
          body: {
            agent: selectedAgent,
            expected_version: version,
            idempotency_key: crypto.randomUUID(),
          },
        });
        version = selected.chat.version;
        client.setQueryData<ChatRead>(queryKeys.chat(chat.id), (current) =>
          current && current.chat.version <= selected.chat.version
            ? { ...current, chat: selected.chat }
            : current,
        );
      }
      await apiClient['chats.retry']({
        params: { id: chat.id, turn },
        body: { expected_version: version, idempotency_key: crypto.randomUUID() },
      });
      logRef.current?.focus({ preventScroll: true });
      await Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.chat(chat.id) }),
        client.invalidateQueries({ queryKey: queryKeys.chatStatus(chat.id) }),
      ]);
    } catch (cause) {
      const conflict = await refreshConflict(cause);
      setError(
        conflict
          ? 'Chat changed. Review the latest turn, then retry.'
          : 'Could not retry the reply. Try again.',
      );
    } finally {
      setPending(false);
    }
  };
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <StoredMessageContext.Provider value={messageById}>
        <RecordCardsContext.Provider
          value={{
            ...recordPlacement,
            messages,
            chat,
            target,
            ...turnWork,
            pending,
            readOnly: closed,
            retryTurnId: status?.chat.retry_turn_id ?? null,
            onRetry: () => void retrySignedOut(),
            onUndoQueued: (message) => void undoQueued(message),
          }}
        >
          <section
            ref={viewRef}
            className={`chat-view${chat.scope === 'epic' ? ' chat-view-epic' : ''}${chat.scope === 'epic' && width === 'full' ? ' chat-view-full' : ''}`}
            aria-label={chat.scope === 'advisor' ? 'Advisor chat' : 'Epic chat'}
          >
            <header className="chat-heading">
              <h2>Chat with the {role}</h2>
              <p className="chat-scope">
                {chat.scope === 'epic'
                  ? 'Plans and runs this epic.'
                  : `Knows the whole ${chat.project_key} project. Use it any time, also while an epic's chat is working.`}
              </p>
              {chat.scope === 'epic' && <ChatWidth value={width} onChange={setWidth} />}
              {status && (
                <div className="chat-agent-controls">
                  {(status.chat.cost_usd ?? chat.cost_usd) != null && (
                    <span className="chat-total" title="Estimated from reported agent usage">
                      About {formatChatCost(status.chat.cost_usd ?? chat.cost_usd)} so far
                    </span>
                  )}
                  <AgentPicker
                    agents={workingAgents}
                    value={selectedAgent}
                    disabled={closed || pending}
                    onChange={(agent) => void selectAgent(agent)}
                  />
                </div>
              )}
            </header>
            <ThreadPrimitive.Root className="chat-thread">
              <div className="chat-log-wrap">
                <ThreadPrimitive.Viewport
                  ref={logRef}
                  className="chat-log"
                  role="region"
                  aria-label="Chat messages"
                  tabIndex={0}
                  aria-live="polite"
                  onScroll={(event) => {
                    const log = event.currentTarget;
                    setAwayFromLatest(log.scrollHeight - log.scrollTop - log.clientHeight > 60);
                  }}
                >
                  {before && (
                    <ThreadPrimitive.LoadEarlier ref={earlierButtonRef} className="btn">
                      Show earlier messages
                    </ThreadPrimitive.LoadEarlier>
                  )}
                  {messages.length === 0 && (
                    <p className="chat-empty">Start a chat with the {role}.</p>
                  )}
                  {before && recordPlacement.orphan.length > 0 && (
                    <section className="chat-earlier-records" aria-label="Earlier records">
                      <h3>Earlier records</h3>
                      <ChatCards cards={recordPlacement.orphan} messages={messages} chat={chat} />
                    </section>
                  )}
                  <ThreadPrimitive.Messages
                    components={{ UserMessage: ChatMessageRow, AssistantMessage: ChatMessageRow }}
                  />
                  {!before && (
                    <ChatCards cards={recordPlacement.orphan} messages={messages} chat={chat} />
                  )}
                  {moreCards && (
                    <Button size="sm" disabled={loadingCards} onClick={() => void loadMoreCards()}>
                      Show more records
                    </Button>
                  )}
                  {status &&
                    status.chat.status !== 'failed' &&
                    !(status.chat.status === 'interrupted' && interruptedRecorded) && (
                      <ChatStatus
                        chat={status.chat}
                        role={role}
                        startedAt={liveTurn.startedAt}
                        latestTool={liveTurn.latestTool}
                        onStop={closed ? undefined : () => void stop()}
                        onRetry={closed ? undefined : () => void retrySignedOut()}
                        retryDisabled={pending}
                      />
                    )}
                </ThreadPrimitive.Viewport>
                {awayFromLatest && (
                  <Button
                    className="chat-go-latest"
                    size="sm"
                    onClick={() =>
                      logRef.current?.scrollTo({
                        top: logRef.current.scrollHeight,
                        behavior: 'smooth',
                      })
                    }
                  >
                    Go to latest
                  </Button>
                )}
              </div>
              {error && (
                <p className="chat-error" role="alert">
                  {error}
                </p>
              )}
              {status &&
                (status.chat.status === 'failed' ||
                  !status.runner ||
                  !workingAgents.some((agent) =>
                    ['ready', 'configured', 'auth_unknown'].includes(agent.state),
                  ) ||
                  workingAgents.some((agent) => agent.state === 'signed_out')) && (
                  <div className="chat-outside-state">
                    {status.chat.status === 'failed' && (
                      <ChatStatus
                        chat={status.chat}
                        role={role}
                        onRetry={closed ? undefined : () => void retrySignedOut()}
                        retryDisabled={
                          pending ||
                          !workingAgents.some(
                            (agent) =>
                              agent.name === selectedAgent &&
                              ['ready', 'configured', 'auth_unknown'].includes(agent.state),
                          )
                        }
                      />
                    )}
                    <ChatAvailability
                      runnerRunning={!!status.runner}
                      agents={workingAgents}
                      reportedSignOutReason={status.chat.wait_reason}
                    />
                  </div>
                )}
              {closed ? (
                <p className="chat-closed">This epic’s chat is read only.</p>
              ) : (
                <ChatComposer
                  chatId={chat.id}
                  role={role}
                  running={stoppable && (!status || status.chat.status === 'idle')}
                  pending={pending}
                  captureMentions={(mentions) => {
                    pendingMentions.current = mentions;
                  }}
                  stop={stop}
                  restore={restore}
                  onRestoreApplied={() => setRestore(null)}
                  agent={selectedAgent}
                  attachmentErrors={attachmentErrors}
                  attachmentAdapter={attachmentAdapter}
                  onAttachmentError={(message) =>
                    setAttachmentErrors((current) =>
                      current.includes(message) ? current : [...current, message],
                    )
                  }
                  dismissAttachmentError={(index) =>
                    setAttachmentErrors((current) => current.filter((_, i) => i !== index))
                  }
                />
              )}
            </ThreadPrimitive.Root>
          </section>
        </RecordCardsContext.Provider>
      </StoredMessageContext.Provider>
    </AssistantRuntimeProvider>
  );
}
