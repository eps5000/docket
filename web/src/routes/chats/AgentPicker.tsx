import { useId } from 'react';

type Agent = { name: string; state: string; sign_in?: string };

export function AgentPicker({
  agents,
  value,
  disabled,
  onChange,
}: {
  agents: Agent[];
  value: string;
  empty?: boolean;
  disabled: boolean;
  onChange: (agent: string) => void;
}) {
  const selectId = useId();
  const working = agents.filter((agent) =>
    ['ready', 'configured', 'auth_unknown'].includes(agent.state),
  );
  const label = 'Runs on';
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
    </div>
  );
}
