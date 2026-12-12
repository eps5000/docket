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
import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { apiClient } from '../../app/queryClient';
import { Button, ErrorState, Skeleton } from '../../components/kit';
import { queryKeys } from '../../lib/api';
import { handleMutationError, toastSuccess } from '../../lib/undo';
import './chats.css';

type ChatRead = Awaited<ReturnType<(typeof apiClient)['chats.epic']>>;
type Message = ChatRead['messages'][number];

/** The same stable id is used by the empty read, the first send, and chat.updated. */
const epicChatId = (epicId: string) => `ch_e_${epicId}`;

export function ChatView({ epicId, epicStatus }: { epicId: string; epicStatus: string }) {
  const chatId = epicChatId(epicId);
  const query = useQuery({
    queryKey: queryKeys.chat(chatId),
    queryFn: () => apiClient['chats.epic']({ params: { id: epicId } }),
    refetchOnMount: 'always',
  });
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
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

const StoredMessageContext = createContext(new Map<string, Message>());

function ChatMessageRow() {
  const id = useAuiState((state) => state.message.id);
  const role = useAuiState((state) => state.message.role);
  const stored = useContext(StoredMessageContext).get(id);
  const author = stored?.author === 'docket' ? 'Docket' : role === 'user' ? 'You' : 'Docket agent';
  const when = stored?.created_at ? new Date(stored.created_at) : null;
  return (
    <MessagePrimitive.Root className={`chat-message chat-message-${role}`} data-message-id={id}>
      <span className="chat-message-author">{author}</span>
      {when && Number.isFinite(when.valueOf()) && (
        <time className="chat-message-time" dateTime={stored!.created_at}>
          {when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
        </time>
      )}
      <MessagePrimitive.Parts />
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
  const text = useAuiState((state) => state.composer.text);
  const submit = () => {
    if (!text.trim() || pending) return;
    if (running) {
      // Docket queues owner messages during a turn; assistant-ui's default
      // composer blocks sends while running unless its own queue is enabled.
      void send({ content: [{ type: 'text', text }] })
        .then(() => aui.composer.setText(''))
        .catch(() => undefined);
    } else {
      void aui.composer.send();
    }
  };
  return (
    <ComposerPrimitive.Root className="chat-composer" onSubmit={(event) => event.preventDefault()}>
      <label htmlFor="chat-composer-input">Message the {role}</label>
      <ComposerPrimitive.Input
        id="chat-composer-input"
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
  const [older, setOlder] = useState<Message[]>([]);
  const [cursor, setCursor] = useState<string | null | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const chat = read.chat;
  const messages = useMemo(() => {
    const seen = new Set<string>();
    // DKT-424 pages newest-first; the transcript and external runtime need oldest-first.
    return [...older, ...[...read.messages].reverse()].filter((message) => {
      if (seen.has(message.id)) return false;
      seen.add(message.id);
      return true;
    });
  }, [older, read.messages]);
  const before = cursor === undefined ? read.next_before : cursor;
  const running = chat.status === 'running';
  const stoppable = running || chat.status === 'queued';
  const closed = readOnly;
  const messageById = useMemo(
    () => new Map(messages.map((message) => [message.id, message])),
    [messages],
  );

  const refresh = useCallback(async () => {
    await client.invalidateQueries({ queryKey: queryKeys.chat(chat.id) });
  }, [chat.id, client]);
  const send = useCallback(
    async (message: { content: readonly { type: string; text?: string }[] }) => {
      const body = textOf(message);
      if (!body || closed) return;
      setPending(true);
      setError(null);
      try {
        const result = await apiClient['chats.send']({
          params: { id: chat.id },
          body: { body, expected_version: chat.version, idempotency_key: crypto.randomUUID() },
        });
        toastSuccess('Message sent.', result.mutation_id);
        await refresh();
      } catch (cause) {
        if (!(await handleMutationError(cause, { refetch: [queryKeys.chat(chat.id)] }))) {
          setError(cause instanceof Error ? cause.message : 'Could not send the message.');
        }
        await refresh();
        throw cause;
      } finally {
        setPending(false);
      }
    },
    [chat.id, chat.version, closed, refresh],
  );
  const stop = useCallback(async () => {
    setError(null);
    try {
      const result = await apiClient['chats.stop']({
        params: { id: chat.id },
        body: { expected_version: chat.version, idempotency_key: crypto.randomUUID() },
      });
      toastSuccess('Reply stopped.', result.mutation_id);
      await refresh();
    } catch (cause) {
      if (!(await handleMutationError(cause, { refetch: [queryKeys.chat(chat.id)] }))) {
        setError(cause instanceof Error ? cause.message : 'Could not stop the reply.');
      }
      await refresh();
    }
  }, [chat.id, chat.version, refresh]);
  const loadEarlier = useCallback(async () => {
    if (!before) return;
    setError(null);
    try {
      const page = await apiClient['chats.messages']({
        params: { id: chat.id },
        query: { before },
      });
      setOlder((current) => [...[...page.messages].reverse(), ...current]);
      setCursor(page.next_before);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load earlier messages.');
      throw cause;
    }
  }, [before, chat.id]);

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
  const role =
    chat.scope === 'advisor' ? 'advisor' : chat.role === 'producer' ? 'producer' : 'planner';
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <StoredMessageContext.Provider value={messageById}>
        <section
          className="chat-view"
          aria-label={chat.scope === 'advisor' ? 'Advisor chat' : 'Epic chat'}
        >
          <header className="chat-heading">
            <h2>Chat with the {role}</h2>
            {/* DKT-434 adds status and agent controls here. */}
          </header>
          <ThreadPrimitive.Root>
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
              {messages.length === 0 && <p className="chat-empty">Start a chat with the {role}.</p>}
              <ThreadPrimitive.Messages
                components={{ UserMessage: ChatMessageRow, AssistantMessage: ChatMessageRow }}
              />
              {/* DKT-435 adds linked record cards beside their stored messages. */}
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
      </StoredMessageContext.Provider>
    </AssistantRuntimeProvider>
  );
}
