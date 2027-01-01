/**
 * Agents, Workers (DKT-452, UI_SPEC §6.6): the machines, the workers under their epic's
 * producer, and the tickets waiting to start with why. `workersModel.ts` has the words.
 */
import { queryOptions, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Link } from 'react-router';
import { apiClient } from '../../app/queryClient';
import { QueryState } from '../../app/QueryState';
import { useShell, type Scope } from '../../app/ShellState';
import {
  Button,
  Callout,
  Dialog,
  DialogCancel,
  EmptyState,
  IconButton,
  Section,
} from '../../components/kit';
import { queryKeys } from '../../lib/api';
import { plural } from '../../lib/format';
import { paths } from '../../lib/paths';
import { runOwnerMutation, showErrorToast, toastSuccess } from '../../lib/undo';
import {
  agentName,
  costOf,
  detailOf,
  duration,
  groupSummary,
  isOpen,
  isDaytona,
  limitsOf,
  machineOf,
  money,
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
import { worded } from './workerReasons';
import {
  goneConfirm,
  leftBoxesSummary,
  leftBoxLine,
  OTHER_BOXES_EXPLAIN,
  otherBoxesSummary,
  otherBoxLine,
  type LeftBox,
  type OtherBox,
} from './leftBoxes';
import { CloudInsights, DaytonaBudget } from './Daytona';
import './workers.css';

const LIMIT = 20;
const LONG = 90;
const RUNNER_HELP = '/settings#chats';
/** What every row needs to say where it runs and how long ago, and to write to its worker. */
type Context = {
  machines: Machine[];
  now: number;
  runnerOff: boolean;
  onMessage: (row: Row) => void;
  onStop: (row: Row) => void;
  /** DKT-738: the owner's Start, and the tickets it may reach from the waiting list. */
  onStart: (itemId: string) => void;
  waiting: Set<string>;
};
/** Shows the rest of a list and puts the focus on the first link that this adds. */
function showAll(setAll: (all: boolean) => void, listId: string, rows: string) {
  flushSync(() => setAll(true));
  const added = document.getElementById(listId)?.querySelectorAll(rows)[LIMIT];
  added?.querySelector('a')?.focus();
}

/** The workers list; Agents reads it too, to scroll to Workspaces once it has rendered (DKT-790). */
export function workersQuery(scope: Scope) {
  const project = scope === 'all' ? undefined : scope;
  return queryOptions({
    queryKey: [...queryKeys.workers(), scope],
    queryFn: () => apiClient['workers.list']({ query: project ? { project } : {} }),
    refetchInterval: 30_000,
  });
}

export function WorkersSection() {
  const { scope } = useShell();
  const project = scope === 'all' ? undefined : scope;
  const query = useQuery(workersQuery(scope));
  const settings = useQuery({
    queryKey: queryKeys.workerSettings(scope),
    queryFn: () => apiClient['workers.settings']({ params: { key: scope } }),
    enabled: !!project,
  }).data?.settings;
  const data = query.data;
  const view = data && viewOf(data);
  const notSetUp = !!view && !view.open && data.docket_projects?.length === 0;
  // Above the rows, so that a failed reload or a finished worker can't close it.
  const [writing, setWriting] = useState<Row | null>(null);
  const [stopping, setStopping] = useState<Row | null>(null);
  const [pastLimit, setPastLimit] = useState<string | null>(null);
  const [clearing, setClearing] = useState<LeftBox | null>(null);
  const client = useQueryClient();
  const start = (itemId: string) =>
    void startWorker(client, itemId, false).catch((cause: unknown) =>
      // Only the caps hold it, and Settings let the owner go past them after a confirm.
      (cause as { details?: { over_cap?: unknown } })?.details?.over_cap === true
        ? setPastLimit(itemId)
        : showErrorToast(cause),
    );
  const body = useRef<HTMLDivElement>(null);
  const close = () => {
    flushSync(() => {
      setWriting(null);
      setStopping(null);
      setPastLimit(null);
      setClearing(null);
    });
    // The button that opened it may be gone with its row.
    if (document.activeElement === document.body) body.current?.focus();
  };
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
          : `${plural(view.open, 'worker')} · ${waiting} waiting to start · this week ${money(data.week_cost_usd)} (estimate)`)
      }
      extraHead={
        project &&
        settings?.started_by === 'docket' && (
          <HoldStarts key={project} project={project} settings={settings} />
        )
      }
    >
      <div ref={body} tabIndex={-1}>
        <QueryState query={query}>
          {(d) =>
            notSetUp ? (
              <NotSetUp data={d} project={project} onClear={setClearing} />
            ) : (
              <Running
                data={d}
                now={query.dataUpdatedAt}
                onMessage={setWriting}
                onStop={setStopping}
                onStart={start}
                onClear={setClearing}
              />
            )
          }
        </QueryState>
      </div>
      {writing && <MessageDialog row={writing} onClose={close} />}
      {stopping && <StopDialog row={stopping} onClose={close} />}
      {pastLimit && <PastLimitDialog itemId={pastLimit} onClose={close} />}
      {clearing && <BoxGoneDialog box={clearing} onClose={close} />}
    </Section>
  );
}

type HoldState = { held: boolean; version: number };
function HoldStarts({ project, settings }: { project: string; settings: HoldState }) {
  const client = useQueryClient();
  // The choice shows at once, and until settings newer than the ones it changed are read.
  const [choice, setChoice] = useState<HoldState | null>(null);
  const [saving, setSaving] = useState(false);
  const change = async (held: boolean) => {
    if (saving) return;
    setChoice({ held, version: settings.version });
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
    } catch (error) {
      setChoice(null);
      showErrorToast(error);
    }
    await client.invalidateQueries({ queryKey: queryKeys.workers() });
    setSaving(false);
  };
  return (
    <label className="wk-hold">
      <input
        type="checkbox"
        checked={choice?.version === settings.version ? choice.held : settings.held}
        onChange={(event) => void change(event.target.checked)}
      />
      Hold new starts for {project}
    </label>
  );
}

function NotSetUp({
  data,
  project,
  onClear,
}: {
  data: Workers;
  project: string | undefined;
  onClear: (box: LeftBox) => void;
}) {
  const chats = useQuery({
    queryKey: [...queryKeys.workers(), 'agents', project],
    queryFn: () => apiClient['chats.settings']({ params: { key: project! } }),
    enabled: !!project,
  });
  const agents = (chats.data?.runner?.agents ?? [])
    .filter((agent) => agent.signed_in && (!agent.project_key || agent.project_key === project))
    .map((agent) => agentName(agent.name));
  return (
    <div className="stack wk" data-workers="not-set-up">
      <CloudInsights data={data} />
      {/* A box left behind may still cost money, also once no project starts workers here. */}
      <LeftBoxes boxes={data.left_boxes ?? []} onClear={onClear} />
      <OtherBoxes boxes={data.other_boxes ?? []} />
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
      <Link className="btn sm" to={paths.settings('workers')}>
        Open Settings
      </Link>
    </div>
  );
}

type RunningProps = Pick<Context, 'now' | 'onMessage' | 'onStop' | 'onStart'> & {
  data: Workers;
  /** DKT-701: "This box is gone" on a box left behind. */
  onClear: (box: LeftBox) => void;
};
function Running({ data, now, onMessage, onStop, onStart, onClear }: RunningProps) {
  const view = viewOf(data);
  const waiting = new Set(view.waiting.map((wait) => wait.item_id));
  // A ticket whose worker is open is reached by a message, not by Start.
  const busy = new Set(
    data.groups.flatMap((g) =>
      g.rows.filter((r) => r.role === 'implementer' && isOpen(r)).map((r) => r.item_id),
    ),
  );
  const runnerOff = data.runner.state === 'off';
  const limits = limitsOf(view.waiting);
  return (
    <div className="stack wk" data-workers="running">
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
      <CloudInsights data={data} />
      <LeftBoxes boxes={data.left_boxes ?? []} onClear={onClear} />
      <OtherBoxes boxes={data.other_boxes ?? []} />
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
                <th scope="col">Estimated cost</th>
                <th scope="col">
                  <span className="sr">Actions</span>
                </th>
              </tr>
            </thead>
            {view.groups.map((group) => (
              <EpicGroup
                key={group.group.epic_id ?? 'none'}
                view={group}
                context={{
                  machines: data.machines,
                  now,
                  runnerOff,
                  onMessage,
                  onStop,
                  onStart,
                  waiting,
                }}
              />
            ))}
          </table>
        </div>
      ) : (
        <EmptyState text="No workers are running." />
      )}
      <WaitingList waiting={view.waiting} runnerOff={runnerOff} busy={busy} onStart={onStart} />
    </div>
  );
}

function MachineCard({ machine, data, now }: { machine: Machine; data: Workers; now: number }) {
  const { kind, state, slots, facts, detail } = machineOf(machine, data, now);
  return (
    <div className="card wk-machine" data-machine={machine.id}>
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
      {isDaytona(machine) && <DaytonaBudget machine={machine} data={data} />}
      <div className="src">{facts}</div>
      <Details text={detail} of={machine.name} />
    </div>
  );
}

/** A text over about three lines is cut, and a button shows the rest. */
function Long({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  if (text.length <= LONG) return text;
  return (
    <>
      {open ? text : `${text.slice(0, LONG).trimEnd()}…`}{' '}
      <button type="button" className="linkbtn" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Show less' : 'Show all of it'}
      </button>
    </>
  );
}

/** A raw text that Docket has no plain words for. */
export function Details({ text, of }: { text: string | null | undefined; of: string }) {
  if (!text) return null;
  return (
    <details className="src">
      <summary>
        Details<span className="sr"> of {of}</span>
      </summary>
      <div>{text}</div>
    </details>
  );
}

/** The first line is the fact; the rest are smaller notes under it. */
function Lines({ lines }: { lines: (string | null | undefined)[] }) {
  const [first, ...rest] = lines.filter((line): line is string => !!line);
  return (
    <>
      <div>{first && <Long text={first} />}</div>
      {rest.map((line) => (
        <div key={line} className="src">
          {line}
        </div>
      ))}
    </>
  );
}

function MachineCell({ row, context }: { row: Row; context: Context }) {
  const machine = context.machines.find((m) => m.id === row.machine_id)?.name;
  const where = row.dispatch_id && row.state === 'parked' ? 'No process while parked' : machine;
  return (
    <td>
      <Lines lines={[where, agentName(row.agent)]} />
    </td>
  );
}

function StateCell({ row, context }: { row: Row; context: Context }) {
  const { text, dot } = stateOf(row, context.now, context.runnerOff);
  return (
    <td>
      <span className={`wk-state ${dot}`}>
        <span>
          <Long text={text} />
        </span>
      </span>
      <Details text={detailOf(row)} of={row.item_id} />
      {row.elapsed_ms !== null && <div className="src">{duration(row.elapsed_ms)}</div>}
    </td>
  );
}

function EpicGroup({ view, context }: { view: View; context: Context }) {
  const { group, producer, rows } = view;
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const id = useId();
  const name = group.epic_id ?? group.title;
  return (
    <tbody id={id} data-epic={name}>
      <tr className="wk-epic">
        <th scope="rowgroup">
          {rows.length > 0 && (
            <IconButton
              icon="chev"
              aria-expanded={open}
              aria-controls={id}
              aria-label={`${open ? 'Hide' : 'Show'} the workers of ${name}`}
              onClick={() => setOpen(!open)}
            />
          )}{' '}
          {group.epic_id && <Link to={paths.item(group.epic_id)}>{group.epic_id}</Link>}{' '}
          <span className="ltitle">{group.title}</span>
          <div className="src">{groupSummary(view)}</div>
        </th>
        {producer ? (
          <>
            <td>Producer</td>
            <MachineCell row={producer} context={context} />
            <StateCell row={producer} context={context} />
            <td>
              <Lines lines={signOf(producer, context.now)} />
            </td>
          </>
        ) : (
          <td colSpan={4} />
        )}
        <td>
          <Lines lines={[money(group.week_cost_usd), 'this week']} />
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
          .map((row) => <WorkerRow key={row.dispatch_id} row={row} context={context} />)}
      {open && !all && rows.length > LIMIT && (
        <tr>
          <td colSpan={7} className="wk-kid">
            <Button size="sm" onClick={() => showAll(setAll, id, '[data-worker]')}>
              Show all {rows.length} workers
            </Button>
          </td>
        </tr>
      )}
    </tbody>
  );
}

function WorkerRow({ row, context }: { row: ShownRow; context: Context }) {
  const canWrite = row.run_id && isOpen(row) && !['queued', 'ending'].includes(row.state);
  // DKT-687: a parked worker runs nothing to stop.
  const canStop =
    row.dispatch_id &&
    row.role !== 'producer' &&
    isOpen(row) &&
    !row.stopped_by_owner_at &&
    !['parked', 'ending'].includes(row.state);
  // DKT-738: a worker the owner stopped starts again here, unless its ticket waits below.
  const canStart =
    row.role === 'implementer' &&
    !!row.stopped_by_owner_at &&
    row.item_status === 'progress' &&
    !context.waiting.has(row.item_id) &&
    (isOpen(row) ? row.state === 'parked' : !!row.run_id);
  return (
    <tr data-worker={row.item_id} data-state={row.state}>
      <td className="wk-kid">
        <Link to={paths.item(row.item_id)}>{row.item_id}</Link>{' '}
        <span className="ltitle">{row.title}</span>
      </td>
      <td>{roleName(row.role)}</td>
      <MachineCell row={row} context={context} />
      <StateCell row={row} context={context} />
      <td>
        <Lines lines={signOf(row, context.now)} />
      </td>
      <td>
        <Lines lines={costOf(row)} />
      </td>
      <td>
        {canWrite && (
          <Button
            size="sm"
            aria-label={`Message the worker on ${row.item_id}`}
            onClick={() => context.onMessage(row)}
          >
            Message
          </Button>
        )}
        {canStop && (
          <Button
            size="sm"
            variant="danger-text"
            aria-label={`Stop the worker on ${row.item_id}`}
            onClick={() => context.onStop(row)}
          >
            Stop
          </Button>
        )}
        {canStart && (
          <Button
            size="sm"
            aria-label={`Start the worker on ${row.item_id} again`}
            onClick={() => context.onStart(row.item_id)}
          >
            Start
          </Button>
        )}
      </td>
    </tr>
  );
}

function MessageDialog({ row, onClose }: { row: Row; onClose: () => void }) {
  const client = useQueryClient();
  const id = useId();
  const [text, setText] = useState('');
  // A repeated send of the same text is one message; an edited text is another.
  const sent = useRef({ text: '', key: '' });
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => void (closed.current = true);
  }, []);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const body = text.trim();
  const send = async () => {
    if (!body || sending) return;
    setSending(true);
    setError(null);
    if (sent.current.text !== body) sent.current = { text: body, key: crypto.randomUUID() };
    try {
      const { mutation_id } = await apiClient['workers.message']({
        params: { id: row.dispatch_id! },
        body: { text: body, idempotency_key: sent.current.key },
      });
      toastSuccess(`Message queued for the worker on ${row.item_id}`, mutation_id);
      void client.invalidateQueries({ queryKey: queryKeys.workers() });
      if (!closed.current) onClose();
    } catch (cause) {
      if (closed.current) return showErrorToast(cause);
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
      <label className="f" htmlFor={id}>
        It reaches the worker as its next prompt.
      </label>
      <textarea
        id={id}
        rows={5}
        maxLength={4000}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      {error && (
        <div className="field-err" role="alert">
          {error}
        </div>
      )}
    </Dialog>
  );
}

export function StopDialog({ row, onClose }: { row: Row; onClose: () => void }) {
  const client = useQueryClient();
  const key = useRef(crypto.randomUUID());
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => void (closed.current = true);
  }, []);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stop = async () => {
    if (stopping) return;
    setStopping(true);
    setError(null);
    try {
      const { mutation_id } = await apiClient['workers.stop']({
        params: { id: row.dispatch_id! },
        body: { idempotency_key: key.current },
      });
      toastSuccess(`Stopped the worker on ${row.item_id}`, mutation_id);
      void client.invalidateQueries({ queryKey: queryKeys.workers() });
      if (!closed.current) onClose();
    } catch (cause) {
      if (closed.current) return showErrorToast(cause);
      setError(cause instanceof Error ? cause.message : 'The worker was not stopped.');
      setStopping(false);
    }
  };
  return (
    <Dialog
      title={`Stop the ${roleName(row.role).toLowerCase()} on ${row.item_id}?`}
      onClose={onClose}
      destructive
      footer={
        <>
          <DialogCancel onClick={onClose} />
          <Button variant="danger" onClick={() => void stop()}>
            Stop worker
          </Button>
        </>
      }
    >
      <p>
        Its agent stops now. A claimed ticket stays claimed and its run is parked; a message from
        you or its producer wakes it. A worker that hadn't claimed the ticket yet isn't started
        again by Docket.
      </p>
      {error && (
        <div className="field-err" role="alert">
          {error}
        </div>
      )}
    </Dialog>
  );
}

export async function startWorker(client: QueryClient, itemId: string, overCap: boolean) {
  const { mutation_id } = await apiClient['workers.start']({
    params: { id: itemId },
    body: { ...(overCap ? { over_cap: true as const } : {}), idempotency_key: crypto.randomUUID() },
  });
  toastSuccess(`Started a worker on ${itemId}`, mutation_id);
  void client.invalidateQueries({ queryKey: queryKeys.workers() });
}

/** DKT-738: only the caps hold this start; the owner confirms going past them. */
export function PastLimitDialog({ itemId, onClose }: { itemId: string; onClose: () => void }) {
  const client = useQueryClient();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    if (starting) return;
    setStarting(true);
    setError(null);
    try {
      await startWorker(client, itemId, true);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The worker was not started.');
      setStarting(false);
    }
  };
  return (
    <Dialog
      title={`Start ${itemId} past the limit?`}
      onClose={onClose}
      initialFocus={() => document.querySelector<HTMLElement>('.dlg [data-dialog-cancel]')}
      footer={
        <>
          <DialogCancel onClick={onClose} />
          <Button variant="primary" onClick={() => void confirm()}>
            Start anyway
          </Button>
        </>
      }
    >
      <p>
        Every worker slot your Settings allow is in use. This worker starts anyway; the others keep
        running.
      </p>
      {error && (
        <div className="field-err" role="alert">
          {error}
        </div>
      )}
    </Dialog>
  );
}

/**
 * DKT-701: each cloud box that its worker left behind, in one line, from Docket's own record.
 * Only a box whose worker ended or was lost has "This box is gone".
 */
function LeftBoxes({ boxes, onClear }: { boxes: LeftBox[]; onClear: (box: LeftBox) => void }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!boxes.length) return null;
  const summary = leftBoxesSummary(boxes);
  // Closed by default, as the epic groups are, so that Workers fits however many boxes are left.
  return (
    <div className="wk-left-grp" data-left-boxes>
      <p className="wk-left-sum">
        <IconButton
          icon="chev"
          aria-expanded={open}
          aria-controls={id}
          aria-label={`${open ? 'Hide' : 'Show'} the cloud boxes left behind`}
          onClick={() => setOpen(!open)}
        />{' '}
        <strong>{summary.count}</strong> {summary.cost}
        {boxes.some((b) => b.provider === 'daytona' && b.hourly_price_usd !== null) &&
          ' (estimate)'}
        {summary.work && ` ${summary.work}`}
      </p>
      <ul id={id} className="wk-left" aria-label="Cloud boxes left behind" hidden={!open}>
        {boxes.map((box) => {
          const line = leftBoxLine(box);
          return (
            <li key={box.dispatch_id} data-left-box={box.dispatch_id} data-state={box.state}>
              <span>
                <Link to={paths.item(box.item_id)}>{box.item_id}</Link>{' '}
                <span className="ltitle">{box.title}</span>
                {` · ${line.work} · ${line.why} ${line.cost}${box.provider === 'daytona' && box.hourly_price_usd !== null ? ' (estimate)' : ''} ${line.todo}`}
              </span>
              {line.canClear && (
                <Button
                  size="sm"
                  aria-label={`This box is gone: ${box.item_id}`}
                  onClick={() => onClear(box)}
                >
                  This box is gone
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * DKT-793: each box that another Docket instance named, or that was named before instances, so that
 * none bills unseen. Closed by default as the list above; named only, with no This box is gone.
 */
function OtherBoxes({ boxes }: { boxes: OtherBox[] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!boxes.length) return null;
  const summary = otherBoxesSummary(boxes);
  return (
    <div className="wk-left-grp" data-other-boxes>
      <p className="wk-left-sum">
        <IconButton
          icon="chev"
          aria-expanded={open}
          aria-controls={id}
          aria-label={`${open ? 'Hide' : 'Show'} the cloud boxes of another Docket`}
          onClick={() => setOpen(!open)}
        />{' '}
        <strong>{summary.count}</strong> {summary.cost}
        {boxes.some((b) => b.provider === 'daytona' && b.hourly_price_usd !== null) &&
          ' (estimate)'}{' '}
        {summary.cant}
      </p>
      <div id={id} hidden={!open}>
        <p className="wk-other-explain">{OTHER_BOXES_EXPLAIN}</p>
        <ul className="wk-left" aria-label="Cloud boxes of another Docket">
          {boxes.map((box) => {
            const line = otherBoxLine(box);
            return (
              <li key={box.dispatch_id} data-other-box={box.dispatch_id} data-state={box.state}>
                <span>
                  <Link to={paths.item(box.item_id)}>{box.item_id}</Link>{' '}
                  <span className="ltitle">{box.title}</span>
                  {` · ${line.box} · ${line.why} ${line.cost}${box.provider === 'daytona' && box.hourly_price_usd !== null ? ' (estimate)' : ''}`}
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

/** DKT-701: the owner says a box is gone, after a confirm that says what Docket can't check. */
export function BoxGoneDialog({ box, onClose }: { box: LeftBox; onClose: () => void }) {
  const client = useQueryClient();
  const key = useRef(crypto.randomUUID());
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { title, body } = goneConfirm(box);
  const clear = async () => {
    if (clearing) return;
    setClearing(true);
    setError(null);
    try {
      const { mutation_id } = await apiClient['workers.boxGone']({
        params: { id: box.dispatch_id },
        body: { idempotency_key: key.current },
      });
      toastSuccess(`The box of ${box.item_id} is cleared`, mutation_id);
      void client.invalidateQueries({ queryKey: queryKeys.workers() });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The box was not cleared.');
      setClearing(false);
    }
  };
  return (
    <Dialog
      title={title}
      onClose={onClose}
      destructive
      footer={
        <>
          <DialogCancel onClick={onClose} />
          <Button variant="danger" onClick={() => void clear()}>
            This box is gone
          </Button>
        </>
      }
    >
      <p>{body}</p>
      {error && (
        <div className="field-err" role="alert">
          {error}
        </div>
      )}
    </Dialog>
  );
}

function WaitingList({
  waiting,
  runnerOff,
  busy,
  onStart,
}: {
  waiting: Wait[];
  runnerOff: boolean;
  busy: Set<string>;
  onStart: (itemId: string) => void;
}) {
  const [all, setAll] = useState(false);
  const id = useId();
  return (
    <div>
      <h4 id={id}>Waiting to start</h4>
      {waiting.length ? (
        <ul className="wk-waiting" id={`${id}-list`} aria-labelledby={id}>
          {waiting.slice(0, all ? undefined : LIMIT).map((wait) => (
            <li key={`${wait.item_id} ${wait.role}`}>
              <Link to={paths.item(wait.item_id)}>{wait.item_id}</Link>
              <span className="ltitle">
                {wait.title}
                {wait.role !== 'implementer' && ` · ${roleName(wait.role)}`}
              </span>
              <div className="src">
                {waitText(wait, runnerOff)}
                <Details text={worded(wait).detail} of={wait.item_id} />
              </div>
              {wait.role === 'implementer' && !busy.has(wait.item_id) && (
                <Button
                  size="sm"
                  aria-label={`Start a worker on ${wait.item_id}`}
                  onClick={() => onStart(wait.item_id)}
                >
                  Start
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState text="No tickets are waiting to start." />
      )}
      {!all && waiting.length > LIMIT && (
        <Button size="sm" onClick={() => showAll(setAll, `${id}-list`, 'li')}>
          Show all {waiting.length} waiting
        </Button>
      )}
    </div>
  );
}
