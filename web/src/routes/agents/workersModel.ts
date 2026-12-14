/** DKT-452: what the Workers section says. Pure words; each fact is said once. */
import type { RouteResult } from '@docket/shared';
import { formatClock, plural } from '../../lib/format';
import { formatUsd } from '../usage/usageText';

export type Workers = RouteResult<'workers.list'>;
export type Group = Workers['groups'][number];
export type Row = Group['rows'][number];
export type Machine = Workers['machines'][number];
export type Wait = Workers['waiting'][number];

const ENDED = ['ended', 'lost'];
const MAX_RESTARTS = 2;
const AGENTS: Record<string, string> = {
  codex: 'Codex',
  claude: 'Claude',
  'claude-code': 'Claude Code',
  orca: 'Orca',
};
export const agentName = (agent: string | null) => (agent ? (AGENTS[agent] ?? agent) : null);
const sentence = (word: string) => {
  const text = word.replace(/[_-]+/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
};
export const roleName = sentence;
/** A reason inside a sentence: "Waiting for" loses its capital, "RCP-9" and "GitHub" keep theirs. */
const inline = (text: string) =>
  /^[A-Z][a-z]+\b/.test(text) && !/^(GitHub|Docket|Codex|Claude|Orca)\b/.test(text)
    ? text.charAt(0).toLowerCase() + text.slice(1)
    : text;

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
const restarting = (row: Row) => row.restarts > 0 && ['queued', 'starting'].includes(row.state);
const keyOf = (row: { item_id: string; role: string }) => `${row.item_id} ${row.role}`;

export type ShownRow = Row & { before?: Row };
/** The newest worker of each ticket and role: open ones first, then those that ended. */
export function shownRows(group: Group): ShownRow[] {
  const newest = new Map<string, ShownRow>();
  for (const row of group.rows) {
    if (row.role === 'producer' && !row.dispatch_id) continue;
    const before = newest.get(keyOf(row));
    newest.delete(keyOf(row));
    newest.set(keyOf(row), { ...row, before: before?.state === 'lost' ? before : undefined });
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
  return {
    groups: shown,
    quiet: all.filter((v) => v.group.epic_id && quiet(v)).length,
    open: shown.reduce((sum, v) => sum + v.open, 0),
    // A ticket whose worker is open above, parked or starting again, isn't listed twice.
    waiting: data.waiting.filter((wait) => !busy.has(keyOf(wait))),
  };
}

/** "2 workers: 1 working · 1 parked · 1 ended this week". */
export function groupSummary({ rows, open, group }: View): string {
  const counts = new Map<string, number>();
  for (const row of rows.filter(isOpen)) {
    const word = row.state === 'queued' ? 'starting' : sentence(row.state).toLowerCase();
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  const count = (state: string) => rows.filter((row) => row.state === state).length;
  const parts = [...counts].map(([word, n]) => `${n} ${word}`);
  if (count('lost')) parts.push(`${count('lost')} lost`);
  if (count('ended')) parts.push(`${count('ended')} ended this week`);
  const head = open ? plural(open, 'worker') : 'No workers now';
  return [parts.length ? `${head}: ${parts.join(' · ')}` : head, group.held && 'new starts held']
    .filter(Boolean)
    .join(' · ');
}

const lastSignAt = (row: Row) =>
  [row.last_output_at, row.last_write_at]
    .filter((at) => at !== null)
    .sort()
    .at(-1) ?? null;

/** The State column: its word, and the dot beside it. */
export function stateOf(row: Row, now: number, runnerOff: boolean): { text: string; dot: string } {
  const producer = row.role === 'producer' && !row.dispatch_id;
  const reason = row.reason?.trim() || null;
  if (producer && runnerOff && row.machine_id) return { text: 'Runner not running', dot: 'park' };
  if (restarting(row))
    return { text: `Starting again (${row.restarts} of ${MAX_RESTARTS})`, dot: 'start' };
  switch (row.state) {
    case 'idle':
      return { text: 'Idle: wakes on events', dot: '' };
    case 'working':
      return { text: 'Working', dot: '' };
    case 'queued':
    case 'starting':
      return { text: 'Starting', dot: 'start' };
    case 'waiting': {
      if (producer) return { text: 'No producer now', dot: 'park' };
      const why = reason && reason !== 'Agent started' ? reason : null;
      return { text: !why ? 'Waiting' : /^wait/i.test(why) ? why : `Waiting: ${why}`, dot: 'wait' };
    }
    case 'parked':
      return {
        text: reason && reason !== 'Run parked' ? `Parked: ${inline(reason)}` : 'Parked',
        dot: 'park',
      };
    case 'stalled': {
      const at = lastSignAt(row);
      if (reason?.startsWith('Turn ended'))
        return { text: 'Stalled: stopped without finishing', dot: 'bad' };
      const silent = at ? duration(now - Date.parse(at)) : 'over 30 min';
      return { text: `Stalled: silent ${silent}`, dot: 'bad' };
    }
    case 'ending':
      return { text: 'Ending', dot: 'park' };
    case 'lost':
      return {
        text: row.restarts >= MAX_RESTARTS ? 'Lost: both restarts used' : 'Lost',
        dot: 'bad',
      };
    case 'ended':
      if (row.end_outcome === 'ended') return { text: 'Finished', dot: 'park' };
      if (row.end_outcome === 'failed' || row.end_outcome === 'interrupted') {
        const word = sentence(row.end_outcome);
        return { text: reason ? `${word}: ${inline(reason)}` : word, dot: 'bad' };
      }
      return { text: 'Ended', dot: 'park' };
    default:
      return { text: sentence(row.state), dot: 'park' };
  }
}

function lossText(row: Row): string {
  const found = /^(exited|unreachable) reported at (\S+?);/.exec(row.reason ?? '');
  if (!found) return row.reason || 'Docket heard nothing more from it';
  const what = found[1] === 'exited' ? 'Its process exited' : 'Its machine stopped answering';
  return `${what} at ${formatClock(found[2]!)}, with no sign of life after that`;
}
/** The Last sign of life column, one line per fact. */
export function signOf(row: ShownRow, group: Group, now: number): string[] {
  const lines: string[] = [];
  const at = lastSignAt(row);
  const output = row.last_output?.trim().split(/\r?\n/).at(-1)?.trim();
  if (restarting(row)) lines.push(row.before ? lossText(row.before) : 'Its last worker was lost');
  else if (row.state === 'lost') lines.push(lossText(row));
  else if (!at) lines.push(output || 'No sign yet');
  else if (at === row.last_output_at) lines.push(`${output || 'Output'} (${ago(at, now)})`);
  else lines.push(`Wrote to Docket (${ago(at, now)})`);
  if (row.state === 'stalled' && group.producer_label) lines.push('Its producer was told');
  const message = row.last_message;
  if (message) {
    const whose = { owner: 'Your', producer: 'Its producer’s', docket: 'Docket’s' }[message.from];
    const state =
      message.state === 'delivered'
        ? 'was delivered'
        : isOpen(row)
          ? 'is queued'
          : 'was not delivered';
    lines.push(`${whose} message ${state}`);
  }
  if (row.workspace_unreadable) lines.push('Its saved workspace can’t be read');
  return lines;
}

/** The Cost column: the total, then what it leaves out. Nothing is guessed. */
export function costOf(row: Row): string[] {
  const { cost_usd, box_cost_usd, agent_cost_usd, agent_tokens } = row;
  const unreported = agent_tokens === null;
  if (cost_usd === null) {
    if (!unreported) return [`${agent_tokens.toLocaleString('en-US')} tokens, no price`];
    return [['queued', 'starting'].includes(row.state) ? 'None yet' : 'tokens not reported'];
  }
  const lines = [money(cost_usd)];
  if (box_cost_usd !== null)
    lines.push(agent_cost_usd === null ? 'all box' : `box ${money(box_cost_usd)}`);
  if (unreported) lines.push('tokens not reported');
  return lines;
}

const KIND = { local: 'this computer', ssh: 'SSH', box: 'cloud boxes' };
export function machineOf(machine: Machine, data: Workers, now: number) {
  const { kind, health, facts } = machine;
  const target = 'target' in machine.config ? machine.config.target : null;
  const price = machine.hourly_price_usd;
  const detail = kind === 'ssh' ? target : price !== null && `${formatUsd(price)} an hour`;
  const cap = machine.cap_wait;
  const until = health?.until ? formatClock(health.until) : null;
  let state = { text: 'Working', tone: 'ok' };
  if (data.runner.state === 'off') state = { text: 'Runner not running', tone: 'bad' };
  else if (health?.state === 'paused')
    state = { text: until ? `Paused until ${until}` : 'Paused', tone: 'warn' };
  else if (health?.state === 'not_working' || /^(unavailable|not_working)$/.test(machine.state))
    state = { text: 'Not working', tone: 'bad' };
  else if (cap)
    state = {
      text: cap.startsWith('Weekly') ? 'Weekly cap reached' : 'Needs an hourly price',
      tone: 'warn',
    };
  // The runner reports a machine only while it has a worker there; this PC is the runner's own.
  else if (machine.state !== 'ready' && kind !== 'local')
    state = { text: 'Not checked yet', tone: 'mut' };
  const parts: string[] = [];
  if (kind === 'box') {
    if (health?.message) parts.push(health.message);
    if (health?.state === 'not_working' && until) parts.push(`next try after ${until}`);
    const spent = data.weekly_provider_costs.find((c) => c.machine_id === machine.id)?.cost_usd;
    const of = machine.weekly_cap_usd === null ? '' : ` of ${formatUsd(machine.weekly_cap_usd)}`;
    parts.push(`this week ${money(spent ?? 0)}${of}`);
  } else {
    const { free_memory_mb: free, load } = facts;
    parts.push(
      typeof free === 'number' ? `memory ${(free / 1024).toFixed(1)} GB free` : 'memory unknown',
      typeof load === 'number' ? `load ${Math.round(load)}%` : 'load unknown',
    );
  }
  parts.push(machine.last_seen ? `reported ${ago(machine.last_seen, now)}` : 'no report yet');
  parts[0] = parts[0]!.charAt(0).toUpperCase() + parts[0]!.slice(1);
  const used = machine.used_slots ?? 0;
  return {
    kind: [KIND[kind], detail].filter(Boolean).join(' · '),
    state,
    slots: machine.slots === null ? `${used} busy` : `${used} of ${machine.slots} slots busy`,
    facts: parts.join(' · '),
  };
}

export const ORCA_STARTS = 'Orca starts workers for this project';
/** With the runner off, "a free slot" and "queued" both wait for the runner. */
export const waitText = (reason: string, runnerOff: boolean) =>
  runnerOff && /^(Queued for|Waiting for a free slot|Runner not connected)/.test(reason)
    ? 'Waits for the runner'
    : reason;
/** The limits that hold starts now, one sentence each. */
export function limitsOf(waiting: Wait[]): string[] {
  const out = new Set<string>();
  for (const { reason } of waiting) {
    const github = /^Starts wait for GitHub's limit(.*)$/.exec(reason);
    if (github) out.add(`GitHub’s API limit is low${github[1]}.`);
    else if (reason.startsWith('Weekly cloud cap reached'))
      out.add(`${reason}; running boxes finish their tickets.`);
    else if (/^(No working agent|Set an hourly price)/.test(reason)) out.add(`${reason}.`);
  }
  return [...out];
}
