import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { safeAcpCommand, type SettingsResponse } from '@docket/shared';
import { Button, Card, EmptyState, Skeleton } from '../../components/kit';
import { QueryState } from '../../app/QueryState';
import { apiClient } from '../../app/queryClient';
import { queryKeys } from '../../lib/api';
import { formatAgo } from '../../lib/format';
import { showErrorToast, showToast } from '../../lib/undo';
import { formatChatCost } from '../chats/chatCost';
import './chatSettings.css';

export const CHAT_RUNNER_INSTALL =
  'powershell -NoProfile -ExecutionPolicy Bypass -File .\\tools\\docket-chats\\manage.ps1 -Action Install';

type Settings = Awaited<ReturnType<(typeof apiClient)['chats.settings']>>['settings'];
type CustomAgent = Settings['custom_agents'][number];

export function parseAgentStart(name: string, start: string): CustomAgent | null {
  const matches = [...start.matchAll(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)];
  if (!name.trim() || !matches.length) return null;
  let end = 0;
  for (const match of matches) {
    if (start.slice(end, match.index).trim()) return null;
    end = match.index + match[0].length;
  }
  if (start.slice(end).trim()) return null;
  const unquote = (token: string) => token.replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, '$1$2');
  const [command, ...args] = matches.map((match) => unquote(match[0]));
  if (!command || ![command, ...args].every(safeAcpCommand)) return null;
  return { name: name.trim(), command, args };
}

/** Project chat settings use the runner's reported states and a versioned owner save. */
export function ChatSettings({
  projects,
  scope,
}: {
  projects: SettingsResponse['projects'];
  scope: string;
}) {
  const [selectedProjectKey, setSelectedProjectKey] = useState<string | null>(null);
  const projectKey = projects.some((project) => project.key === selectedProjectKey)
    ? selectedProjectKey!
    : projects.some((project) => project.key === scope)
      ? scope
      : (projects[0]?.key ?? '');
  if (!projects.length) return <EmptyState text="Add a project to set up chats." />;
  return (
    <section className="chat-settings" aria-label="Chat settings">
      <label className="chat-settings-project">
        Project{' '}
        <select value={projectKey} onChange={(event) => setSelectedProjectKey(event.target.value)}>
          {projects.map((project) => (
            <option key={project.key} value={project.key}>
              {project.name} ({project.key})
            </option>
          ))}
        </select>
      </label>
      {projectKey && <ProjectChatSettings key={projectKey} projectKey={projectKey} />}
    </section>
  );
}

function ProjectChatSettings({ projectKey }: { projectKey: string }) {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: queryKeys.chatSettings(projectKey),
    queryFn: () => apiClient['chats.settings']({ params: { key: projectKey } }),
    refetchInterval: 60_000,
  });
  const costs = useQuery({
    queryKey: queryKeys.chatWeeklyCost(projectKey),
    queryFn: () => apiClient['chats.weeklyCost']({ params: { key: projectKey } }),
  });
  const [editing, setEditing] = useState<Settings | null>(null);
  const draft = editing ?? query.data?.settings ?? null;
  const [name, setName] = useState('');
  const [start, setStart] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const update = (patch: Partial<Settings>) =>
    setEditing((current) => ({ ...(current ?? query.data!.settings), ...patch }));
  const addAgent = () => {
    const agent = parseAgentStart(name, start);
    if (!agent) {
      setError('Enter a name and an ACP start command.');
      return;
    }
    if (
      ['claude', 'codex'].includes(agent.name.toLowerCase()) ||
      draft?.custom_agents.some((entry) => entry.name.toLowerCase() === agent.name.toLowerCase()) ||
      query.data?.runner?.agents.some(
        (entry) => entry.name.toLowerCase() === agent.name.toLowerCase() && !entry.project_key,
      )
    ) {
      setError('An agent already has that name.');
      return;
    }
    update({ custom_agents: [...(draft?.custom_agents ?? []), agent] });
    setName('');
    setStart('');
    setError('');
  };
  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const result = await apiClient['chats.saveSettings']({
        params: { key: projectKey },
        body: {
          agent: draft.agent,
          model: draft.model,
          fallback: draft.fallback,
          custom_agents: draft.custom_agents,
          on_usage_limit: draft.on_usage_limit,
          access: draft.access,
          wakes_per_hour: draft.wakes_per_hour,
          expected_version: draft.version,
          idempotency_key: crypto.randomUUID(),
        },
      });
      setEditing(result.settings);
      await qc.invalidateQueries({ queryKey: queryKeys.chatSettings(projectKey) });
      setEditing(null);
      showToast('Chat settings saved.');
    } catch (failure) {
      showErrorToast(failure);
    } finally {
      setSaving(false);
    }
  };
  const move = (agent: string, direction: -1 | 1) => {
    if (!draft) return;
    const fallback = [...draft.fallback];
    const index = fallback.indexOf(agent);
    const next = index + direction;
    if (index < 0 || next < 0 || next >= fallback.length) return;
    [fallback[index], fallback[next]] = [fallback[next]!, fallback[index]!];
    update({ fallback });
  };
  const runner = query.data?.runner;
  const live = !!runner && now - Date.parse(runner.last_seen_at) <= 150_000;
  const agents = new Map((runner?.agents ?? []).map((agent) => [agent.name, agent]));
  for (const agent of draft?.custom_agents ?? [])
    if (!agents.has(agent.name))
      agents.set(agent.name, { name: agent.name, state: 'pending', project_key: projectKey });
  return (
    <>
      <Card padded>
        <QueryState query={query} skeleton={<Skeleton lines={5} label="Loading chat settings" />}>
          {() =>
            draft && (
              <>
                <h2>Chats for {projectKey}</h2>
                <div className="chat-settings-runner" role="status">
                  <strong>Runner on this PC</strong>
                  <span>
                    {live
                      ? `Running · ${runner!.version} · last seen ${formatAgo(runner!.last_seen_at)}`
                      : runner
                        ? `Runner not running · ${runner.version} · last seen ${formatAgo(runner.last_seen_at)}`
                        : 'Runner not running'}
                  </span>
                  {!live && (
                    <div className="chat-settings-install">
                      <p>
                        Chats need the Docket runner on this PC. From a Docket checkout, install and
                        start it with one command:
                      </p>
                      <pre className="code" tabIndex={0}>
                        {CHAT_RUNNER_INSTALL}
                      </pre>
                      <Button
                        size="sm"
                        onClick={() =>
                          void navigator.clipboard
                            .writeText(CHAT_RUNNER_INSTALL)
                            .then(() => showToast('Install command copied.'))
                            .catch(showErrorToast)
                        }
                      >
                        Copy command
                      </Button>
                    </div>
                  )}
                </div>
                <h3>Agents</h3>
                <p className="src">
                  The runner checks ACP agents on this PC. Choose a working default; fallback agents
                  run in order on a usage limit.
                </p>
                <div className="chat-settings-table-wrap">
                  <table className="chat-settings-table">
                    <thead>
                      <tr>
                        <th scope="col">Agent (ACP)</th>
                        <th scope="col">Starts</th>
                        <th scope="col">Signed in</th>
                        <th scope="col">Default</th>
                        <th scope="col">Fallback order</th>
                      </tr>
                    </thead>
                    <tbody>
                      {agents.size === 0 && (
                        <tr>
                          <td colSpan={5}>Agent checks appear when the runner starts.</td>
                        </tr>
                      )}
                      {[...agents.values()].map((agent) => {
                        const ready =
                          live && ['ready', 'configured', 'auth_unknown'].includes(agent.state);
                        const index = draft.fallback.indexOf(agent.name);
                        return (
                          <tr key={agent.name}>
                            <th scope="row">
                              {agent.name}
                              {agent.state === 'pending' && (
                                <span className="src"> · Waiting for runner check</span>
                              )}
                              {agent.state === 'unavailable' && agent.reason && (
                                <span className="src"> · {agent.reason}</span>
                              )}
                              {agent.state === 'signed_out' && (
                                <span className="src chat-settings-sign-in">
                                  {' '}
                                  Signed out.{' '}
                                  {agent.sign_in ? (
                                    <code>{agent.sign_in}</code>
                                  ) : (
                                    'Sign in with this agent using its own CLI.'
                                  )}
                                </span>
                              )}
                            </th>
                            <td>
                              {agent.starts === false
                                ? 'Not found'
                                : agent.starts
                                  ? 'Yes'
                                  : agent.state === 'pending'
                                    ? 'Checking'
                                    : 'Unknown'}
                            </td>
                            <td>
                              {agent.signed_in === true
                                ? 'Yes'
                                : agent.signed_in === false
                                  ? 'No'
                                  : 'Unknown'}
                            </td>
                            <td>
                              <input
                                type="radio"
                                name="chat-default-agent"
                                aria-label={`Use ${agent.name} by default`}
                                checked={draft.agent === agent.name}
                                disabled={!ready}
                                onChange={() =>
                                  update({
                                    agent: agent.name,
                                    fallback: draft.fallback.filter(
                                      (value) => value !== agent.name,
                                    ),
                                  })
                                }
                              />
                            </td>
                            <td>
                              {index >= 0 ? (
                                <>
                                  <span>{index + 1}</span>{' '}
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    aria-label={`Move ${agent.name} up`}
                                    disabled={index === 0}
                                    onClick={() => move(agent.name, -1)}
                                  >
                                    ↑
                                  </Button>{' '}
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    aria-label={`Move ${agent.name} down`}
                                    disabled={index === draft.fallback.length - 1}
                                    onClick={() => move(agent.name, 1)}
                                  >
                                    ↓
                                  </Button>{' '}
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() =>
                                      update({
                                        fallback: draft.fallback.filter(
                                          (value) => value !== agent.name,
                                        ),
                                      })
                                    }
                                  >
                                    Remove fallback
                                  </Button>
                                </>
                              ) : ready && draft.agent !== agent.name ? (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() =>
                                    update({ fallback: [...draft.fallback, agent.name] })
                                  }
                                >
                                  Add to fallback
                                </Button>
                              ) : (
                                '—'
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <label className="chat-settings-field">
                  Default model{' '}
                  <input
                    value={draft.model ?? ''}
                    onChange={(event) => update({ model: event.target.value || null })}
                    placeholder="Agent default"
                  />
                </label>
                <fieldset className="chat-settings-add">
                  <legend>Add an agent</legend>
                  <label>
                    Agent name{' '}
                    <input value={name} onChange={(event) => setName(event.target.value)} />
                  </label>
                  <label>
                    ACP start command{' '}
                    <input
                      value={start}
                      onChange={(event) => setStart(event.target.value)}
                      placeholder="my-agent --acp"
                    />
                  </label>
                  <Button size="sm" onClick={addAgent}>
                    Add an agent
                  </Button>
                  {error && <p role="alert">{error}</p>}
                  <p className="src">
                    Use a command that speaks ACP. Sign in with the agent separately; commands
                    cannot contain credentials.
                  </p>
                </fieldset>
                {draft.custom_agents.length > 0 && (
                  <ul className="chat-settings-custom">
                    {draft.custom_agents.map((agent) => (
                      <li key={agent.name}>
                        {agent.name} ·{' '}
                        <code>
                          {agent.command} {agent.args.join(' ')}
                        </code>{' '}
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            update({
                              custom_agents: draft.custom_agents.filter(
                                (entry) => entry.name !== agent.name,
                              ),
                              agent: draft.agent === agent.name ? null : draft.agent,
                              fallback: draft.fallback.filter((entry) => entry !== agent.name),
                            })
                          }
                        >
                          Remove
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="chat-settings-controls">
                  <label>
                    On a usage limit{' '}
                    <select
                      value={draft.on_usage_limit}
                      onChange={(event) =>
                        update({ on_usage_limit: event.target.value as Settings['on_usage_limit'] })
                      }
                    >
                      <option value="next">Use the next agent in the order</option>
                      <option value="wait">Wait for the reset and say so</option>
                    </select>
                  </label>
                  <label>
                    Wakes per epic chat, per hour{' '}
                    <input
                      type="number"
                      min="0"
                      max="168"
                      value={draft.wakes_per_hour}
                      onChange={(event) => update({ wakes_per_hour: Number(event.target.value) })}
                    />
                  </label>
                  <label>
                    What chat agents may do{' '}
                    <select
                      value={draft.access}
                      onChange={(event) =>
                        update({ access: event.target.value as Settings['access'] })
                      }
                    >
                      <option value="full">Full access in their own worktree</option>
                      <option value="read_docket">Read and Docket only</option>
                    </select>
                  </label>
                </div>
                <p className="src">
                  Events in one minute share one wake. There is no global turn limit or memory
                  check.
                </p>
                <Button variant="primary" disabled={saving} onClick={() => void save()}>
                  {saving ? 'Saving…' : 'Save chat settings'}
                </Button>
              </>
            )
          }
        </QueryState>
      </Card>
      <Card padded>
        <h2>Chat cost</h2>
        <QueryState query={costs} skeleton={<Skeleton lines={3} label="Loading chat cost" />}>
          {(data) =>
            data.weeks.length ? (
              <div className="chat-settings-table-wrap">
                <table className="chat-settings-table">
                  <thead>
                    <tr>
                      <th scope="col">Week</th>
                      <th scope="col">Advisor</th>
                      <th scope="col">Epic chats</th>
                      <th scope="col">Turns</th>
                      <th scope="col">Estimated</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.weeks.map((week) => (
                      <tr key={week.week_start}>
                        <th scope="row">{week.week_start}</th>
                        <td>{formatChatCost(week.advisor_usd)}</td>
                        <td>{formatChatCost(week.epic_usd)}</td>
                        <td>{week.turns}</td>
                        <td>{formatChatCost(week.estimated_usd)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p>No chat turns have reported cost yet.</p>
            )
          }
        </QueryState>
        <p className="src">
          Estimated at list prices when the agent reports usage. On a subscription this is usage,
          not a bill.
        </p>
      </Card>
    </>
  );
}
