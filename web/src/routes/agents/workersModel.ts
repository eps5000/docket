/** DKT-452: what the Workers section says. Pure words; each fact is said once. */
import type { RouteResult } from '@docket/shared';
import { formatClock, formatStamp, plural } from '../../lib/format';
import { formatUsd } from '../usage/usageText';
import { daytonaQuota, snapshotFailure, inline, LOSS, say, worded } from './workerReasons';

export type Workers = RouteResult<'workers.list'>;
export type Group = Workers['groups'][number];
export type Row = Group['rows'][number];
export type Machine = Workers['machines'][number];
export type Wait = Workers['waiting'][number];

const ENDED = ['ended', 'lost'];
const MAX_RESTARTS = 2;
const sentence = (word: string) => {
  const text = word.replace(/[_-]+/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
};
export const roleName = sentence;
export const agentName = (agent: string | null) =>
  agent === 'claude-code' ? 'Claude Code' : agent && sentence(agent);
/** "10 s", "42 min", "1 h 05 min", "2 d 1 h". */
export function duration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  const min = Math.floor(s / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 ? `${h} h ${String(min % 60).padStart(2, '0')} min` : `${h} h`;
  return h % 24 ? `${Math.floor(h / 24)} d ${h % 24} h` : `${h / 24} d`;
}
const ago = (at: string, now: number) => {
  const ms = now - Date.parse(at);
  return ms < 1000 ? 'just now' : `${duration(ms)} ago`;
};
export const money = (usd: number) =>
  usd > 0 && usd < 0.01 ? formatUsd(usd) : `~${formatUsd(usd)}`;

export const isOpen = (row: Row) => !ENDED.includes(row.state);
/** Queued or starting after a loss or a failed start, and not yet back on its run. */
const restarting = (row: Row) =>
  row.restarts > 0 && !row.run_id && ['queued', 'starting'].includes(row.state);
/** How a worker of this week ended. */
function historyOf(row: Row): string {
  if (row.state === 'lost') return 'Lost';
  if (/^(Run interrupted|Stopped by (the )?owner)/.test(row.reason ?? '')) return 'Stopped';
  if (row.end_outcome === 'failed') return 'Failed';
  if (row.end_outcome !== 'ended') return 'Ended';
  return row.run_id ? 'Finished' : 'Stopped';
}
const keyOf = (row: { item_id: string; role: string }) => `${row.item_id} ${row.role}`;

export type ShownRow = Row & { before?: Row };
/** The newest worker of each ticket and role: open ones first, then those that ended. */
export function shownRows(group: Group): ShownRow[] {
  const newest = new Map<string, ShownRow>();
  for (const row of group.rows) {
    if (row.role === 'producer' && !row.dispatch_id) continue;
    const before = newest.get(keyOf(row));
    newest.delete(keyOf(row));
    const again = before && restarting(row) && /Lost|Failed/.test(historyOf(before));
    newest.set(keyOf(row), { ...row, before: again ? before : undefined });
  }
  // A first start that still waits is in the Waiting to start list.
  const rows = [...newest.values()].filter((row) => row.state !== 'queued' || row.restarts > 0);
  return [...rows.filter(isOpen), ...rows.filter((row) => !isOpen(row))];
}

export type View = {
  group: Group;
  producer: Row | undefined;
  rows: ShownRow[];
  open: number;
};
export function viewOf(data: Workers) {
  const all: View[] = data.groups.map((group) => {
    const rows = shownRows(group);
    const producer = group.rows.find((row) => row.role === 'producer' && !row.dispatch_id);
    return { group, producer, rows, open: rows.filter(isOpen).length };
  });
  const quiet = (v: View) =>
    !v.rows.length && !v.group.held && (!v.producer || v.producer.state === 'waiting');
  const number = (v: View) => Number(v.group.epic_id?.split('-').at(-1) ?? Infinity);
  const shown = all
    .filter((v) => !quiet(v))
    .sort(
      (a, b) =>
        Number(!a.group.epic_id) - Number(!b.group.epic_id) ||
        Number(!a.open) - Number(!b.open) ||
        a.group.project.localeCompare(b.group.project) ||
        number(a) - number(b),
    );
  const busy = new Set(shown.flatMap((v) => v.rows.filter(isOpen).map(keyOf)));
  // A snapshot is prepared before the sandbox starts. Keep Start disabled while
  // the runner owns that dispatch, including when the epic is collapsed.
  const snapshots: Wait[] = [];
  const daytona = new Set(data.machines.filter(isDaytona).map((m) => m.id));
  for (const { group, rows } of shown)
    for (const row of rows) {
      if (row.state !== 'starting' || !row.machine_id || !daytona.has(row.machine_id)) continue;
      const project = row.item_id.split('-')[0]!;
      const started = row.last_output_at
        ? ' (started ' + formatClock(row.last_output_at) + ')'
        : '';
      const reason = row.last_output?.startsWith('Building Daytona snapshot from ')
        ? `Building ${project}'s Daytona snapshot from ${row.last_output.slice('Building Daytona snapshot from '.length)}${started}. The sandbox starts when it's ready.`
        : row.last_output === 'Waiting for Daytona snapshot'
          ? `Waits for ${project}'s snapshot, which another start is building.`
          : null;
      if (reason)
        snapshots.push({
          project,
          item_id: row.item_id,
          role: row.role,
          title: row.title,
          epic: group.epic_id,
          reason:
            data.runner.state === 'off'
              ? `${project}’s Daytona snapshot status is unknown while the runner is off.`
              : reason,
        });
    }
  return {
    groups: shown,
    open: shown.reduce((sum, v) => sum + v.open, 0),
    // Snapshot progress is visible even with the epic collapsed.
    waiting: [...data.waiting.filter((wait) => !busy.has(keyOf(wait))), ...snapshots],
  };
}

/** "2 workers: 1 working · 1 parked · 1 finished this week". */
export function groupSummary({ rows, open, group }: View): string {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const word = row.state === 'queued' ? 'waiting to start' : row.state;
    const said = sentence(isOpen(row) ? word : historyOf(row)).toLowerCase();
    counts.set(said, (counts.get(said) ?? 0) + 1);
  }
  const parts = [...counts].map(([word, n]) => `${n} ${word}`).join(' · ');
  const head = open ? plural(open, 'worker') : 'No workers now';
  const said = parts && `${head}: ${parts}${rows.length > open ? ' this week' : ''}`;
  return [said || head, group.held && 'new starts held'].filter(Boolean).join(' · ');
}

const lastSignAt = (row: Row) =>
  [row.last_output_at, row.last_write_at]
    .filter((at) => at !== null)
    .sort()
    .at(-1) ?? null;

/** The State column: its word, and the dot beside it. */
export function stateOf(
  row: ShownRow,
  now: number,
  runnerOff: boolean,
): { text: string; dot: string } {
  const producer = row.role === 'producer' && !row.dispatch_id;
  if (producer && runnerOff && row.machine_id) return { text: 'Runner not running', dot: 'park' };
  const because = (word: string, reason: string | null) =>
    reason ? `${word}: ${inline(reason)}` : word;
  // DKT-687: parked or ended, it is the owner's stop that the row says.
  if (row.stopped_by_owner_at) return { text: 'Stopped by the owner', dot: 'park' };
  if (restarting(row)) {
    const wait = row.state === 'queued' && row.reason ? waitText(row, runnerOff) : null;
    return {
      text: because(`Starting again (${row.restarts} of ${MAX_RESTARTS})`, wait),
      dot: 'start',
    };
  }
  if (!isOpen(row)) {
    const word = historyOf(row);
    const dot = word === 'Lost' || word === 'Failed' ? 'bad' : 'park';
    return { text: because(word, worded(row).text), dot };
  }
  switch (row.state) {
    case 'idle':
      return { text: 'Idle: wakes on events', dot: '' };
    case 'working':
      return { text: 'Working', dot: '' };
    case 'starting':
      return { text: 'Starting', dot: 'start' };
    case 'waiting':
      return producer ? { text: 'No producer now', dot: 'park' } : { text: 'Waiting', dot: 'wait' };
    case 'parked':
      return { text: because('Parked', row.reason), dot: 'park' };
    case 'stalled': {
      if (row.reason?.startsWith('Turn ended')) return { text: 'Stalled', dot: 'bad' };
      const at = lastSignAt(row);
      const silent = at ? now - Date.parse(at) : (row.elapsed_ms ?? 0);
      return { text: `Stalled: silent ${duration(silent)}`, dot: 'bad' };
    }
    default:
      return { text: sentence(row.state), dot: 'park' };
  }
}

/** The raw text behind Details: why it waits or ended, or why the worker before it did. */
export const detailOf = (row: ShownRow) =>
  worded(row).detail ?? (row.before ? worded(row.before).detail : null);

/** When a worker ended, and for a loss what the runner saw. */
function endText({ reason, ended_at }: Row): string {
  const found = LOSS.exec(reason ?? '');
  if (!found) return ended_at ? `Ended at ${formatStamp(ended_at)}` : 'Ended';
  const [, , kind, at, until] = found;
  const what = kind === 'exited' ? 'Its process exited' : 'Its machine stopped answering';
  const silent = ended_at && duration(Date.parse(ended_at) - Date.parse(until!));
  return `${what} at ${formatStamp(at!)}${silent ? `, then no sign of life for ${silent}` : ''}`;
}
function beforeText(row: Row): string {
  if (row.state === 'lost') return endText(row);
  const { text } = worded(row);
  return text ? `Its last start failed: ${inline(text)}` : 'Its last start failed';
}
/** The Last sign of life column, one line per fact. */
export function signOf(row: ShownRow, now: number): string[] {
  const lines: string[] = [];
  const at = lastSignAt(row);
  const output = row.last_output?.trim().split(/\r?\n/).at(-1)?.trim();
  // DKT-447: the agent it works on now, while the one before it waits for its usage limit.
  if (row.switched && isOpen(row))
    lines.push(
      `Switched to ${agentName(row.switched.agent)} until ${formatClock(row.switched.until)}`,
    );
  if (row.before) lines.push(beforeText(row.before));
  else if (!isOpen(row)) lines.push(endText(row));
  else if (!at) lines.push('No sign yet');
  else if (at === row.last_output_at) lines.push(`${output || 'Output'} (${ago(at, now)})`);
  else lines.push(`Wrote to Docket (${ago(at, now)})`);
  if (row.producer_told_at)
    lines.push(`Its producer was told at ${formatStamp(row.producer_told_at)}`);
  if (row.owner_message?.earlier)
    lines.push('Your message to its earlier worker was not delivered');
  else if (row.owner_message)
    lines.push(`Your message ${isOpen(row) ? 'is queued' : 'was not delivered'}`);
  const message = row.last_message;
  if (message) {
    const whose = { owner: 'Your', producer: 'Its producer’s', docket: 'Docket’s' }[message.from];
    const waiting = isOpen(row) ? 'is queued' : 'was not delivered';
    const state = message.state === 'delivered' ? 'was delivered' : waiting;
    lines.push(`${whose} message ${state}`);
  }
  if (row.workspace_unreadable) lines.push('Its saved workspace can’t be read');
  return lines;
}

/** The Cost column: the total, then what it leaves out. Nothing is guessed. */
export function costOf(row: Row): string[] {
  const { cost_usd, box_cost_usd, agent_tokens } = row;
  const unreported = agent_tokens === null;
  if (cost_usd === null)
    return [
      unreported
        ? 'tokens not reported'
        : `${agent_tokens.toLocaleString('en-US')} tokens, no price`,
    ];
  const lines = [money(cost_usd)];
  if (box_cost_usd !== null) lines.push(`box ${money(box_cost_usd)}`);
  if (unreported) lines.push('tokens not reported');
  return lines;
}

export const isDaytona = (m: Machine) => 'provider' in m.config && m.config.provider === 'daytona';

const KIND = { local: 'this computer', ssh: 'SSH', box: 'cloud boxes' };
export function machineOf(machine: Machine, data: Workers, now: number) {
  const { kind, health, facts } = machine;
  const target = 'target' in machine.config ? machine.config.target : null;
  const daytona = isDaytona(machine);
  const price = daytona ? null : machine.hourly_price_usd;
  const detail =
    kind === 'ssh'
      ? target
      : price !== null && `${formatUsd(price)} an hour · estimates, not a bill`;
  const until = health?.until ? formatClock(health.until) : null;
  let state = { text: 'Working', tone: 'ok' };
  if (data.runner.state === 'off') state = { text: 'Runner not running', tone: 'bad' };
  else if (health?.state === 'paused')
    state = { text: until ? `Paused until ${until}` : 'Paused', tone: 'warn' };
  // A provider whose box starts keep failing may still run the boxes that it made.
  else if (health?.state === 'not_working' && (machine.used_slots ?? 0) > (machine.left_slots ?? 0))
    state = { text: 'New boxes fail', tone: 'bad' };
  else if (health?.state === 'not_working' || /^(unavailable|not_working)$/.test(machine.state))
    state = { text: 'Not working', tone: 'bad' };
  else if (!daytona && machine.cap_wait?.startsWith('Weekly'))
    state = { text: 'Weekly cap reached', tone: 'warn' };
  // The runner reports a machine only while it has a worker there; this PC is the runner's own.
  else if (machine.state !== 'ready' && kind !== 'local')
    state = { text: 'Not checked yet', tone: 'mut' };
  const parts: string[] = [];
  const failure = health?.message ? say(health.message) : null;
  if (kind === 'box') {
    if (failure?.text) parts.push(failure.text);
    if (!daytona) {
      const spent = data.weekly_provider_costs.find((c) => c.machine_id === machine.id)?.cost_usd;
      const of = machine.weekly_cap_usd === null ? '' : ` of ${formatUsd(machine.weekly_cap_usd)}`;
      parts.push(`this week ${money(spent ?? 0)}${of} · estimates, not a bill`);
    } else if (health?.message === 'No box capacity') parts.push('no room at Daytona');
  } else {
    const { free_memory_mb: free, load } = facts;
    parts.push(
      typeof free === 'number' ? `memory ${(free / 1024).toFixed(1)} GB free` : 'memory unknown',
      typeof load === 'number' ? `load ${Math.round(load)}%` : 'load unknown',
    );
  }
  if (machine.last_seen) parts.push(`reported ${ago(machine.last_seen, now)}`);
  if (parts.length) parts[0] = parts[0]!.charAt(0).toUpperCase() + parts[0]!.slice(1);
  const used = machine.used_slots ?? 0;
  return {
    kind: [KIND[kind], detail].filter(Boolean).join(' · '),
    state,
    slots: machine.slots === null ? `${used} busy` : `${used} of ${machine.slots} slots busy`,
    facts: parts.join(' · '),
    detail: failure?.detail ?? null,
  };
}

/** With the runner off, a free slot waits for the runner too. */
export function waitText(
  {
    until,
    ...wait
  }: {
    reason: string | null;
    failure?: string;
    until?: string | null;
    project?: string;
    item_id?: string;
  },
  runnerOff: boolean,
): string {
  if (
    wait.reason ===
    "Set this project's Daytona sandbox size, auto-delete and tools in Settings > Workers."
  )
    return `Set ${wait.project ?? wait.item_id?.split('-')[0] ?? 'this project'}'s Daytona sandbox size, auto-delete and tools in Settings > Workers. No other machine can take this ticket.`;
  if (
    wait.failure === 'No box capacity' &&
    /^(Waits for Daytona:|Daytona is not working:|Queued for Daytona$)/.test(wait.reason ?? '')
  )
    return daytonaQuota;
  const failure = snapshotFailure(wait.failure);
  if (failure) return failure;
  const reason = worded(wait).text!;
  if (until) return reason.replace(/ until .*$/, ` until ${formatClock(until)}`);
  const forRunner = /^(Waiting for a free slot|Runner not connected)/;
  return runnerOff ? reason.replace(forRunner, 'Waits for the runner') : reason;
}
/** The limits that hold starts now, one sentence each. */
export function limitsOf(waiting: Wait[]): string[] {
  const out = new Set<string>();
  for (const wait of waiting) {
    const reason = waitText(wait, false);
    const github = /^Starts wait for GitHub's limit(.*)$/.exec(reason);
    if (github) out.add(`GitHub’s API limit is low${github[1]}.`);
    else if (reason.startsWith('Weekly cloud cap reached') && !reason.includes('for Daytona.'))
      out.add(`${reason}; running boxes finish their tickets.`);
    else if (reason.startsWith('No working agent')) out.add(`${reason}.`);
  }
  return [...out];
}
