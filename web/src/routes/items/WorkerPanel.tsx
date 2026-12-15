/**
 * DKT-453 (UI_SPEC §6.3.2): the ticket's Worker panel. Its worker in DKT-452's words, who started
 * it and when, the messages between worker, producer and owner, a box to write to the worker, Stop
 * and Start. It reads the same `GET /api/workers` answer as Agents > Workers; the panel adds no chat.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Link } from 'react-router';
import type { ActivityRow, ItemDetailResponse } from '@docket/shared';
import { apiClient } from '../../app/queryClient';
import { Button, Callout, leadName } from '../../components/kit';
import { queryKeys } from '../../lib/api';
import { formatClock, formatStamp, isoTitle } from '../../lib/format';
import { showErrorToast, toastSuccess } from '../../lib/undo';
import { Details, PastLimitDialog, startWorker, StopDialog } from '../agents/WorkersSection';
import {
  agentName,
  costOf,
  detailOf,
  duration,
  isOpen,
  roleName,
  shownRows,
  signOf,
  stateOf,
  viewOf,
  waitText,
  type Row,
  type ShownRow,
  type Workers,
} from '../agents/workersModel';
import { worded } from '../agents/workerReasons';
import '../agents/workers.css';
import './workerPanel.css';

const RUNNER_HELP = '/settings#chats';
const QUEUED = 'queued: delivered after its current step';

/** The workers answer of one project, shared with Agents > Workers and the epic's line. */
export function useProjectWorkers(project: string) {
  return useQuery({
    queryKey: [...queryKeys.workers(), project],
    queryFn: () => apiClient['workers.list']({ query: { project } }),
    refetchInterval: 30_000,
  });
}

/** "10:42" today, "Dec 12 10:42" on another day. */
const when = (at: string, now: number) =>
  new Date(at).toDateString() === new Date(now).toDateString() ? formatClock(at) : formatStamp(at);

/** Who started a worker, and when. */
function startedText(row: Row, now: number): string | null {
  if (!row.started_at) return null;
  const at = when(row.started_at, now);
  if (row.started_by === 'producer') return `asked for by its producer at ${at}`;
  return `started ${at} by ${row.started_by === 'owner' ? 'you' : 'Docket'}`;
}

/** "Implementer on This PC with Codex (gpt-5.5)"; a parked worker has no process anywhere. */
function whereText(row: Row, data: Workers): string {
  const machine = data.machines.find((m) => m.id === row.machine_id)?.name;
  const agent = agentName(row.agent);
  const parked = row.dispatch_id && row.state === 'parked';
  return [
    roleName(row.role),
    !parked && machine && ` on ${machine}`,
    agent && ` with ${agent}${row.model ? ` (${row.model})` : ''}`,
    parked && ', no process while parked',
  ]
    .filter(Boolean)
    .join('');
}

/** A message between worker, producer and owner, as the ticket's history recorded it. */
type Message = { row: ActivityRow; who: string; to: 'worker' | 'producer' };
/** Docket's own notes (a cleanup triage, a budget stop) aren't messages between them. */
const isMessage = (a: ActivityRow) =>
  (a.type === 'note.added' && a.to === 'worker' && a.actor_kind !== 'system') ||
  (a.type === 'producer_note.added' && a.to === 'producer' && a.actor_kind === 'agent');
function messagesOf(data: ItemDetailResponse): Message[] {
  const lead = data.item.lead ? leadName(data.item.lead) : null;
  return data.activity
    .filter(isMessage)
    .map((row) => {
      const to = row.to!;
      if (to === 'worker') return { row, to, who: row.actor_kind === 'owner' ? 'You' : 'Producer' };
      return { row, to, who: row.actor === lead ? 'Worker' : row.actor };
    })
    .reverse();
}

/** Its state, said only where the worker's row knows it: the newest message, the owner's waiting one. */
function messageState({ row, to }: Message, workers: Row[]): string | null {
  if (to !== 'worker') return null;
  for (const worker of workers) {
    const last = worker.last_message;
    if (last && last.created_at === row.at) {
      if (last.state === 'delivered') return 'delivered';
      return isOpen(worker) ? QUEUED : 'not delivered';
    }
    const owner = worker.owner_message;
    if (owner && row.actor_kind === 'owner' && owner.created_at === row.at)
      return owner.earlier || !isOpen(worker) ? 'not delivered' : QUEUED;
  }
  return null;
}

export function WorkerPanel({ data }: { data: ItemDetailResponse }) {
  const { id, project } = data.item;
  const query = useProjectWorkers(project);
  const [stopping, setStopping] = useState<Row | null>(null);
  const [pastLimit, setPastLimit] = useState<string | null>(null);
  const client = useQueryClient();
  const root = useRef<HTMLElement>(null);
  const workers = query.data;
  if (!workers) return null;
  const view = viewOf(workers);
  const rows = workers.groups.flatMap(shownRows).filter((row) => row.item_id === id);
  const waits = view.waiting.filter((wait) => wait.item_id === id);
  if (!rows.length && !waits.length) return null;
  const now = query.dataUpdatedAt;
  const runnerOff = workers.runner.state === 'off';
  const messages = messagesOf(data);
  const writable = rows.find(
    (row) => row.run_id && isOpen(row) && !['queued', 'ending'].includes(row.state),
  );
  const start = (itemId: string) =>
    void startWorker(client, itemId, false).catch((cause: unknown) =>
      // Only the caps hold it, and Settings let the owner go past them after a confirm.
      (cause as { details?: { over_cap?: unknown } })?.details?.over_cap === true
        ? setPastLimit(itemId)
        : showErrorToast(cause),
    );
  const close = () => {
    flushSync(() => {
      setStopping(null);
      setPastLimit(null);
    });
    // The button that opened it may be gone with its state.
    if (document.activeElement === document.body) root.current?.focus();
  };
  return (
    <section ref={root} tabIndex={-1} className="card wp" aria-label="Worker" data-worker-panel>
      <h3 className="wp-h">Worker</h3>
      {runnerOff && (
        <Callout tone="warn" role="status">
          <strong>Runner not running.</strong> Workers need the Docket runner on this PC.{' '}
          <Link to={RUNNER_HELP}>How to start it</Link>
        </Callout>
      )}
      {waits.map((wait) => (
        <div key={wait.role} className="wp-line" data-testid={`wait-${id}-${wait.role}`}>
          <span className="wk-state wait">
            Waiting to start: {waitText(wait, runnerOff)}
            {wait.role !== 'implementer' && ` (${roleName(wait.role).toLowerCase()})`}
          </span>
          <Details text={worded(wait).detail} of={id} />
          {wait.role === 'implementer' && (
            <span className="wp-acts">
              <Button size="sm" aria-label={`Start a worker on ${id}`} onClick={() => start(id)}>
                Start
              </Button>
            </span>
          )}
        </div>
      ))}
      {rows.map((row) => (
        <WorkerLine
          key={row.dispatch_id}
          row={row}
          data={workers}
          now={now}
          runnerOff={runnerOff}
          waiting={waits.length > 0}
          onStop={setStopping}
          onStart={start}
        />
      ))}
      {messages.length > 0 && (
        <ul className="wp-msgs" aria-label="Messages">
          {messages.map((message) => {
            const state = messageState(message, rows);
            return (
              <li key={message.row.cursor}>
                <strong>
                  {message.who} → {message.to}
                </strong>{' '}
                <span className="wp-text">{message.row.summary}</span>{' '}
                <span className="src" title={isoTitle(message.row.at)}>
                  {when(message.row.at, now)}
                  {state && ` · ${state}`}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {writable && <MessageBox row={writable} />}
      {stopping && <StopDialog row={stopping} onClose={close} />}
      {pastLimit && <PastLimitDialog itemId={pastLimit} onClose={close} />}
    </section>
  );
}

type LineProps = {
  row: ShownRow;
  data: Workers;
  now: number;
  runnerOff: boolean;
  waiting: boolean;
  onStop: (row: Row) => void;
  onStart: (itemId: string) => void;
};
function WorkerLine({ row, data, now, runnerOff, waiting, onStop, onStart }: LineProps) {
  const { text, dot } = stateOf(row, now, runnerOff);
  // Said in the message list instead, except what the list can't show.
  const signs = signOf(
    {
      ...row,
      last_message: row.last_message?.from === 'docket' ? row.last_message : null,
      owner_message: null,
    },
    now,
  );
  // DKT-687 and DKT-738: the same rules as the Workers rows.
  const canStop =
    row.dispatch_id &&
    row.role !== 'producer' &&
    isOpen(row) &&
    !row.stopped_by_owner_at &&
    !['parked', 'ending'].includes(row.state);
  const canStart =
    row.role === 'implementer' &&
    !!row.stopped_by_owner_at &&
    row.item_status === 'progress' &&
    !waiting &&
    (isOpen(row) ? row.state === 'parked' : !!row.run_id);
  const facts = [
    whereText(row, data),
    startedText(row, now),
    row.elapsed_ms !== null && duration(row.elapsed_ms),
    costOf(row).join(' · '),
  ].filter(Boolean);
  return (
    <div
      className="wp-line"
      data-testid={`worker-${row.item_id}-${row.role}`}
      data-state={row.state}
    >
      <span className={`wk-state ${dot}`}>{text}</span>
      <span className="wp-facts">{facts.join(' · ')}</span>
      <Details text={detailOf(row)} of={row.item_id} />
      {(canStop || canStart) && (
        <span className="wp-acts">
          {canStop && (
            <Button
              size="sm"
              variant="danger-text"
              aria-label={`Stop the worker on ${row.item_id}`}
              onClick={() => onStop(row)}
            >
              Stop
            </Button>
          )}
          {canStart && (
            <Button
              size="sm"
              aria-label={`Start the worker on ${row.item_id} again`}
              onClick={() => onStart(row.item_id)}
            >
              Start
            </Button>
          )}
        </span>
      )}
      {signs.length > 0 && (
        <div className="src wp-signs">
          {signs.map((line) => (
            <div key={line}>{line}</div>
          ))}
        </div>
      )}
    </div>
  );
}

/** The owner's next prompt to the worker: Enter sends, Shift+Enter makes a new line. */
function MessageBox({ row }: { row: Row }) {
  const client = useQueryClient();
  const id = useId();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A repeated send of the same text is one message; an edited text is another.
  const sent = useRef({ text: '', key: '' });
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => void (live.current = false);
  }, []);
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
      void client.invalidateQueries({ queryKey: queryKeys.item(row.item_id) });
      if (live.current) setText('');
    } catch (cause) {
      if (live.current)
        setError(cause instanceof Error ? cause.message : 'The message was not sent.');
      else showErrorToast(cause);
    }
    if (live.current) setSending(false);
  };
  return (
    <div className="wp-box">
      <label className="sr" htmlFor={id}>
        Message the worker
      </label>
      <textarea
        id={id}
        rows={1}
        maxLength={4000}
        placeholder="Message the worker"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          void send();
        }}
      />
      <Button variant="primary" disabled={!body || sending} onClick={() => void send()}>
        Send
      </Button>
      {error && (
        <div className="field-err" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
