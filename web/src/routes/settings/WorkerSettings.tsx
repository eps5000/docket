/**
 * DKT-454: Settings > Workers (UI_SPEC §6.7). One project's worker settings, its machines, agents
 * by role, cloud spending and how other machines sign in. It reads and writes the routes that
 * DKT-441 and DKT-450–453 built; no secret is read or shown, only nonsecret choices and facts.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { parseSwitches, type SettingsResponse } from '@docket/shared';
import { Button, Callout, Card, EmptyState, Skeleton } from '../../components/kit';
import { QueryState } from '../../app/QueryState';
import { apiClient } from '../../app/queryClient';
import { queryKeys } from '../../lib/api';
import { paths } from '../../lib/paths';
import { showErrorToast, showToast } from '../../lib/undo';
import { Details } from '../agents/WorkersSection';
import type { Machine, Workers } from '../agents/workersModel';
import { MachineEditor } from './MachineEditor';
import {
  ESTIMATES,
  agentLabel,
  boxPresets,
  OTHER_ROLES,
  ROLES,
  SIGN_OUT_WARNING,
  capOf,
  epicCosts,
  machineWords,
  memoryWarning,
  saveBody,
  settingsProblem,
  signInRows,
  tokenState,
  type SignInMethod,
  type WorkerSettingsData,
} from './workerSettingsModel';
import './workerSettings.css';

type Project = SettingsResponse['projects'][number];
const MEMORY = [1024, 2048, 4096, 8192];
const gb = (mb: number) => `${Number((mb / 1024).toFixed(1))} GB`;
const agentsLoading = <Skeleton lines={3} label="Loading agents" />;

export function WorkerSettings({ projects, scope }: { projects: Project[]; scope: string }) {
  const [chosen, setChosen] = useState<string | null>(null);
  const key = projects.some((p) => p.key === chosen)
    ? chosen!
    : projects.some((p) => p.key === scope)
      ? scope
      : (projects[0]?.key ?? '');
  const project = projects.find((p) => p.key === key);
  if (!project) return <EmptyState text="Add a project to set up workers." />;
  return (
    <div className="ws" data-worker-settings="">
      <label className="ws-project">
        Project{' '}
        <select value={key} onChange={(event) => setChosen(event.target.value)}>
          {projects.map((p) => (
            <option key={p.key} value={p.key}>
              {p.name} ({p.key})
            </option>
          ))}
        </select>
      </label>
      <ProjectWorkers key={key} project={project} projects={projects} />
    </div>
  );
}

/** A section of the tab: a card that is a labelled region. */
function Box({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <Card padded role="region" aria-labelledby={id} className="ws-box" data-ws-section="">
      <h2 id={id}>{title}</h2>
      {children}
    </Card>
  );
}

/** One labelled control with its hint under it. */
function Row({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ReactNode;
  children: (props: { id: string; 'aria-describedby'?: string }) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="ws-row">
      <label htmlFor={id}>{label}</label>
      <div>
        {children({ id, ...(hint ? { 'aria-describedby': `${id}-hint` } : {}) })}
        {hint && (
          <div id={`${id}-hint`} className="src">
            {hint}
          </div>
        )}
      </div>
    </div>
  );
}

function ProjectWorkers({ project, projects }: { project: Project; projects: Project[] }) {
  const key = project.key;
  const qc = useQueryClient();
  const settings = useQuery({
    queryKey: queryKeys.workerSettings(key),
    queryFn: () => apiClient['workers.settings']({ params: { key } }),
  });
  const workers = useQuery({
    queryKey: [...queryKeys.workers(), key],
    queryFn: () => apiClient['workers.list']({ query: { project: key } }),
    refetchInterval: 30_000,
  });
  const chats = useQuery({
    queryKey: queryKeys.chatSettings(key),
    queryFn: () => apiClient['chats.settings']({ params: { key } }),
  });
  const workflow = useQuery({
    queryKey: queryKeys.workflow(key),
    queryFn: () => apiClient['workflow.get']({ params: { key } }),
  });
  const [draft, setDraft] = useState<WorkerSettingsData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<Machine | 'new' | null>(null);
  const stored = settings.data?.settings;
  const current = draft ?? stored;
  const update = (patch: Partial<WorkerSettingsData>) =>
    setDraft((before) => ({ ...(before ?? stored!), ...patch }));

  const runner = chats.data?.runner;
  const runnerAgents = (runner?.agents ?? []).filter(
    (agent) => !agent.project_key || agent.project_key === key,
  );
  const custom = chats.data?.settings.custom_agents ?? [];
  const fallback = chats.data?.settings.fallback ?? [];
  const agentNames = [
    ...new Set([...runnerAgents.map((a) => a.name), ...custom.map((a) => a.name)]),
  ];
  const rows = current ? signInRows(current, fallback, runnerAgents, custom) : [];
  const data = workers.data;
  const machines = data?.machines ?? [];
  const wf = workflow.data;
  const epicCap = wf
    ? parseSwitches(wf.source === 'default' ? null : wf.content_md).epic_run_cap.value
    : null;

  const save = async () => {
    if (!current || !stored) return;
    const problem = settingsProblem(current);
    if (problem) return setError(problem);
    setSaving(true);
    setError(null);
    try {
      await apiClient['workers.saveSettings']({
        params: { key },
        // Until the runner reports its agents, no preset is known and no method is changed.
        body: saveBody(current, stored, runner ? rows : []),
      });
      await qc.invalidateQueries({ queryKey: queryKeys.workers() });
      setDraft(null);
      showToast('Worker settings saved.');
    } catch (failure) {
      const code = (failure as { code?: string })?.code;
      if (code === 'conflict') setError('Worker settings changed since you opened them.');
      else if (code === 'validation' && failure instanceof Error) setError(failure.message);
      else showErrorToast(failure);
    } finally {
      setSaving(false);
    }
  };
  const reload = () => {
    setDraft(null);
    setError(null);
    void settings.refetch();
  };
  const role = (name: string, label: string) => {
    const value = current?.role_agents[name] ?? '';
    const names = value && !agentNames.includes(value) ? [...agentNames, value] : agentNames;
    return (
      <select
        aria-label={`${label} agent`}
        value={value}
        onChange={(event) => {
          const next = { ...current!.role_agents };
          if (event.target.value) next[name] = event.target.value;
          else delete next[name];
          update({ role_agents: next });
        }}
      >
        <option value="">Not set</option>
        {names.map((agent) => (
          <option key={agent} value={agent}>
            {agentLabel(agent, runnerAgents)}
          </option>
        ))}
      </select>
    );
  };
  const [others, setOthers] = useState(false);
  const order = fallback.length ? fallback.join(', then ') : 'None';

  return (
    <QueryState query={settings} skeleton={<Skeleton lines={6} label="Loading worker settings" />}>
      {() =>
        current && (
          <>
            <div className="ws-cols">
              <div className="ws-col">
                <Box title={`Workers for ${project.name} (${key})`}>
                  <Row
                    label="Who starts workers"
                    hint="Switching keeps running workers as they are; only new starts change."
                  >
                    {(props) => (
                      <select
                        {...props}
                        value={current.started_by}
                        onChange={(event) =>
                          update({ started_by: event.target.value as 'orca' | 'docket' })
                        }
                      >
                        <option value="docket">Docket</option>
                        <option value="orca">Orca (or another orchestrator)</option>
                      </select>
                    )}
                  </Row>
                  <Row
                    label="Workers at once"
                    hint={
                      <>
                        In total; empty uses Docket’s run limit.
                        {epicCap !== null && (
                          <>
                            {' '}
                            {epicCap} per epic (the Epic run cap in{' '}
                            <Link to={paths.agentFiles({ project: key })}>Workflow notes</Link>).
                          </>
                        )}
                      </>
                    }
                  >
                    {(props) => (
                      <input
                        {...props}
                        type="number"
                        min={1}
                        max={100}
                        className="input ws-num"
                        value={current.total_workers ?? ''}
                        onChange={(event) =>
                          update({
                            total_workers: event.target.value ? Number(event.target.value) : null,
                          })
                        }
                      />
                    )}
                  </Row>
                  <Row label="Your own starts">
                    {(props) => (
                      <select
                        {...props}
                        value={current.own_starts}
                        onChange={(event) =>
                          update({
                            own_starts: event.target.value as WorkerSettingsData['own_starts'],
                          })
                        }
                      >
                        <option value="over_cap_after_confirm">
                          May go past the limits after a confirm
                        </option>
                        <option value="within_caps">Keep to the limits</option>
                      </select>
                    )}
                  </Row>
                  <Row
                    label="Wait when free memory is under"
                    hint={
                      (data && memoryWarning(current.memory_threshold_mb, machines)) ??
                      'Free memory and load show on Agents either way.'
                    }
                  >
                    {(props) => {
                      const mb = current.memory_threshold_mb;
                      const options = mb && !MEMORY.includes(mb) ? [...MEMORY, mb] : MEMORY;
                      return (
                        <select
                          {...props}
                          value={mb ?? ''}
                          onChange={(event) =>
                            update({
                              memory_threshold_mb: event.target.value
                                ? Number(event.target.value)
                                : null,
                            })
                          }
                        >
                          <option value="">Never (like Orca)</option>
                          {options.map((value) => (
                            <option key={value} value={value}>
                              {gb(value)}
                            </option>
                          ))}
                        </select>
                      );
                    }}
                  </Row>
                  <Holds held={stored!.held} data={data} />
                </Box>
                <Box title="Machines">
                  <QueryState
                    query={workers}
                    skeleton={<Skeleton lines={3} label="Loading machines" />}
                  >
                    {(list) => (
                      <Machines data={list} now={workers.dataUpdatedAt} onEdit={setEditing} />
                    )}
                  </QueryState>
                </Box>
                <Box title="Agents by role">
                  <QueryState query={chats} skeleton={agentsLoading}>
                    {() => (
                      <div className="tablewrap">
                        <table className="ws-table">
                          <thead>
                            <tr>
                              <th scope="col">Role</th>
                              <th scope="col">Agent</th>
                              <th scope="col">Then, on a usage limit</th>
                            </tr>
                          </thead>
                          <tbody>
                            {ROLES.map((r) => (
                              <tr key={r.key}>
                                <th scope="row">{r.label}</th>
                                <td>{role(r.key, r.label)}</td>
                                <td>{order}</td>
                              </tr>
                            ))}
                            <tr>
                              <th scope="row">
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  aria-expanded={others}
                                  onClick={() => setOthers((open) => !open)}
                                >
                                  Readiness verifier, planner, investigator
                                </Button>
                              </th>
                              <td>
                                {others
                                  ? 'One agent each, below'
                                  : OTHER_ROLES.map((r) => current.role_agents[r.key] || 'Not set')
                                      .filter((v, i, all) => all.indexOf(v) === i)
                                      .join(', ')}
                              </td>
                              <td>{order}</td>
                            </tr>
                            {others &&
                              OTHER_ROLES.map((r) => (
                                <tr key={r.key} className="ws-sub">
                                  <th scope="row">{r.label}</th>
                                  <td>{role(r.key, r.label)}</td>
                                  <td>{order}</td>
                                </tr>
                              ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </QueryState>
                  <p className="src">
                    The usage-limit order is shared with Chats; a worker that switches keeps its
                    ticket and run. <Link to="/settings#chats">Change it in Chats</Link>.
                  </p>
                </Box>
              </div>
              <div className="ws-col">
                <Box title="Cloud spending">
                  <QueryState
                    query={workers}
                    skeleton={<Skeleton lines={3} label="Loading cost" />}
                  >
                    {(list) => <Spending data={list} />}
                  </QueryState>
                </Box>
                <Box title="Sign-ins for other machines">
                  <QueryState query={chats} skeleton={agentsLoading}>
                    {() =>
                      !runner ? (
                        <p className="src">
                          The sign-ins show once the runner reports its agents.{' '}
                          <Link to={paths.settings('chats')}>How to start it</Link>
                        </p>
                      ) : rows.length ? (
                        <ul className="ws-signins">
                          {rows.map((row) => (
                            <li key={row.agent} data-sign-in={row.agent}>
                              <strong>{row.agent}</strong>
                              {row.preset ? (
                                <div>
                                  <select
                                    aria-label={`${row.agent} sign-in on other machines`}
                                    value={row.method}
                                    onChange={(event) =>
                                      update({
                                        remote_sign_in: {
                                          ...current.remote_sign_in,
                                          [row.agent]: event.target.value as SignInMethod,
                                        },
                                      })
                                    }
                                  >
                                    <option value="copy_from_this_pc">
                                      Copy my sign-in from this PC
                                    </option>
                                    <option value="signed_in_on_machine">
                                      Signed in on that machine
                                    </option>
                                  </select>
                                  <div className="src">
                                    {row.method === 'copy_from_this_pc'
                                      ? SIGN_OUT_WARNING
                                      : 'The machine uses its own sign-in.'}
                                  </div>
                                </div>
                              ) : (
                                <div>
                                  Signed in on that machine
                                  <div className="src">
                                    Docket can copy only the Codex and Claude ACP sign-ins.
                                  </div>
                                </div>
                              )}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="src">Choose agents by role first.</p>
                      )
                    }
                  </QueryState>
                  <p className="src">
                    A copied sign-in is handed to the worker for its life and wiped after.
                  </p>
                  <GitHubToken machines={machines} project={key} known={!!data} />
                </Box>
              </div>
            </div>
            <div className="ws-save">
              {/* Until the agents are read no preset is known, so Save would lose a copy. */}
              <Button
                variant="primary"
                disabled={saving || !draft || !chats.data}
                onClick={() => void save()}
              >
                {saving ? 'Saving…' : 'Save worker settings'}
              </Button>
              {error && (
                <>
                  <p role="alert" className="ws-error">
                    {error}
                  </p>
                  <Button onClick={reload}>Reload</Button>
                </>
              )}
            </div>
            {editing && (
              <MachineEditor
                project={key}
                machine={editing === 'new' ? null : editing}
                sort={Math.max(machines.length, ...machines.map((m) => m.sort + 1))}
                presets={boxPresets(machines)}
                projects={projects.map((p) => p.key)}
                providerKeys={machines.find((m) => m.kind === 'local')?.facts.provider_keys}
                onClose={() => setEditing(null)}
                onSaved={() => {
                  setEditing(null);
                  showToast('Machine saved.');
                  void qc.invalidateQueries({ queryKey: queryKeys.workers() });
                }}
              />
            )}
          </>
        )
      }
    </QueryState>
  );
}

/** The project's hold and each held epic: set on Agents, shown here, never changed by Save. */
function Holds({ held, data }: { held: boolean; data: Workers | undefined }) {
  const epics = (data?.groups ?? []).filter((group) => group.epic_id && group.held);
  if (!held && !epics.length) return null;
  return (
    <ul className="ws-holds">
      {held && (
        <li>
          New starts are held. Release them on <Link to={paths.agents()}>Agents</Link>.
        </li>
      )}
      {epics.map((group) => (
        <li key={group.epic_id}>{group.title} holds its new starts.</li>
      ))}
    </ul>
  );
}

/** `now` is when the answer was read, so an age reads the same on every render. */
function Machines({
  data,
  now,
  onEdit,
}: {
  data: Workers;
  now: number;
  onEdit: (m: Machine | 'new') => void;
}) {
  return (
    <>
      {data.runner.state === 'off' && (
        <Callout tone="warn" role="status">
          <strong>Runner not running.</strong> Workers need the Docket runner on this PC.{' '}
          <Link to={paths.settings('chats')}>How to start it</Link>
        </Callout>
      )}
      <div className="tablewrap">
        <table className="ws-table">
          <thead>
            <tr>
              <th scope="col">Machine</th>
              <th scope="col">Kind</th>
              <th scope="col">Slots</th>
              <th scope="col">State</th>
              <th scope="col">
                <span className="sr">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data.machines.map((machine) => {
              const words = machineWords(machine, data, now);
              return (
                <tr key={machine.id}>
                  <th scope="row">{machine.name}</th>
                  <td>{words.kind}</td>
                  <td>{words.slots}</td>
                  <td>
                    <span className={`ws-${words.tone}`}>{words.state}</span>
                    <div className="src">{words.facts}</div>
                    <Details text={words.detail} of={machine.name} />
                  </td>
                  <td>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Edit ${machine.name}`}
                      onClick={() => onEdit(machine)}
                    >
                      Edit
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="ws-add">
        <Button size="sm" onClick={() => onEdit('new')}>
          Add a machine…
        </Button>{' '}
        <span className="src">
          A computer you reach by SSH, or a cloud provider by the commands that create, reach and
          delete a box. The runner checks a machine when it starts and when you change the machine.
        </span>
      </p>
    </>
  );
}

function Spending({ data }: { data: Workers }) {
  const boxes = data.machines.filter((machine) => machine.kind === 'box');
  const costs = epicCosts(data.groups);
  return (
    <>
      {boxes.length ? (
        <ul className="ws-caps">
          {boxes.map((machine) => (
            <CapRow key={`${machine.id}-${machine.version}`} machine={machine} data={data} />
          ))}
        </ul>
      ) : (
        <p className="src">No cloud box provider yet. Add one under Machines.</p>
      )}
      <p className="src">No new box past the cap. Every box is deleted when its worker ends.</p>
      <h3>This week by epic</h3>
      {costs.length ? (
        <ul className="ws-costs">
          {costs.map((cost) => (
            <li key={cost.id ?? 'none'}>
              <span>{cost.title}</span> <strong>{cost.cost}</strong>
              {cost.tokens && <span className="src"> · {cost.tokens}</span>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="src">No worker cost this week.</p>
      )}
      <p className="src">
        {ESTIMATES} Estimated from box hours at your price and the tokens agents report.
      </p>
    </>
  );
}

function CapRow({ machine, data }: { machine: Machine; data: Workers }) {
  const qc = useQueryClient();
  const cap = capOf(machine, data);
  const [value, setValue] = useState(
    machine.weekly_cap_usd === null ? '' : String(machine.weekly_cap_usd),
  );
  const [saving, setSaving] = useState(false);
  const id = useId();
  const save = async () => {
    setSaving(true);
    try {
      await apiClient['workers.updateMachine']({
        params: { id: machine.id },
        body: {
          project_key: machine.project_key,
          name: machine.name,
          kind: machine.kind,
          config: machine.config,
          slots: machine.slots,
          sort: machine.sort,
          hourly_price_usd: machine.hourly_price_usd,
          weekly_cap_usd: value.trim() ? Number(value) : null,
          expected_version: machine.version,
          idempotency_key: crypto.randomUUID(),
        },
      });
      showToast(`Weekly cap for ${machine.name} saved.`);
      await qc.invalidateQueries({ queryKey: queryKeys.workers() });
    } catch (failure) {
      showErrorToast(failure);
    } finally {
      setSaving(false);
    }
  };
  return (
    <li className="ws-cap">
      <strong>{machine.name}</strong>
      <span className="ws-meter" aria-hidden="true">
        <i style={{ width: `${Math.round(cap.share * 100)}%` }} />
      </span>
      <span>{cap.text}</span>
      <span className="ws-capedit">
        <label htmlFor={id} className="sr">
          {machine.name} weekly cap in dollars
        </label>
        $
        <input
          id={id}
          type="number"
          min={0}
          step="any"
          className="input ws-num"
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        <Button
          size="sm"
          disabled={saving}
          aria-label={`Save cap for ${machine.name}`}
          onClick={() => void save()}
        >
          Save cap
        </Button>
      </span>
    </li>
  );
}

function GitHubToken({
  machines,
  project,
  known,
}: {
  machines: Machine[];
  project: string;
  known: boolean;
}) {
  const state = tokenState(known ? machines : [], project);
  const copy = (text: string) =>
    void navigator.clipboard
      .writeText(text)
      .then(() => showToast('Command copied.'))
      .catch(showErrorToast);
  return (
    <div className="ws-github" data-github-token="">
      <strong>GitHub</strong>{' '}
      <span
        className={state.kind === 'saved' ? 'ws-ok' : state.kind === 'none' ? 'ws-warn' : 'ws-mut'}
      >
        {state.text}
      </span>
      {state.kind === 'saved' && (
        <p className="src">Limited to this project’s repositories. Never stored in Docket.</p>
      )}
      {state.kind === 'none' && (
        <>
          <p className="src">
            Save a fine-grained token, limited to this project’s repositories, on this PC with:
          </p>
          <pre className="code" tabIndex={0}>
            {state.step}
          </pre>
          <Button size="sm" onClick={() => copy(state.step)}>
            Copy command
          </Button>
        </>
      )}
      {state.kind === 'unknown' && (
        <p className="src">The runner says which projects have a token once it runs.</p>
      )}
    </div>
  );
}
