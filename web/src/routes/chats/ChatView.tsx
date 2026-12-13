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
import { Button, ErrorState, Skeleton } from '../../components/kit';
import { queryKeys } from '../../lib/api';
import { handleMutationError, toastSuccess } from '../../lib/undo';
import { AgentPicker } from './AgentPicker';
import { ChatStatus } from './ChatStatus';
import { ChatCards, type ChatCard } from './ChatCards';
import { useRunnerExpiry } from './useRunnerExpiry';
import { formatChatCost, formatTurnUsage } from './chatCost';
import { Markdown } from '../shared/Markdown';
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
    .join('')
    .trim();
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
type LineBlock = { kind: 'tools'; lines: string[] } | { kind: 'text'; text: string };
const LineBlocksContext = createContext(new Map<string, LineBlock[]>());

function isToolLine(line: string): boolean {
  return line.startsWith('used tool ') || line === 'used a tool';
}

/** Split runner-written line messages for display without changing stored messages. */
function groupToolLines(messages: Message[]): Map<string, LineBlock[]> {
  const blocks = new Map<string, LineBlock[]>();
  let prior: { turn: string | null; block: Extract<LineBlock, { kind: 'tools' }> } | null = null;
  for (const message of messages) {
    if (message.kind !== 'line') {
      prior = null;
      continue;
    }
    const own: LineBlock[] = [];
    blocks.set(message.id, own);
    for (const line of message.body
      .split(/\r?\n/)
      .map((part) => part.trim())
      .filter(Boolean)) {
      if (isToolLine(line)) {
        if (prior && prior.turn === message.turn_id && message.turn_id) {
          prior.block.lines.push(line);
        } else {
          const block: Extract<LineBlock, { kind: 'tools' }> = { kind: 'tools', lines: [line] };
          own.push(block);
          prior = { turn: message.turn_id, block };
        }
      } else {
        own.push({ kind: 'text', text: line });
        prior = null;
      }
    }
  }
  return blocks;
}
const RecordCardsContext = createContext<{
  byMessage: Map<string, ChatCard[]>;
  messages: Message[];
  chat: ChatRead['chat'];
  target: string | null;
} | null>(null);

function turnTrigger(json: string | null | undefined): string | null {
  if (!json) return 'Started by Docket';
  let triggers: unknown;
  try {
    triggers = JSON.parse(json);
  } catch {
    return 'Started by Docket';
  }
  if (!Array.isArray(triggers)) return 'Started by Docket';
  const descriptions = triggers.flatMap((trigger: unknown) => {
    if (!trigger || typeof trigger !== 'object' || !('type' in trigger))
      return ['Started by Docket'];
    if (trigger.type === 'owner_message') return ['Your message'];
    if (trigger.type === 'planning_request') return ['Start planning'];
    if (trigger.type !== 'wake' || !('events' in trigger) || !Array.isArray(trigger.events))
      return ['Started by Docket'];
    const events = trigger.events.flatMap((event: unknown) => {
      if (!event || typeof event !== 'object') return [];
      const item = 'item_id' in event && typeof event.item_id === 'string' ? event.item_id : '';
      const reason =
        'reason' in event && typeof event.reason === 'string'
          ? event.reason.replace(/_/g, ' ')
          : 'type' in event && typeof event.type === 'string'
            ? event.type.replace(/[._]/g, ' ')
            : 'Event';
      return [`${item && !reason.includes(item) ? `${item} ` : ''}${reason}`];
    });
    return events.length ? [`Woke for: ${events.join('; ')}`] : ['Started by Docket'];
  });
  return descriptions.length ? descriptions.join('; ') : 'Started by Docket';
}

function ChatMessageRow() {
  const id = useAuiState((state) => state.message.id);
  const role = useAuiState((state) => state.message.role);
  const stored = useContext(StoredMessageContext).get(id);
  const lineBlocks = useContext(LineBlocksContext);
  const blocks = lineBlocks.get(id);
  const records = useContext(RecordCardsContext);
  const chatRole =
    stored?.turn_role && ['advisor', 'planner', 'producer'].includes(stored.turn_role)
      ? stored.turn_role
      : records?.chat.scope === 'advisor'
        ? 'advisor'
        : records?.chat.role;
  const author =
    stored?.author === 'docket'
      ? 'Docket'
      : role === 'user'
        ? 'You'
        : chatRole
          ? `${chatRole[0]!.toUpperCase()}${chatRole.slice(1)}`
          : 'Agent';
  const when = stored?.created_at ? new Date(stored.created_at) : null;
  const firstAgentMessage =
    stored?.author === 'agent' &&
    stored.turn_id &&
    stored.id === stored.turn_first_agent_message_id;
  const trigger = firstAgentMessage ? turnTrigger(stored.turn_trigger_json) : null;
  const turnMessages = records?.messages.filter(
    (other) => other.author === 'agent' && other.turn_id && other.turn_id === stored?.turn_id,
  );
  const footerTarget =
    turnMessages?.filter((other) => other.kind === 'text').at(-1) ??
    turnMessages
      ?.filter((other) => other.kind === 'line' && lineBlocks.get(other.id)?.length)
      .at(-1);
  const footerSource = [...(turnMessages ?? [])].reverse().find((other) => other.turn_ended_at);
  const finalAgentMessage = stored?.id === footerTarget?.id && !!footerSource;
  let usage: {
    used?: number;
    input_tokens?: number;
    output_tokens?: number;
    cost_usd?: number | null;
  } | null = null;
  if (finalAgentMessage && footerSource?.turn_usage_json) {
    try {
      usage = JSON.parse(footerSource.turn_usage_json) as typeof usage;
    } catch {
      /* Stored older turns may have no usage. */
    }
  }
  const duration =
    footerSource?.turn_started_at && footerSource.turn_ended_at
      ? Math.max(
          0,
          Math.round(
            (Date.parse(footerSource.turn_ended_at) - Date.parse(footerSource.turn_started_at)) /
              1000,
          ),
        )
      : null;
  const footer = finalAgentMessage && (
    <p className="chat-turn-footer">
      {footerSource?.turn_agent ?? 'Agent'}
      {footerSource?.turn_model ? ` · ${footerSource.turn_model}` : ''}
      {' · '}
      {formatTurnUsage(usage, footerSource?.turn_cost_usd)}
      {duration != null && Number.isFinite(duration) ? ` · ${duration} s` : ''}
    </p>
  );
  if (stored?.kind === 'line') {
    if (!blocks?.length) return null;
    return (
      <MessagePrimitive.Root
        id={`chat-message-${id}`}
        className="chat-message chat-message-line"
        data-message-id={id}
      >
        {trigger && <span className="chat-message-trigger">{trigger}</span>}
        {blocks.map((block, index) =>
          block.kind === 'tools' ? (
            <details className="chat-tool-group" key={index}>
              <summary>{`Used ${block.lines.length} ${block.lines.length === 1 ? 'tool' : 'tools'}`}</summary>
              <ul>
                {block.lines.map((line, lineIndex) => (
                  <li key={lineIndex}>{line}</li>
                ))}
              </ul>
            </details>
          ) : (
            <span key={index}>{block.text}</span>
          ),
        )}
        {footer}
      </MessagePrimitive.Root>
    );
  }
  return (
    <MessagePrimitive.Root
      id={`chat-message-${id}`}
      className={`chat-message chat-message-${role}${records?.target === id ? ' chat-message-highlight' : ''}`}
      data-message-id={id}
    >
      <span className="chat-message-author">{author}</span>
      {stored?.author === 'agent' && (stored.turn_agent || stored.turn_model) && (
        <span className="chat-message-agent">
          {[stored.turn_agent, stored.turn_model].filter(Boolean).join(' · ')}
        </span>
      )}
      {when && Number.isFinite(when.valueOf()) && (
        <time className="chat-message-time" dateTime={stored!.created_at}>
          {when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
        </time>
      )}
      {trigger && <p className="chat-message-trigger">{trigger}</p>}
      {stored?.author === 'agent' ? (
        <Markdown text={stored.body} chat />
      ) : stored ? (
        <span className="chat-owner-text">{stored.body}</span>
      ) : (
        <MessagePrimitive.Parts />
      )}
      {footer}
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
  role,
  running,
  pending,
  send,
  stop,
}: {
  role: string;
  running: boolean;
  pending: boolean;
  send: (message: { content: readonly { type: string; text?: string }[] }) => Promise<void>;
  stop: () => Promise<void>;
}) {
  const aui = useAui();
  const inputId = useId();
  const text = useAuiState((state) => state.composer.text);
  const latestText = useRef(text);
  useEffect(() => {
    latestText.current = text;
  }, [text]);
  const submit = () => {
    if (!text.trim() || pending) return;
    // Keep the draft until the POST is acknowledged. The runtime composer clears
    // before onNew, which would lose text when Docket rejects a stale version.
    void send({ content: [{ type: 'text', text }] })
      .then(() => {
        if (latestText.current === text) aui.composer.setText('');
      })
      .catch(() => undefined);
  };
  return (
    <ComposerPrimitive.Root className="chat-composer" onSubmit={(event) => event.preventDefault()}>
      <label htmlFor={inputId}>Message the {role}</label>
      <ComposerPrimitive.Input
        id={inputId}
        aria-label={`Message the ${role}`}
        placeholder="Write a message"
        rows={3}
        submitMode="none"
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submit();
          }
        }}
      />
      <div className="chat-actions">
        <Button variant="primary" onClick={submit} disabled={pending || !text.trim()}>
          Send
        </Button>
        {running && (
          <Button onClick={() => void stop()} size="sm">
            Stop reply
          </Button>
        )}
      </div>
    </ComposerPrimitive.Root>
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
  const [older, setOlder] = useState<Message[]>([]);
  const [extraCards, setExtraCards] = useState<ChatCard[]>([]);
  const [cardCursor, setCardCursor] = useState<number | null | undefined>();
  const [loadedCardPages, setLoadedCardPages] = useState(0);
  const [loadingCards, setLoadingCards] = useState(false);
  const reconciledCardRead = useRef<ChatRead | null>(null);
  const [cursor, setCursor] = useState<string | null | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const chat = read.chat;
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
    return [...byId.values()].sort(compareMessages);
  }, [older, read.messages]);
  const lineBlocks = useMemo(() => groupToolLines(messages), [messages]);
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
      const visible = (message: Message) =>
        message.kind !== 'line' || Boolean(lineBlocks.get(message.id)?.length);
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
  }, [cards, lineBlocks, messages]);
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
    async (message: { content: readonly { type: string; text?: string }[] }) => {
      const body = textOf(message);
      if (!body || closed) return;
      setPending(true);
      setError(null);
      let result: Awaited<ReturnType<(typeof apiClient)['chats.send']>>;
      try {
        result = await apiClient['chats.send']({
          params: { id: chat.id },
          body: {
            body,
            ...(chat.version === 0 && selectedAgent ? { agent: selectedAgent } : {}),
            expected_version: currentVersion,
            idempotency_key: crypto.randomUUID(),
          },
        });
      } catch (cause) {
        const conflict = await refreshConflict(cause);
        setError(
          conflict
            ? 'Chat changed. Review the latest messages, then send again.'
            : 'Could not send the message. Try again.',
        );
        throw cause;
      } finally {
        setPending(false);
      }
      // The POST is acknowledged. A later cache/read failure must never turn
      // this into a failed mutation or invite a retry with a fresh key.
      try {
        client.setQueryData<ChatRead>(queryKeys.chat(chat.id), (current) => {
          if (!current || current.chat.version > result.chat.version) return current;
          if (current.messages.some((item) => item.id === result.message.id)) return current;
          const all = [result.message, ...current.messages].sort((a, b) => compareMessages(b, a));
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
    [chat.id, chat.version, client, closed, currentVersion, refreshConflict, selectedAgent],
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
  const loadEarlier = useCallback(async () => {
    if (!before) return;
    setError(null);
    try {
      const page = await apiClient['chats.messages']({
        params: { id: chat.id },
        query: { before },
      });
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
      if (!chat.agent && selectedAgent) {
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
        <LineBlocksContext.Provider value={lineBlocks}>
          <RecordCardsContext.Provider value={{ ...recordPlacement, messages, chat, target }}>
            <section
              ref={viewRef}
              className={`chat-view${chat.scope === 'epic' ? ' chat-view-epic' : ''}`}
              aria-label={chat.scope === 'advisor' ? 'Advisor chat' : 'Epic chat'}
            >
              <header
                className={`chat-heading${status?.chat.status === 'failed' ? ' chat-heading-failed' : ''}`}
              >
                <h2>Chat with the {role}</h2>
                <span className="chat-total" title="Estimated from reported agent usage">
                  Chat total: {formatChatCost(status?.chat.cost_usd ?? chat.cost_usd)}
                </span>
                {status && (
                  <>
                    <ChatStatus
                      chat={status.chat}
                      role={role}
                      runnerRunning={!!status.runner}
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
                    <AgentPicker
                      agents={workingAgents}
                      value={selectedAgent}
                      empty={chat.status === 'empty'}
                      disabled={closed || pending}
                      reportedSignOutReason={
                        status.chat.status === 'failed' ? status.chat.wait_reason : null
                      }
                      onChange={(agent) => void selectAgent(agent)}
                    />
                  </>
                )}
              </header>
              <ThreadPrimitive.Root className="chat-thread">
                <ThreadPrimitive.Viewport
                  className="chat-log"
                  role="region"
                  aria-label="Chat messages"
                  tabIndex={0}
                  aria-live="polite"
                >
                  <ThreadPrimitive.LoadEarlier className="btn">
                    Show earlier messages
                  </ThreadPrimitive.LoadEarlier>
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
                </ThreadPrimitive.Viewport>
                {error && (
                  <p className="chat-error" role="alert">
                    {error}
                  </p>
                )}
                {closed ? (
                  <p className="chat-closed">This epic’s chat is read only.</p>
                ) : (
                  <ChatComposer
                    role={role}
                    running={stoppable}
                    pending={pending}
                    send={send}
                    stop={stop}
                  />
                )}
              </ThreadPrimitive.Root>
            </section>
          </RecordCardsContext.Provider>
        </LineBlocksContext.Provider>
      </StoredMessageContext.Provider>
    </AssistantRuntimeProvider>
  );
}
