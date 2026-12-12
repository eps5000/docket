type Agent = { name: string; state: string };

export function AgentPicker({
  agents,
  value,
  empty,
  disabled,
  onChange,
}: {
  agents: Agent[];
  value: string;
  empty: boolean;
  disabled: boolean;
  onChange: (agent: string) => void;
}) {
  const working = agents.filter((agent) => ['ready', 'configured'].includes(agent.state));
  const label = empty ? 'Start this chat on' : 'Runs on';
  return (
    <div className="chat-agent-picker">
      <label htmlFor="chat-agent-choice">{label}</label>
      <select
        id="chat-agent-choice"
        aria-label={label}
        value={value}
        disabled={disabled || !working.length}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">Choose an agent</option>
        {working.map((agent) => (
          <option key={agent.name} value={agent.name}>
            {agent.name}
          </option>
        ))}
      </select>
      {!working.length && <span>No working agent. Add one in Settings &gt; Chats.</span>}
    </div>
  );
}
