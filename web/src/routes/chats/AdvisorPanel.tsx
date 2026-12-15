import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiClient } from '../../app/queryClient';
import { Button, ErrorState, Skeleton } from '../../components/kit';
import { queryKeys } from '../../lib/api';
import { handleMutationError, toastSuccess, toasts } from '../../lib/undo';
import { ChatThread } from './ChatView';
import './advisor.css';

type AdvisorRead = Awaited<ReturnType<(typeof apiClient)['chats.advisor']>>;
type MemoryRead = Awaited<ReturnType<(typeof apiClient)['advisorMemory.get']>>;
type Entry = { fact: string; source: string; date: string };
const LINE = /^- (.+) \((.+), (\d{4}-\d{2}-\d{2})\)$/;

function MemoryTab({ projectKey }: { projectKey: string }) {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: queryKeys.advisorMemory(projectKey),
    queryFn: () => apiClient['advisorMemory.get']({ params: { key: projectKey } }),
  });
  const [editing, setEditing] = useState<number | 'new' | null>(null);
  const [entry, setEntry] = useState<Entry>({
    fact: '',
    source: '',
    date: new Date().toISOString().slice(0, 10),
  });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const lines = useMemo(
    () => query.data?.content_md.split(/\r?\n/).filter(Boolean) ?? [],
    [query.data?.content_md],
  );

  async function restore(content: string, version: number) {
    try {
      const result = await apiClient['advisorMemory.save']({
        params: { key: projectKey },
        body: {
          content_md: content,
          expected_version: version,
          idempotency_key: crypto.randomUUID(),
        },
      });
      client.setQueryData<MemoryRead>(queryKeys.advisorMemory(projectKey), result);
      toasts.show('Memory entry restored.');
    } catch (cause) {
      const conflict = await handleMutationError(cause, {
        refetch: [queryKeys.advisorMemory(projectKey)],
      });
      if (!conflict)
        toasts.show(cause instanceof Error ? cause.message : 'Could not restore memory.', {
          tone: 'error',
        });
    }
  }

  async function save(content: string, version: number, removedFrom?: string) {
    setSaving(true);
    setError(null);
    try {
      const result = await apiClient['advisorMemory.save']({
        params: { key: projectKey },
        body: {
          content_md: content,
          expected_version: version,
          idempotency_key: crypto.randomUUID(),
        },
      });
      client.setQueryData<MemoryRead>(queryKeys.advisorMemory(projectKey), result);
      setEditing(null);
      if (removedFrom !== undefined)
        toasts.show('Memory entry removed.', {
          onUndo: () => void restore(removedFrom, result.version_no),
        });
      else toastSuccess('Memory saved.', result.mutation_id);
    } catch (cause) {
      const conflict = await handleMutationError(cause, {
        refetch: [queryKeys.advisorMemory(projectKey)],
      });
      setError(
        conflict
          ? 'Memory changed. Review the latest entries and try again.'
          : cause instanceof Error
            ? cause.message
            : 'Could not save memory.',
      );
    } finally {
      setSaving(false);
    }
  }

  if (query.isError && !query.data)
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (!query.data) return <Skeleton lines={3} label="Loading advisor memory" />;
  const memory = query.data;
  const begin = (index: number | 'new') => {
    setError(null);
    setEditing(index);
    const match = typeof index === 'number' ? LINE.exec(lines[index]!) : null;
    setEntry(
      match
        ? { fact: match[1]!, source: match[2]!, date: match[3]! }
        : { fact: '', source: '', date: new Date().toISOString().slice(0, 10) },
    );
  };
  const writeEntry = () => {
    const value = `- ${entry.fact.trim()} (${entry.source.trim()}, ${entry.date})`;
    const next = [...lines];
    if (editing === 'new') next.push(value);
    else if (typeof editing === 'number') next[editing] = value;
    void save(next.length ? `${next.join('\n')}\n` : '', memory.version_no);
  };

  return (
    <section className="advisor-memory" aria-label="Advisor memory">
      <p>The advisor checks remembered items against live Docket before relying on them.</p>
      {lines.length === 0 && <p>No memory entries yet.</p>}
      <ul className="advisor-memory-list">
        {lines.map((line, index) => {
          const parts = LINE.exec(line);
          return (
            <li key={`${index}-${line}`}>
              <div>
                <strong>{parts?.[1] ?? line}</strong>
                {parts && (
                  <small>
                    {parts[2]} · {parts[3]}
                  </small>
                )}
              </div>
              <div className="advisor-memory-actions">
                <Button
                  size="sm"
                  aria-label={`Edit: ${(parts?.[1] ?? line).slice(0, 40)}`}
                  onClick={() => begin(index)}
                >
                  Edit
                </Button>
                <Button
                  size="sm"
                  onClick={() =>
                    void save(
                      `${lines.filter((_, i) => i !== index).join('\n')}${lines.length > 1 ? '\n' : ''}`,
                      memory.version_no,
                      memory.content_md,
                    )
                  }
                  disabled={saving}
                >
                  Remove
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
      {editing === null ? (
        <div className="advisor-memory-bottom">
          <Button onClick={() => begin('new')}>Add an entry</Button>
          <span>
            Version {memory.version_no} · {lines.length} entries
          </span>
        </div>
      ) : (
        <div className="advisor-memory-form">
          <label>
            Fact
            <input
              aria-label="Fact"
              value={entry.fact}
              onChange={(event) => setEntry({ ...entry, fact: event.target.value })}
            />
          </label>
          <label>
            Source
            <input
              aria-label="Source"
              value={entry.source}
              onChange={(event) => setEntry({ ...entry, source: event.target.value })}
            />
          </label>
          <label>
            Date
            <input
              aria-label="Date"
              type="date"
              value={entry.date}
              onChange={(event) => setEntry({ ...entry, date: event.target.value })}
            />
          </label>
          <div>
            <Button
              variant="primary"
              disabled={saving || !entry.fact.trim() || !entry.source.trim() || !entry.date}
              onClick={writeEntry}
            >
              Save memory
            </Button>
            <Button onClick={() => setEditing(null)}>Cancel</Button>
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="chat-error">
          {error}
        </p>
      )}
    </section>
  );
}

export function AdvisorPanel({
  projectKey,
  focusMessageId,
  onClose,
}: {
  projectKey: string;
  focusMessageId: string | null;
  onClose: () => void;
}) {
  const [tabChoice, setTabChoice] = useState<{ tab: 'chat' | 'memory'; link: string | null }>({
    tab: 'chat',
    link: focusMessageId,
  });
  const [handledFocusId, setHandledFocusId] = useState<string | null>(null);
  const tab = tabChoice.link === focusMessageId ? tabChoice.tab : 'chat';
  const activeTab = focusMessageId && handledFocusId !== focusMessageId ? 'chat' : tab;
  const [older, setOlder] = useState<AdvisorRead['messages']>([]);
  const [olderBefore, setOlderBefore] = useState<string | null | undefined>();
  const panel = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => {
    onClose();
    window.requestAnimationFrame(() => opener.current?.focus());
  }, [onClose]);
  useEffect(() => {
    opener.current = document.querySelector<HTMLButtonElement>('.advisor-toggle');
    const frame = window.requestAnimationFrame(() => closeButton.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [close]);
  const chatId = `ch_a_${projectKey}`;
  const query = useQuery({
    queryKey: queryKeys.chat(chatId),
    queryFn: () => apiClient['chats.advisor']({ params: { key: projectKey } }),
    refetchOnMount: 'always',
  });
  useEffect(() => {
    if (!focusMessageId || !query.data || query.data.messages.some((m) => m.id === focusMessageId))
      return;
    let canceled = false;
    const load = async () => {
      let cursor = query.data!.next_before;
      while (cursor && !canceled) {
        const page = await apiClient['chats.messages']({
          params: { id: chatId },
          query: { before: cursor },
        });
        if (canceled) return;
        setOlder((prior) => [...prior, ...page.messages]);
        setOlderBefore(page.next_before);
        if (page.messages.some((m) => m.id === focusMessageId)) return;
        cursor = page.next_before;
      }
    };
    void load().catch(() => undefined);
    return () => {
      canceled = true;
    };
  }, [chatId, focusMessageId, query.data]);
  const read = useMemo(
    () =>
      query.data
        ? {
            ...query.data,
            next_before: olderBefore === undefined ? query.data.next_before : olderBefore,
            messages: [
              ...query.data.messages,
              ...older.filter((m) => !query.data!.messages.some((n) => n.id === m.id)),
            ],
          }
        : null,
    [query.data, older, olderBefore],
  );
  useEffect(() => {
    if (
      !focusMessageId ||
      activeTab !== 'chat' ||
      !read?.messages.some((m) => m.id === focusMessageId)
    )
      return;
    const row = Array.from(
      panel.current?.querySelectorAll<HTMLElement>('[data-message-id]') ?? [],
    ).find((element) => element.dataset.messageId === focusMessageId);
    if (!row) return;
    row.classList.add('advisor-message-highlight');
    row.scrollIntoView({ block: 'center' });
    setHandledFocusId(focusMessageId);
    return () => row.classList.remove('advisor-message-highlight');
  }, [focusMessageId, read, activeTab]);

  return (
    <aside ref={panel} className="advisor-panel" aria-label={`Advisor · ${projectKey}`}>
      <header className="advisor-panel-header">
        <h1>Advisor · {projectKey}</h1>
        <Button ref={closeButton} size="sm" onClick={close}>
          Close
        </Button>
      </header>
      <div className="advisor-tabs" role="tablist" aria-label="Advisor views">
        <button
          type="button"
          role="tab"
          id="advisor-chat-tab"
          aria-controls="advisor-chat-pane"
          aria-selected={activeTab === 'chat'}
          onClick={() => setTabChoice({ tab: 'chat', link: focusMessageId })}
        >
          Chat
        </button>
        <button
          type="button"
          role="tab"
          id="advisor-memory-tab"
          aria-controls="advisor-memory-pane"
          aria-selected={activeTab === 'memory'}
          onClick={() => setTabChoice({ tab: 'memory', link: focusMessageId })}
        >
          Memory
        </button>
      </div>
      <div
        id="advisor-chat-pane"
        role="tabpanel"
        aria-labelledby="advisor-chat-tab"
        hidden={activeTab !== 'chat'}
      >
        {activeTab !== 'chat' ? null : query.isError && !read ? (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        ) : read ? (
          <>
            {read.messages.length === 0 && (
              <p className="advisor-intro">Ask “What needs me today?” or “File a bug for …”</p>
            )}
            <ChatThread key={chatId} read={read} />
          </>
        ) : (
          <Skeleton lines={4} label="Loading advisor chat" />
        )}
      </div>
      <div
        id="advisor-memory-pane"
        role="tabpanel"
        aria-labelledby="advisor-memory-tab"
        hidden={activeTab !== 'memory'}
      >
        {activeTab === 'memory' && <MemoryTab projectKey={projectKey} />}
      </div>
    </aside>
  );
}
