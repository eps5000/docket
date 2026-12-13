import { Link } from 'react-router';

type Status = {
  status: string;
  wait_reason?: string | null;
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
  runnerRunning,
}: {
  chat: Status;
  role: string;
  runnerRunning: boolean;
}) {
  const status =
    chat.status === 'running'
      ? `${role[0]!.toUpperCase()}${role.slice(1)} is replying`
      : chat.status === 'waiting'
        ? waitText(chat.wait_reason)
        : chat.status === 'interrupted'
          ? 'Interrupted. Retry the reply.'
          : chat.status === 'queued'
            ? 'Waiting to reply'
            : 'Idle';
  return (
    <>
      <p className="chat-status" aria-live="polite">
        {status}
      </p>
      {!runnerRunning && (
        <div className="chat-runner-banner" role="status">
          <strong>Runner not running</strong>
          <span>
            Chats need the Docket runner on this PC. Your messages are kept and run when it starts.
          </span>
          <Link to="/settings#chats">How to start it</Link>
        </div>
      )}
    </>
  );
}
