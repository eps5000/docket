import { useId } from 'react';

type Agent = { name: string; state: string; sign_in?: string };

export function AgentPicker({
  agents,
  value,
  empty,
  disabled,
  reportedSignOutReason,
  onChange,
}: {
  agents: Agent[];
  value: string;
  empty: boolean;
  disabled: boolean;
  reportedSignOutReason?: string | null;
  onChange: (agent: string) => void;
}) {
  const selectId = useId();
  const working = agents.filter((agent) =>
    ['ready', 'configured', 'auth_unknown'].includes(agent.state),
  );
  const label = empty ? 'Start this chat on' : 'Runs on';
  return (
    <div className="chat-agent-picker">
      <label htmlFor={selectId}>{label}</label>
      <select
        id={selectId}
        aria-label={label}
        value={value}
        disabled={disabled || !working.length}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">Choose an agent</option>
        {agents.map((agent) => (
          <option key={agent.name} value={agent.name} disabled={!working.includes(agent)}>
            {agent.name}
            {agent.state === 'signed_out' ? ' · signed out' : ''}
          </option>
        ))}
      </select>
      {agents
        .filter(
          (agent) =>
            agent.state === 'signed_out' &&
            !reportedSignOutReason?.startsWith(`${agent.name} is signed out.`),
        )
        .map((agent) => (
          <span key={agent.name} className="src">
            {agent.name} is signed out.{' '}
            {agent.sign_in || 'Sign in with this agent using its own CLI.'}
          </span>
        ))}
      {!working.length && (
        <span>
          {agents.some((agent) => agent.state === 'signed_out')
            ? 'No working agent. Sign in to one, or add one in Settings > Chats.'
            : 'No working agent. Add one in Settings > Chats.'}
        </span>
      )}
    </div>
  );
}
