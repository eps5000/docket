import { Link } from 'react-router';

type Agent = { name: string; state: string; sign_in?: string };

export function ChatAvailability({
  runnerRunning,
  agents,
  reportedSignOutReason,
}: {
  runnerRunning: boolean;
  agents: Agent[];
  reportedSignOutReason?: string | null;
}) {
  const working = agents.some((agent) =>
    ['ready', 'configured', 'auth_unknown'].includes(agent.state),
  );
  const signedOut = agents.filter(
    (agent) =>
      agent.state === 'signed_out' &&
      !reportedSignOutReason?.startsWith(`${agent.name} is signed out.`),
  );
  if (runnerRunning && working && !signedOut.length) return null;
  return (
    <div className="chat-availability" role="status">
      {!runnerRunning && (
        <>
          <strong>This chat can't run right now</strong>
          <span>
            Chats need the Docket runner on this PC. Your messages are kept and run when it starts.
          </span>
          <Link to="/settings#chats">How to start it</Link>
        </>
      )}
      {runnerRunning && !working && (
        <strong>No working agent. Sign in to one, or add one in Settings &gt; Chats.</strong>
      )}
      {signedOut.map((agent) => (
        <span key={agent.name}>
          {agent.name} is signed out.{' '}
          {agent.sign_in || 'Sign in with this agent using its own CLI.'}
        </span>
      ))}
    </div>
  );
}
