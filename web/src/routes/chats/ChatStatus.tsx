import { useEffect, useState } from 'react';
import { Button } from '../../components/kit';

type Status = {
  status: string;
  wait_reason?: string | null;
  retry_turn_id?: string | null;
};

function waitText(reason: string | null | undefined): string {
  if (!reason) return 'Waiting for an agent to be available';
  const match = /^(.*) until (\d{4}-\d\d-\d\dT[^ ]+)$/.exec(reason);
  if (!match) return `Waiting: ${reason}`;
  const date = new Date(match[2]!);
  if (!Number.isFinite(date.valueOf())) return `Waiting: ${reason}`;
  return `Waiting: ${match[1]} until ${date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  })}`;
}

export function ChatStatus({
  chat,
  role,
  onRetry,
  onStop,
  retryDisabled = false,
  startedAt,
  latestTool,
}: {
  chat: Status;
  role: string;
  onRetry?: () => void;
  onStop?: () => void;
  retryDisabled?: boolean;
  startedAt?: string | null;
  latestTool?: string | null;
}) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    if (chat.status !== 'running' || !startedAt) return;
    const tick = () => setNow(Date.now());
    const initial = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 1_000);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(timer);
    };
  }, [chat.status, startedAt]);
  const elapsed =
    startedAt && now ? Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1_000)) : null;
  const duration =
    elapsed != null && Number.isFinite(elapsed)
      ? elapsed >= 60
        ? `${Math.floor(elapsed / 60)} min ${elapsed % 60} s`
        : `${elapsed} s`
      : null;
  const status =
    chat.status === 'running'
      ? `${role[0]!.toUpperCase()}${role.slice(1)} is working${latestTool ? `: ${latestTool}` : ''}${duration ? ` · ${duration}` : ''}`
      : chat.status === 'waiting'
        ? waitText(chat.wait_reason)
        : chat.status === 'interrupted'
          ? 'Interrupted.'
          : chat.status === 'failed'
            ? chat.wait_reason || 'Agent could not complete the turn.'
            : chat.status === 'queued'
              ? 'Waiting to reply'
              : null;
  if (!status) return null;
  return (
    <div className="chat-status-area">
      {status && (
        <div className="chat-status-row">
          <p
            className={`chat-status${chat.status === 'failed' ? ' chat-status-failed' : ''}`}
            aria-live="polite"
          >
            {status}
          </p>
          {(chat.status === 'running' || chat.status === 'queued') && onStop && (
            <Button size="sm" onClick={onStop}>
              Stop reply
            </Button>
          )}
          {chat.status === 'interrupted' && chat.retry_turn_id && onRetry && (
            <Button size="sm" disabled={retryDisabled} onClick={onRetry}>
              Retry
            </Button>
          )}
        </div>
      )}
      {chat.status === 'failed' && chat.retry_turn_id && onRetry && (
        <div className="chat-status-row">
          <span className="src">Choose another working agent, then retry.</span>
          <Button size="sm" disabled={retryDisabled} onClick={onRetry}>
            Retry with selected agent
          </Button>
        </div>
      )}
    </div>
  );
}
