/**
 * Agents, Workers (DKT-452, UI_SPEC §6.6): the machines, the workers under their epic's
 * producer, and the tickets waiting to start with why. `workersModel.ts` has the words.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Link } from 'react-router';
import { apiClient } from '../../app/queryClient';
import { QueryState } from '../../app/QueryState';
import { useShell } from '../../app/ShellState';
import { Button, Callout, Dialog, DialogCancel, EmptyState, Section } from '../../components/kit';
import { queryKeys } from '../../lib/api';
import { plural } from '../../lib/format';
import { paths } from '../../lib/paths';
import { runOwnerMutation, showErrorToast, toastSuccess } from '../../lib/undo';
import {
  agentName,
  costOf,
  duration,
  groupSummary,
  isOpen,
  limitsOf,
  machineOf,
  money,
  ORCA_STARTS,
  roleName,
  signOf,
  stateOf,
  viewOf,
  waitText,
  type Machine,
  type Row,
  type ShownRow,
  type View,
  type Wait,
  type Workers,
} from './workersModel';
import './workers.css';

const LIMIT = 20;
const RUNNER_HELP = '/settings#chats';

export function WorkersSection() {
  const { scope } = useShell();
  const project = scope === 'all' ? undefined : scope;
  const query = useQuery({
    queryKey: [...queryKeys.workers(), scope],
    queryFn: () => apiClient['workers.list']({ query: project ? { project } : {} }),
    refetchInterval: 30_000,
  });
  const settings = useQuery({
    queryKey: [...queryKeys.workers(), 'settings', scope],
    queryFn: () => apiClient['workers.settings']({ params: { key: scope } }),
    enabled: !!project,
  }).data?.settings;
  const data = query.data;
  const view = data && viewOf(data);
  const orca = project
    ? settings?.started_by === 'orca'
    : !!data?.waiting.length && data.waiting.every((wait) => wait.reason === ORCA_STARTS);
  const notSetUp = !!view && !view.open && orca;
  const waiting = view?.waiting.length ?? 0;
  return (
    <Section
      sectionKey="workers"
      id="workers"
      title="Workers"
      summary={
        view &&
        (notSetUp
          ? `0 workers · ${plural(waiting, 'ticket')} ready to start`
          : `${plural(view.open, 'worker')} · ${waiting} waiting to start · this week ${money(data.week_cost_usd)}`)
      }
      extraHead={
        project && settings && <HoldStarts key={project} project={project} settings={settings} />
      }
    >
      <QueryState query={query}>
        {(d) =>
          notSetUp ? (
            <NotSetUp data={d} project={project} />
          ) : (
            <Running data={d} view={viewOf(d)} now={query.dataUpdatedAt} />
          )
        }
      </QueryState>
    </Section>
  );
}

function HoldStarts({
  project,
  settings,
}: {
  project: string;
  settings: { held: boolean; version: number };
}) {
  const client = useQueryClient();
  const [saving, setSaving] = useState(false);
  const change = async (held: boolean) => {
    if (saving) return;
    setSaving(true);
    try {
      await runOwnerMutation(
        () =>
          apiClient['workers.holdProject']({
            params: { key: project },
            body: {
              held,
              expected_version: settings.version,
              idempotency_key: crypto.randomUUID(),
            },
          }),
        { success: held ? `Held new starts for ${project}` : `New starts allowed for ${project}` },
      );
      await client.invalidateQueries({ queryKey: queryKeys.workers() });
    } catch (error) {
      showErrorToast(error);
    } finally {
      setSaving(false);
    }
  };
  return (
    <label className="wk-hold">
      <input
        type="checkbox"
        checked={settings.held}
        aria-disabled={saving || undefined}
        onChange={(event) => void change(event.target.checked)}
      />
      Hold new starts for {project}
    </label>
  );
}

function NotSetUp({ data, project }: { data: Workers; project: string | undefined }) {
  const chats = useQuery({
    queryKey: [...queryKeys.workers(), 'agents', project],
    queryFn: () => apiClient['chats.settings']({ params: { key: project! } }),
    enabled: !!project,
  });
  const agents = (chats.data?.runner?.agents ?? [])
    .filter((agent) => agent.signed_in && (!agent.project_key || agent.project_key === project))
    .map((agent) => agentName(agent.name));
  return (
    <div className="wk-setup" data-workers="not-set-up">
      <p>Docket starts workers here once it has a machine and an agent to use.</p>
      <ol>
        <li>
          Docket runner on this PC:{' '}
          {data.runner.state === 'off' ? (
            <>
              <strong className="wk-bad">Not running</strong>.{' '}
              <Link to={RUNNER_HELP}>How to start it</Link>
            </>
          ) : (
            <strong className="wk-ok">Running</strong>
          )}
        </li>
        {chats.data && (
          <li>
            Agents signed in: <strong>{agents.length ? agents.join(', ') : 'none yet'}</strong>
          </li>
        )}
        <li>
          Who starts workers{project && ` for ${project}`}: <strong>Orca</strong>. Switch{' '}
          {project ? 'it' : 'a project'} to Docket in Settings, Workers.
        </li>
      </ol>
      <Link className="btn" to={paths.settings()}>
        Open Settings
      </Link>
    </div>
  );
}

function Running({
  data,
  view,
  now,
}: {
  data: Workers;
  view: ReturnType<typeof viewOf>;
  now: number;
}) {
  const runnerOff = data.runner.state === 'off';
  const limits = limitsOf(view.waiting);
  return (
    <div className="wk" data-workers="running">
      {runnerOff ? (
        <Callout tone="warn" role="status">
          <strong>Runner not running.</strong> Workers need the Docket runner on this PC. Running
          workers keep their claims; nothing new starts until it is back.{' '}
          <Link to={RUNNER_HELP}>How to start it</Link>
        </Callout>
      ) : (
        limits.length > 0 && (
          <Callout tone="warn" role="status">
            <strong>Some new starts wait.</strong> {limits.join(' ')}
          </Callout>
        )
      )}
      {data.machines.length ? (
        <div className="wk-machines">
          {data.machines.map((machine) => (
            <MachineCard key={machine.id} machine={machine} data={data} now={now} />
          ))}
        </div>
      ) : (
        <EmptyState text="No machine is known yet." />
      )}
      {view.groups.length ? (
        <div className="tablewrap">
          <table className="wk-table">
            <caption className="sr">Workers by epic, with its producer first</caption>
            <thead>
              <tr>
                <th scope="col">Epic or ticket</th>
                <th scope="col">Role</th>
                <th scope="col">Machine and agent</th>
                <th scope="col">State</th>
                <th scope="col">Last sign of life</th>
                <th scope="col">Cost</th>
                <th scope="col">
                  <span className="sr">Actions</span>
                </th>
              </tr>
            </thead>
            {view.groups.map((group) => (
              <EpicGroup
                key={group.group.epic_id ?? 'none'}
                view={group}
                machines={data.machines}
                now={now}
                runnerOff={runnerOff}
              />
            ))}
          </table>
        </div>
      ) : (
        <EmptyState text="No workers are running." />
      )}
      {view.quiet > 0 && (
        <p className="src">
          {view.quiet === 1
            ? '1 more open epic has no producer or worker now.'
            : `${view.quiet} more open epics have no producer or worker now.`}
        </p>
      )}
      <WaitingList waiting={view.waiting} runnerOff={runnerOff} />
    </div>
  );
}

function MachineCard({ machine, data, now }: { machine: Machine; data: Workers; now: number }) {
  const { kind, state, slots, facts } = machineOf(machine, data, now);
  return (
    <div className="wk-machine" data-machine={machine.id}>
      <h4>
        {machine.name} <span className="src">{kind}</span>
      </h4>
      <div>
        <strong className={`wk-${state.tone}`}>{state.text}</strong> · {slots}
      </div>
      {machine.slots !== null && machine.slots <= 10 && (
        <div className="wk-slots" aria-hidden="true">
          {Array.from({ length: machine.slots }, (_, n) => (
            <i key={n} className={n < (machine.used_slots ?? 0) ? 'busy' : undefined} />
          ))}
        </div>
      )}
      <div className="src">{facts}</div>
    </div>
  );
}

/** The first line is the fact; the rest are smaller notes under it. */
function Lines({ lines }: { lines: (string | null | undefined)[] }) {
  const [first, ...rest] = lines.filter((line): line is string => !!line);
  return (
    <>
      <div className="wk-clamp" title={first && first.length > 90 ? first : undefined}>
        {first}
      </div>
      {rest.map((line) => (
        <div key={line} className="src">
          {line}
        </div>
      ))}
    </>
  );
}

function StateCell({ row, now, runnerOff }: { row: Row; now: number; runnerOff: boolean }) {
  const { text, dot } = stateOf(row, now, runnerOff);
  return (
    <td>
      <span className={`wk-state ${dot}`}>
        <span className="wk-clamp" title={text.length > 60 ? text : undefined}>
          {text}
        </span>
      </span>
      {row.elapsed_ms !== null && <div className="src">{duration(row.elapsed_ms)}</div>}
    </td>
  );
}

function EpicGroup({
  view,
  machines,
  now,
  runnerOff,
}: {
  view: View;
  machines: Machine[];
  now: number;
  runnerOff: boolean;
}) {
  const { group, producer, rows } = view;
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const id = useId();
  const name = group.epic_id ?? group.title;
  const machineName = (row: Row) => machines.find((m) => m.id === row.machine_id)?.name;
  const cost = [money(group.week_cost_usd), 'this week'];
  return (
    <tbody id={id} data-epic={name}>
      <tr className="wk-epic">
        <th scope="rowgroup">
          {rows.length > 0 && (
            <button
              type="button"
              className="wk-toggle"
              aria-expanded={open}
              aria-controls={id}
              aria-label={`${open ? 'Hide' : 'Show'} the workers of ${name}`}
              onClick={() => setOpen(!open)}
            >
              <span aria-hidden="true">{open ? '▾' : '▸'}</span>
            </button>
          )}{' '}
          {group.epic_id && <Link to={paths.item(group.epic_id)}>{group.epic_id}</Link>}{' '}
          <span className="ltitle">{group.title}</span>
          <div className="src">{groupSummary(view)}</div>
        </th>
        {producer ? (
          <>
            <td>Producer</td>
            <td>
              <Lines
                lines={[
                  machineName(producer) ?? (producer.agent && 'Outside Docket'),
                  agentName(producer.agent),
                ]}
              />
            </td>
            <StateCell row={producer} now={now} runnerOff={runnerOff} />
            <td>
              <Lines lines={signOf(producer, group, now)} />
            </td>
          </>
        ) : (
          <td colSpan={4} />
        )}
        <td>
          <Lines lines={cost} />
        </td>
        <td>
          {producer?.chat_id && (
            <Link className="btn sm" to={paths.item(group.epic_id!, 'chat')}>
              Open chat<span className="sr"> of {group.epic_id}</span>
            </Link>
          )}
        </td>
      </tr>
      {open &&
        rows
          .slice(0, all ? undefined : LIMIT)
          .map((row) => (
            <WorkerRow
              key={row.dispatch_id}
              row={row}
              view={view}
              machine={machineName(row)}
              now={now}
              runnerOff={runnerOff}
            />
          ))}
      {open && !all && rows.length > LIMIT && (
        <tr>
          <td colSpan={7} className="wk-kid">
            <Button size="sm" onClick={() => setAll(true)}>
              Show all {rows.length} workers
            </Button>
          </td>
        </tr>
      )}
    </tbody>
  );
}

function WorkerRow({
  row,
  view,
  machine,
  now,
  runnerOff,
}: {
  row: ShownRow;
  view: View;
  machine: string | undefined;
  now: number;
  runnerOff: boolean;
}) {
  const [writing, setWriting] = useState(false);
  const canWrite = row.run_id && isOpen(row) && !['queued', 'ending'].includes(row.state);
  return (
    <tr data-worker={row.item_id} data-state={row.state}>
      <td className="wk-kid">
        <Link to={paths.item(row.item_id)}>{row.item_id}</Link>{' '}
        <span className="ltitle">{row.title}</span>
      </td>
      <td>{roleName(row.role)}</td>
      <td>
        <Lines
          lines={[
            row.state === 'parked' ? 'No process while parked' : (machine ?? 'No machine yet'),
            agentName(row.agent),
          ]}
        />
      </td>
      <StateCell row={row} now={now} runnerOff={runnerOff} />
      <td>
        <Lines lines={signOf(row, view.group, now)} />
      </td>
      <td>
        <Lines lines={costOf(row)} />
      </td>
      <td>
        {canWrite && (
          <Button
            size="sm"
            aria-label={`Message the worker on ${row.item_id}`}
            onClick={() => setWriting(true)}
          >
            Message
          </Button>
        )}
        {writing && <MessageDialog row={row} onClose={() => setWriting(false)} />}
      </td>
    </tr>
  );
}

function MessageDialog({ row, onClose }: { row: Row; onClose: () => void }) {
  const client = useQueryClient();
  const id = useId();
  const [text, setText] = useState('');
  const [key] = useState(() => crypto.randomUUID());
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const body = text.trim();
  const send = async () => {
    if (!body || sending) return;
    setSending(true);
    setError(null);
    try {
      const sent = await apiClient['workers.message']({
        params: { id: row.dispatch_id! },
        body: { text: body, idempotency_key: key },
      });
      toastSuccess(`Message queued for the worker on ${row.item_id}`, sent.mutation_id);
      void client.invalidateQueries({ queryKey: queryKeys.workers() });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The message was not sent.');
      setSending(false);
    }
  };
  return (
    <Dialog
      title={`Message the worker on ${row.item_id}`}
      onClose={onClose}
      footer={
        <>
          <DialogCancel onClick={onClose} />
          <Button variant="primary" disabled={!body} onClick={() => void send()}>
            Send
          </Button>
        </>
      }
    >
      <label htmlFor={id}>It reaches the worker as its next prompt.</label>
      <textarea
        id={id}
        className="wk-message"
        rows={5}
        maxLength={4000}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      {error && (
        <Callout tone="bad" role="alert">
          {error}
        </Callout>
      )}
    </Dialog>
  );
}

function WaitingList({ waiting, runnerOff }: { waiting: Wait[]; runnerOff: boolean }) {
  const [all, setAll] = useState(false);
  const id = useId();
  return (
    <div>
      <h4 id={id}>Waiting to start</h4>
      {waiting.length ? (
        <ul className="wk-waiting" aria-labelledby={id}>
          {waiting.slice(0, all ? undefined : LIMIT).map((wait) => (
            <li key={`${wait.item_id} ${wait.role}`}>
              <Link to={paths.item(wait.item_id)}>{wait.item_id}</Link>
              <span className="ltitle">
                {wait.title}
                {wait.role !== 'implementer' && ` · ${roleName(wait.role)}`}
              </span>
              <span className="src">{waitText(wait.reason, runnerOff)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState text="No tickets are waiting to start." />
      )}
      {!all && waiting.length > LIMIT && (
        <Button size="sm" onClick={() => setAll(true)}>
          Show all {waiting.length} waiting
        </Button>
      )}
    </div>
  );
}
