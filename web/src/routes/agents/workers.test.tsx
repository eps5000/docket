// @vitest-environment jsdom
/** DKT-452: every state of the Workers section, as the owner reads it. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RouteResult } from '@docket/shared';
import { WorkersSection } from './WorkersSection';

type Data = RouteResult<'workers.list'>;
type Row = Data['groups'][number]['rows'][number];
type Machine = Data['machines'][number];

const api = vi.hoisted(() => ({
  'workers.list': vi.fn(),
  'workers.settings': vi.fn(),
  'workers.holdProject': vi.fn(),
  'workers.message': vi.fn(),
  'chats.settings': vi.fn(),
}));
const shell = vi.hoisted(() => ({ scope: 'RCP' }));
vi.mock('../../app/queryClient', () => ({ apiClient: api }));
vi.mock('../../app/ShellState', () => ({ useShell: () => shell }));

const NOW = Date.parse('2026-12-14T12:00:00.000Z');
const ago = (seconds: number) => new Date(NOW - seconds * 1000).toISOString();
const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const S = { started_by: 'docket', held: false, version: 3, role_agents: { implementer: 'codex' } };

const row = (over: Partial<Row> = {}): Row => ({
  role: 'implementer',
  item_id: 'RCP-2',
  title: 'Dispatcher pass',
  dispatch_id: `dp_${over.item_id ?? 'RCP-2'}_${over.state ?? 'working'}`,
  run_id: 'run_2',
  machine_id: 'wm_pc',
  agent: 'codex',
  model: 'gpt-5.5',
  state: 'working',
  reason: 'Agent started',
  elapsed_ms: 42 * 60_000,
  last_output: 'Reading\nRunning pnpm test\n',
  last_output_at: ago(60),
  last_write_at: ago(600),
  restarts: 0,
  box_hours: null,
  box_cost_usd: null,
  agent_tokens: 5000,
  agent_cost_usd: 1.8,
  cost_usd: 1.8,
  last_message: null,
  end_outcome: null,
  workspace_unreadable: false,
  ...over,
});
const producer = (over: Partial<Row> = {}) =>
  row({
    role: 'producer',
    item_id: 'RCP-1',
    title: 'Execution capacity',
    dispatch_id: null,
    run_id: null,
    agent: 'claude',
    model: null,
    state: 'idle',
    chat_id: 'ch_e_RCP-1',
    elapsed_ms: null,
    last_output: null,
    last_output_at: null,
    last_write_at: ago(240),
    cost_usd: null,
    ...over,
  });
const machine = (over: Partial<Machine> = {}): Machine => ({
  id: 'wm_pc',
  project_key: null,
  name: 'This PC',
  kind: 'local',
  config: {},
  slots: 2,
  used_slots: 2,
  sort: 0,
  hourly_price_usd: null,
  weekly_cap_usd: null,
  state: 'ready',
  facts: { free_memory_mb: 9318, load: 38 },
  last_seen: ago(20),
  version: 1,
  ...over,
});
const box = (over: Partial<Machine> = {}) =>
  machine({
    id: 'wm_box',
    name: 'Namespace',
    kind: 'box',
    config: { provider: 'namespace', create: ['a'], reach: ['a'], list: ['a'], delete: ['a'] },
    slots: 1,
    used_slots: 1,
    hourly_price_usd: 0.25,
    weekly_cap_usd: 20,
    health: { state: 'working', message: null, until: null },
    cap_wait: null,
    ...over,
  });
const group = (rows: Row[], over: Partial<Data['groups'][number]> = {}) => ({
  epic_id: 'RCP-1',
  project: 'RCP',
  title: 'Execution capacity',
  producer_label: 'rcp-producer',
  held: false,
  hold_version: 1,
  week_cost_usd: 18,
  rows: [producer(), ...rows],
  ...over,
});
const noEpic = (rows: Row[] = []) =>
  group(rows, { epic_id: null, title: 'No epic', producer_label: null, rows, week_cost_usd: 0 });
const data = (over: Partial<Data> = {}): Data => ({
  machines: [machine()],
  groups: [group([row()]), noEpic()],
  waiting: [],
  week_cost_usd: 14.6,
  weekly_provider_costs: [{ machine_id: 'wm_box', provider: 'namespace', cost_usd: 3.4 }],
  runner: { state: 'working', last_seen_at: ago(5) },
  ...over,
});
const wait = (item_id: string, reason: string, title = `Ticket ${item_id}`) => ({
  item_id,
  title,
  project: 'RCP',
  epic: 'RCP-1',
  role: 'implementer',
  reason,
});

async function show(value: Data, settings: object = S) {
  api['workers.list'].mockResolvedValue(value);
  api['workers.settings'].mockResolvedValue({ settings });
  api['chats.settings'].mockResolvedValue({
    runner: { agents: [{ name: 'Claude', signed_in: true }, { name: 'Codex' }] },
  });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <WorkersSection />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const section = await screen.findByRole('region', { name: 'Workers' });
  await waitFor(() => expect(section.querySelector('[data-workers]')).toBeTruthy());
  return section;
}
const expand = (name: RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const cells = (text: string) =>
  within(screen.getByText(text).closest('tr')!)
    .getAllByRole('cell')
    .map((cell) => cell.textContent);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  localStorage.clear();
  shell.scope = 'RCP';
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

const exited = `exited reported at ${ago(300)}; grace after latest evidence ${ago(300)}`;
const gone = `unreachable reported at ${ago(300)}; grace after latest evidence ${ago(300)}`;
const lost = row({ state: 'lost', reason: exited, dispatch_id: 'dp_before' });
/** One worker's row: what it is, its State, its Last sign of life and its Cost. */
// prettier-ignore
const ROWS: [string, Row[], string, string | RegExp, string][] = [
  ['working', [row()], 'Working42 min', 'Running pnpm test (1 min ago)', '~$1.80'],
  ['seconds', [row({ elapsed_ms: 59_900, last_output_at: ago(20) })], 'Working59 s', /20 s ago/, '~$1.80'],
  ['an hour', [row({ elapsed_ms: 65 * 60_000, last_output_at: ago(3600) })], 'Working1 h 05 min', 'Wrote to Docket (10 min ago)', '~$1.80'],
  ['days', [row({ elapsed_ms: 49 * 3_600_000, last_write_at: null, last_output_at: ago(90_000) })], 'Working2 d 1 h', /1 d 1 h ago/, '~$1.80'],
  ['clock ahead', [row({ elapsed_ms: 0, last_output_at: ago(-30) })], 'Working0 s', /\(just now\)/, '~$1.80'],
  ['only a Docket write', [row({ last_output: null, last_output_at: null })], 'Working42 min', 'Wrote to Docket (10 min ago)', '~$1.80'],
  ['nothing known', [row({elapsed_ms: null, last_output: null, last_output_at: null, last_write_at: null, agent_tokens: null, agent_cost_usd: null, cost_usd: null })], 'Working', 'No sign yet', 'tokens not reported'],
  ['a box', [row({ machine_id: 'wm_box', box_cost_usd: 0.27, agent_cost_usd: 2.1, cost_usd: 2.37 })], 'Working42 min', /pnpm/, '~$2.37box ~$0.27'],
  ['a box, no tokens', [row({ box_cost_usd: 0.27, agent_tokens: null, agent_cost_usd: null, cost_usd: 0.27 })], 'Working42 min', /pnpm/, '~$0.27all boxtokens not reported'],
  ['a tiny cost', [row({ agent_cost_usd: 0.001, cost_usd: 0.001 })], 'Working42 min', /pnpm/, 'under $0.01'],
  ['tokens without a price', [row({ agent_cost_usd: null, cost_usd: null })], 'Working42 min', /pnpm/, '5,000 tokens, no price'],
  ['starting', [row({state: 'starting', run_id: null, elapsed_ms: 10_000, last_output: null, last_output_at: null, last_write_at: null, agent_tokens: null, agent_cost_usd: null, cost_usd: null })], 'Starting10 s', 'No sign yet', 'None yet'],
  ['waiting', [row({ state: 'waiting', reason: 'Waiting for its producer' })], 'Waiting for its producer42 min', /pnpm/, '~$1.80'],
  ['waiting, other words', [row({ state: 'waiting', reason: 'Codex limit until 15:17' })], 'Waiting: Codex limit until 15:1742 min', /pnpm/, '~$1.80'],
  ['parked', [row({ state: 'parked', reason: 'Waiting for RCP-9 to merge' })], 'Parked: waiting for RCP-9 to merge42 min', /pnpm/, '~$1.80'],
  ['parked on an ID', [row({ state: 'parked', reason: 'RCP-9' })], 'Parked: RCP-942 min', /pnpm/, '~$1.80'],
  ['parked, no reason', [row({ state: 'parked', reason: 'Run parked' })], 'Parked42 min', /pnpm/, '~$1.80'],
  ['stalled', [row({state: 'stalled', reason: 'No output or Docket write for 30 minutes', last_output_at: ago(2040), last_write_at: null })], 'Stalled: silent 34 min42 min', 'Running pnpm test (34 min ago)Its producer was told', '~$1.80'],
  ['stalled, never heard', [row({state: 'stalled', reason: 'No output or Docket write for 30 minutes', last_output: null, last_output_at: null, last_write_at: null })], 'Stalled: silent over 30 min42 min', 'No sign yetIts producer was told', '~$1.80'],
  ['stalled turn', [row({ state: 'stalled', reason: 'Turn ended again without finish or park' })], 'Stalled: stopped without finishing42 min', /Its producer was told$/, '~$1.80'],
  ['ending', [row({ state: 'ending' })], 'Ending42 min', /pnpm/, '~$1.80'],
  ['finished', [row({ state: 'ended', end_outcome: 'ended' })], 'Finished42 min', /pnpm/, '~$1.80'],
  ['failed', [row({ state: 'ended', end_outcome: 'failed', reason: 'Run interrupted' })], 'Failed: run interrupted42 min', /pnpm/, '~$1.80'],
  ['ended, unsaid how', [row({ state: 'ended', reason: exited })], 'Ended42 min', /pnpm/, '~$1.80'],
  ['lost', [row({ state: 'lost', reason: exited })], 'Lost42 min', `Its process exited at ${clock(ago(300))}, with no sign of life after that`, '~$1.80'],
  ['lost machine', [row({ state: 'lost', reason: gone })], 'Lost42 min', `Its machine stopped answering at ${clock(ago(300))}, with no sign of life after that`, '~$1.80'],
  ['lost, other words', [row({ state: 'lost', reason: 'Box gone' })], 'Lost42 min', 'Box gone', '~$1.80'],
  ['lost for good', [row({ state: 'lost', restarts: 2, reason: exited })], 'Lost: both restarts used42 min', /^Its process exited/, '~$1.80'],
  ['starting again', [lost, row({ state: 'starting', restarts: 1, elapsed_ms: 10_000 })], 'Starting again (1 of 2)10 s', /^Its process exited at/, '~$1.80'],
  ['queued again', [lost, row({ state: 'queued', restarts: 2, elapsed_ms: 10_000 })], 'Starting again (2 of 2)10 s', /^Its process exited at/, '~$1.80'],
  ['queued again, no history', [row({state: 'queued', restarts: 1, run_id: null, elapsed_ms: 10_000, cost_usd: null, agent_cost_usd: null, agent_tokens: null })], 'Starting again (1 of 2)10 s', 'Its last worker was lost', 'None yet'],
  ['a state from a newer server', [row({ state: 'on_hold' })], 'On hold42 min', /pnpm/, '~$1.80'],
  ['damaged workspace', [row({ workspace_unreadable: true })], 'Working42 min', /ago\)Its saved workspace can’t be read$/, '~$1.80'],
  ['message queued', [row({ last_message: { from: 'owner', state: 'queued', created_at: ago(5) } })], 'Working42 min', /Your message is queued$/, '~$1.80'],
  ['message delivered', [row({ last_message: { from: 'producer', state: 'delivered', created_at: ago(5) } })], 'Working42 min', /Its producer’s message was delivered$/, '~$1.80'],
  ['message too late', [row({state: 'ended', end_outcome: 'ended', last_message: { from: 'owner', state: 'queued', created_at: ago(5) } })], 'Finished42 min', /Your message was not delivered$/, '~$1.80'],
];
it.each(ROWS)('worker row: %s', async (_name, rows, stateText, sign, cost) => {
  await show(data({ machines: [machine(), box()], groups: [group(rows), noEpic()] }));
  expect(screen.queryByText('Dispatcher pass')).toBeNull();
  expand(/Show the workers of RCP-1/);
  const [ticket, role, , state, last, money] = cells('Dispatcher pass');
  expect([ticket, role]).toEqual(['RCP-2 Dispatcher pass', 'Implementer']);
  expect(state).toBe(stateText);
  if (typeof sign === 'string') expect(last).toBe(sign);
  else expect(last).toMatch(sign);
  expect(money).toBe(cost);
});

/** One machine card: its state, slots and facts. */
// prettier-ignore
const MACHINES: [string, Partial<Data>, string][] = [
  ['this PC', { machines: [machine()] }, 'This PC this computerWorking · 2 of 2 slots busyMemory 9.1 GB free · load 38% · reported 20 s ago'],
  ['an SSH machine', { machines: [machine({ name: 'Home', kind: 'ssh', config: { target: 'homebox', work_dir: '/w' } })] }, 'Home SSH · homeboxWorking · 2 of 2 slots busyMemory 9.1 GB free · load 38% · reported 20 s ago'],
  ['this PC before its first worker', { machines: [machine({ state: 'unknown', used_slots: 0 })] }, 'This PC this computerWorking · 0 of 2 slots busyMemory 9.1 GB free · load 38% · reported 20 s ago'],
  ['nothing known', { machines: [machine({ name: 'Home', kind: 'ssh', config: { target: 'homebox', work_dir: '/w' }, state: 'unknown', slots: null, used_slots: 0, facts: {}, last_seen: null })] }, 'Home SSH · homeboxNot checked yet · 0 busyMemory unknown · load unknown · no report yet'],
  ['unavailable', { machines: [machine({ state: 'unavailable' })] }, 'This PC this computerNot working · 2 of 2 slots busyMemory 9.1 GB free · load 38% · reported 20 s ago'],
  ['a provider', { machines: [box()] }, 'Namespace cloud boxes · $0.25 an hourWorking · 1 of 1 slots busyThis week ~$3.40 of $20.00 · reported 20 s ago'],
  ['a provider at its cap', { machines: [box({ cap_wait: 'Weekly cloud cap reached ($20.00)' })] }, 'Namespace cloud boxes · $0.25 an hourWeekly cap reached · 1 of 1 slots busyThis week ~$3.40 of $20.00 · reported 20 s ago'],
  ['a provider without a price', { machines: [box({ hourly_price_usd: null, cap_wait: 'Set an hourly price for namespace' })] }, 'Namespace cloud boxesNeeds an hourly price · 1 of 1 slots busyThis week ~$3.40 of $20.00 · reported 20 s ago'],
  ['a paused provider', { machines: [box({ health: { state: 'paused', message: 'Quota refused', until: ago(-600) } })] }, `Namespace cloud boxes · $0.25 an hourPaused until ${clock(ago(-600))} · 1 of 1 slots busyQuota refused · this week ~$3.40 of $20.00 · reported 20 s ago`],
  ['a broken provider', { machines: [box({ health: { state: 'not_working', message: 'Sign-in expired', until: ago(-600) } })] }, `Namespace cloud boxes · $0.25 an hourNot working · 1 of 1 slots busySign-in expired · next try after ${clock(ago(-600))} · this week ~$3.40 of $20.00 · reported 20 s ago`],
  ['the runner off', { machines: [machine()], runner: { state: 'off', last_seen_at: null } }, 'This PC this computerRunner not running · 2 of 2 slots busyMemory 9.1 GB free · load 38% · reported 20 s ago'],
];
it.each(MACHINES)('machine: %s', async (_name, over, text) => {
  await show(data(over));
  expect(document.querySelector('[data-machine]')!.textContent).toBe(text);
});

it('lists an epic under its producer, then standalone tickets, with counts and costs', async () => {
  const value = data({
    groups: [
      group([
        row(),
        row({ item_id: 'RCP-3', title: 'Other', state: 'parked', reason: 'Run parked' }),
        row({ item_id: 'RCP-4', title: 'Gone', state: 'ended', end_outcome: 'ended' }),
      ]),
      group([], {
        epic_id: 'RCP-30',
        rows: [
          producer({
            item_id: 'RCP-30',
            state: 'waiting',
            agent: null,
            chat_id: null,
            machine_id: null,
          }),
        ],
      }),
      noEpic([row({ item_id: 'RCP-5', title: 'Loose' })]),
    ],
    waiting: [wait('RCP-6', 'Waiting for a free slot')],
  });
  const section = await show(value);
  expect(section.textContent).toContain('3 workers · 1 waiting to start · this week ~$14.60');
  const head = within(screen.getByText('Execution capacity').closest('tr')!);
  expect(head.getByRole('rowheader').textContent).toContain(
    '2 workers: 1 working · 1 parked · 1 ended this week',
  );
  expect(head.getAllByRole('cell').map((cell) => cell.textContent)).toEqual([
    'Producer',
    'This PCClaude',
    'Idle: wakes on events',
    'Wrote to Docket (4 min ago)',
    '~$18.00this week',
    'Open chat of RCP-1',
  ]);
  expect(head.getByRole('link', { name: /Open chat/ }).getAttribute('href')).toBe(
    '/items/RCP-1?tab=chat',
  );
  expect(section.textContent).toContain('1 more open epic has no producer or worker now.');
  expand(/Show the workers of No epic/);
  expect(cells('Loose')[2]).toBe('This PCCodex');
});

it('shows 20 workers of a large group, then all of them', async () => {
  const many = Array.from({ length: 34 }, (_, n) =>
    row({ item_id: `RCP-${n + 100}`, title: `Job ${n} ${'long '.repeat(40)}` }),
  );
  await show(data({ groups: [group(many), noEpic()] }));
  expand(/Show the workers of RCP-1/);
  expect(screen.getAllByText(/^Job /)).toHaveLength(20);
  expand(/Show all 34 workers/);
  expect(screen.getAllByText(/^Job /)).toHaveLength(34);
});

it('says what holds new starts, once, and keeps each waiting ticket in one place', async () => {
  const section = await show(
    data({
      groups: [
        group([
          row({ state: 'parked', reason: 'Run parked' }),
          row({ item_id: 'RCP-7', title: 'Queued only', state: 'queued', run_id: null }),
        ]),
        noEpic(),
      ],
      waiting: [
        wait('RCP-2', 'Worker parked'),
        wait('RCP-7', 'Queued for This PC'),
        wait('RCP-8', "Starts wait for GitHub's limit until 15:17 UTC"),
        wait('RCP-9', "Starts wait for GitHub's limit until 15:17 UTC"),
        wait('RCP-10', 'Weekly cloud cap reached ($20.00)'),
        wait('RCP-11', 'No working agent for implementers'),
      ],
    }),
  );
  expect(within(section).getByRole('status').textContent).toBe(
    'Some new starts wait. GitHub’s API limit is low until 15:17 UTC. Weekly cloud cap reached ($20.00); running boxes finish their tickets. No working agent for implementers.',
  );
  const list = within(section).getByRole('list', { name: 'Waiting to start' });
  expect(
    within(list)
      .getAllByRole('listitem')
      .map((li) => li.textContent),
  ).toEqual([
    'RCP-7Ticket RCP-7Queued for This PC',
    "RCP-8Ticket RCP-8Starts wait for GitHub's limit until 15:17 UTC",
    "RCP-9Ticket RCP-9Starts wait for GitHub's limit until 15:17 UTC",
    'RCP-10Ticket RCP-10Weekly cloud cap reached ($20.00)',
    'RCP-11Ticket RCP-11No working agent for implementers',
  ]);
  expect(section.textContent).toContain('1 worker · 5 waiting to start');
});

it('says the runner is off, how to start it, and what waits for it', async () => {
  const section = await show(
    data({
      runner: { state: 'off', last_seen_at: null },
      waiting: [wait('RCP-7', 'Queued for This PC'), wait('RCP-8', 'Waits for RCP-2 (same files)')],
    }),
  );
  expect(within(section).getByRole('status').textContent).toMatch(
    /^Runner not running\. Workers need the Docket runner on this PC\. Running workers keep their claims; nothing new starts until it is back\./,
  );
  expect(within(section).getByRole('link', { name: 'How to start it' }).getAttribute('href')).toBe(
    '/settings#chats',
  );
  expect(section.textContent).toContain('RCP-7Ticket RCP-7Waits for the runner');
  expect(section.textContent).toContain('RCP-8Ticket RCP-8Waits for RCP-2 (same files)');
});

it('says what is missing while a project is not set up', async () => {
  const orca = 'Orca starts workers for this project';
  const value = data({
    machines: [],
    groups: [group([]), noEpic()],
    waiting: [wait('RCP-7', orca), wait('RCP-8', orca)],
  });
  const section = await show(value, { ...S, started_by: 'orca' });
  await waitFor(() => expect(section.textContent).toContain('Agents signed in: Claude'));
  expect(section.textContent).toContain('0 workers · 2 tickets ready to start');
  expect(section.textContent).toContain(
    'Docket starts workers here once it has a machine and an agent to use.',
  );
  expect(section.textContent).toContain('Docket runner on this PC: Running');
  expect(section.textContent).toContain(
    'Who starts workers for RCP: Orca. Switch it to Docket in Settings, Workers.',
  );
  expect(screen.queryByRole('table')).toBeNull();
});

it('holds and lifts new starts for the chosen project only', async () => {
  api['workers.holdProject'].mockResolvedValue({ mutation_id: 'mut_1' });
  await show(data());
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Hold new starts for RCP' }));
  await waitFor(() =>
    expect(api['workers.holdProject']).toHaveBeenCalledWith({
      params: { key: 'RCP' },
      body: { held: true, expected_version: 3, idempotency_key: expect.any(String) },
    }),
  );
  cleanup();
  shell.scope = 'all';
  await show(data());
  expect(screen.queryByRole('checkbox')).toBeNull();
});

it('sends a message to a worker that has a run, keeps the text on an error and returns focus', async () => {
  api['workers.message']
    .mockRejectedValueOnce(new Error('No open worker'))
    .mockResolvedValue({ mutation_id: 'mut_2' });
  await show(
    data({
      groups: [
        group([
          row(),
          row({ item_id: 'RCP-3', title: 'Not up yet', state: 'starting', run_id: null }),
        ]),
        noEpic(),
      ],
    }),
  );
  expand(/Show the workers of RCP-1/);
  expect(cells('Not up yet')[6]).toBe('');
  const open = screen.getByRole('button', { name: 'Message the worker on RCP-2' });
  open.focus();
  fireEvent.click(open);
  const dialog = screen.getByRole('dialog', { name: 'Message the worker on RCP-2' });
  const send = within(dialog).getByRole('button', { name: 'Send' });
  expect(send).toHaveProperty('disabled', true);
  fireEvent.change(within(dialog).getByRole('textbox'), {
    target: { value: ' Cover a paused project. ' },
  });
  fireEvent.click(send);
  expect((await within(dialog).findByRole('alert')).textContent).toContain('No open worker');
  fireEvent.click(send);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(api['workers.message']).toHaveBeenLastCalledWith({
    params: { id: 'dp_RCP-2_working' },
    body: { text: 'Cover a paused project.', idempotency_key: expect.any(String) },
  });
  expect(document.activeElement).toBe(open);
});

it('keeps an epic readable when nothing runs and no machine is known', async () => {
  const section = await show(data({ machines: [], groups: [noEpic()], week_cost_usd: 0 }));
  expect(section.textContent).toContain('No machine is known yet.');
  expect(section.textContent).toContain('No workers are running.');
  expect(section.textContent).toContain('No tickets are waiting to start.');
});
