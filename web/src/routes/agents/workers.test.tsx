// @vitest-environment jsdom
/** DKT-452: every state of the Workers section, as the owner reads it. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { workersFixture } from './workers.fixture';
import { applyChange } from '../../app/useLiveStream';
import { WorkersSection } from './WorkersSection';
import type { Row, Workers as Data } from './workersModel';

const api = vi.hoisted(() => ({
  'workers.list': vi.fn(),
  'workers.settings': vi.fn(),
  'workers.holdProject': vi.fn(),
  'workers.message': vi.fn(),
  'workers.stop': vi.fn(),
  'workers.start': vi.fn(),
  'workers.boxGone': vi.fn(),
  'chats.settings': vi.fn(),
}));
const shell = vi.hoisted(() => ({ scope: 'RCP' }));
const undo = vi.hoisted(() => ({ showErrorToast: vi.fn() }));
vi.mock('../../lib/undo', async (load) => ({ ...(await load<object>()), ...undo }));
vi.mock('../../app/queryClient', () => ({ apiClient: api }));
vi.mock('../../app/ShellState', () => ({ useShell: () => shell }));

const NOW = Date.parse('2026-12-14T12:00:00.000Z');
const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const S = { started_by: 'docket', held: false, version: 3, role_agents: { implementer: 'codex' } };

const { ago, row, producer, machine, box, group, noEpic, data, wait } = workersFixture(NOW);

let client: QueryClient;
async function show(value: Data, settings: object = S) {
  api['workers.list'].mockResolvedValue(value);
  api['workers.settings'].mockResolvedValue({ settings });
  api['chats.settings'].mockResolvedValue({
    runner: { agents: [{ name: 'Claude', signed_in: true }, { name: 'Codex' }] },
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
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
  // DKT-786: reset, not clear, so a failed test's unused mock*Once values can't reach the next.
  vi.resetAllMocks();
});

/** DKT-791: the runner's words for a claim that Docket refused, then the refusal's own. */
const REFUSED =
  'Docket refused the claim: RCP-2 cannot start while its workflow phase is inbox. Owner: RCP-2 is held at ready by the owner. Use Clear pin on RCP-2 to release the hold.';

/**
 * One worker's row: what it is, its State, its Last sign of life and its Cost. Every state's
 * sentence is in docs/decisions/DKT-452.md, which the contract test runs; here are the odd values.
 */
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
  ['a box, no tokens', [row({ box_cost_usd: 0.27, agent_tokens: null, agent_cost_usd: null, cost_usd: 0.27 })], 'Working42 min', /pnpm/, '~$0.27box ~$0.27tokens not reported'],
  ['a tiny cost', [row({ agent_cost_usd: 0.001, cost_usd: 0.001 })], 'Working42 min', /pnpm/, 'under $0.01'],
  ['tokens without a price', [row({ agent_cost_usd: null, cost_usd: null })], 'Working42 min', /pnpm/, '5,000 tokens, no price'],
  ['a raw reason', [row({ state: 'ended', end_outcome: 'failed', reason: 'E_LIMIT', failure: 'E_LIMIT', ended_at: ago(60) })], 'FailedDetails of RCP-2E_LIMIT42 min', /^Ended at \w+ \d+ \d\d:\d\d$/, '~$1.80'],
  ['a refused claim (DKT-791)', [row({ state: 'ended', end_outcome: 'failed', reason: REFUSED, failure: REFUSED, ended_at: ago(60) })], 'Failed: Docket refused the claim: RCP-2 cannot start while its workflow phase is inbox. Ow… Show all of it42 min', /^Ended at /, '~$1.80'],
  ['parked after a failed wake', [row({ state: 'parked', reason: null, failure: 'Agent command was not found' })], 'ParkedDetails of RCP-2Agent command was not found42 min', /pnpm/, '~$1.80'],
  ['parked on two tickets', [row({ state: 'parked', reason: 'On RCP-9, RCP-10' })], 'Parked: on RCP-9, RCP-1042 min', /pnpm/, '~$1.80'],
  ['lost, other words', [row({ state: 'lost', reason: 'Box gone', failure: 'Box gone', ended_at: ago(60) })], 'LostDetails of RCP-2Box gone42 min', /^Ended at /, '~$1.80'],
  ['queued again, no history', [row({state: 'queued', reason: null, restarts: 1, run_id: null, elapsed_ms: 10_000, last_output_at: null, last_write_at: null, cost_usd: null, agent_cost_usd: null, agent_tokens: null })], 'Starting again (1 of 2)10 s', 'No sign yet', 'tokens not reported'],
  ['queued again after a raw failure', [row({ state: 'ended', end_outcome: 'failed', reason: 'E_LIMIT', failure: 'E_LIMIT' }), row({ state: 'queued', reason: 'Project held', restarts: 1, run_id: null })], 'Starting again (1 of 2): project heldDetails of RCP-2E_LIMIT42 min', 'Its last start failed', '~$1.80'],
  ['working after a raw failure', [row({ state: 'ended', end_outcome: 'failed', reason: 'E_LIMIT', failure: 'E_LIMIT' }), row({ restarts: 1 })], 'Working42 min', /pnpm/, '~$1.80'],
  ['queued again after it was stopped', [row({ state: 'ended', end_outcome: 'failed', reason: 'Run interrupted' }), row({ state: 'queued', reason: null, restarts: 1, run_id: null, last_output_at: null, last_write_at: null })], 'Starting again (1 of 2)42 min', 'No sign yet', '~$1.80'],
  ['a failure that ends in a word of the sentence', [row({ state: 'queued', reason: 'Namespace is not working: working', failure: 'working', restarts: 1, run_id: null, last_output_at: null, last_write_at: null })], 'Starting again (1 of 2): Namespace is not workingDetails of RCP-2working42 min', 'No sign yet', '~$1.80'],
  ['a state from a newer server', [row({ state: 'on_hold' })], 'On hold42 min', /pnpm/, '~$1.80'],
  ['stopped by the owner', [row({ state: 'parked', reason: 'Stopped by the owner', stopped_by_owner_at: ago(60) })], 'Stopped by the owner42 min', /pnpm/, '~$1.80'],
  ['stopped by the owner before its claim', [row({ state: 'ended', end_outcome: 'interrupted', run_id: null, reason: 'Stopped by the owner', stopped_by_owner_at: ago(60), ended_at: ago(60) })], 'Stopped by the owner42 min', /^Ended at /, '~$1.80'],
  ['stopped by owner, an older row', [row({ state: 'ended', end_outcome: 'failed', reason: 'Stopped by owner', failure: 'Stopped by owner', ended_at: ago(60) })], 'StoppedDetails of RCP-2Stopped by owner42 min', /^Ended at /, '~$1.80'],
  ['damaged workspace', [row({ workspace_unreadable: true })], 'Working42 min', /ago\)Its saved workspace can’t be read$/, '~$1.80'],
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
  ['nothing known', { machines: [machine({ name: 'Home', kind: 'ssh', config: { target: 'homebox', work_dir: '/w' }, state: 'unknown', slots: null, used_slots: 0, facts: {}, last_seen: null })] }, 'Home SSH · homeboxNot checked yet · 0 busyMemory unknown · load unknown'],
  ['unavailable', { machines: [machine({ state: 'unavailable' })] }, 'This PC this computerNot working · 2 of 2 slots busyMemory 9.1 GB free · load 38% · reported 20 s ago'],
  ['a provider', { machines: [box()] }, 'Namespace cloud boxes · $0.25 an hour · estimates, not a billWorking · 1 of 1 slots busyThis week ~$3.40 of $20.00 · estimates, not a bill · reported 20 s ago'],
  ['a provider without a price', { machines: [box({ cap_wait: 'Set an hourly price for Namespace' })] }, 'Namespace cloud boxes · $0.25 an hour · estimates, not a billWorking · 1 of 1 slots busyThis week ~$3.40 of $20.00 · estimates, not a bill · reported 20 s ago'],
  ['a provider at its cap', { machines: [box({ cap_wait: 'Weekly cloud cap reached ($20.00)' })] }, 'Namespace cloud boxes · $0.25 an hour · estimates, not a billWeekly cap reached · 1 of 1 slots busyThis week ~$3.40 of $20.00 · estimates, not a bill · reported 20 s ago'],
  ['a paused provider', { machines: [box({ health: { state: 'paused', message: 'Quota refused', until: ago(-600) } })] }, `Namespace cloud boxes · $0.25 an hour · estimates, not a billPaused until ${clock(ago(-600))} · 1 of 1 slots busyThis week ~$3.40 of $20.00 · estimates, not a bill · reported 20 s agoDetails of NamespaceQuota refused`],
  ['a broken provider whose box still works', { machines: [box({ health: { state: 'not_working', message: 'Agent could not start', until: ago(-600) } })] }, 'Namespace cloud boxes · $0.25 an hour · estimates, not a billNew boxes fail · 1 of 1 slots busyAgent could not start · this week ~$3.40 of $20.00 · estimates, not a bill · reported 20 s ago'],
  ['a broken provider whose slots only hold boxes left behind (DKT-701)', { machines: [box({ left_slots: 1, health: { state: 'not_working', message: 'Agent could not start', until: ago(-600) } })] }, 'Namespace cloud boxes · $0.25 an hour · estimates, not a billNot working · 1 of 1 slots busyAgent could not start · this week ~$3.40 of $20.00 · estimates, not a bill · reported 20 s ago'],
  ['a broken provider with a running box and one left behind (DKT-701)', { machines: [box({ slots: 2, used_slots: 2, left_slots: 1, health: { state: 'not_working', message: 'Agent could not start', until: ago(-600) } })] }, 'Namespace cloud boxes · $0.25 an hour · estimates, not a billNew boxes fail · 2 of 2 slots busyAgent could not start · this week ~$3.40 of $20.00 · estimates, not a bill · reported 20 s ago'],
  ['a broken provider without a box', { machines: [box({ used_slots: 0, health: { state: 'not_working', message: 'Agent could not start', until: ago(-600) } })] }, 'Namespace cloud boxes · $0.25 an hour · estimates, not a billNot working · 0 of 1 slots busyAgent could not start · this week ~$3.40 of $20.00 · estimates, not a bill · reported 20 s ago'],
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
    '2 workers: 1 working · 1 parked · 1 finished this week',
  );
  expect(head.getAllByRole('cell').map((cell) => cell.textContent)).toEqual([
    'Producer',
    'This PCClaude',
    'Idle: wakes on events',
    'Wrote to Docket (4 min ago)',
    '~$12.60this week',
    'Open chat of RCP-1',
  ]);
  expect(head.getByRole('link', { name: /Open chat/ }).getAttribute('href')).toBe(
    '/items/RCP-1?tab=chat',
  );
  expect(section.textContent).not.toContain('RCP-30');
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
  const until = '2026-12-14T15:17:00.000Z';
  const limit = "Starts wait for GitHub's limit until 15:17 UTC";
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
        { ...wait('RCP-8', limit), until },
        { ...wait('RCP-9', limit), until },
        wait('RCP-10', 'Weekly cloud cap reached ($20.00)'),
        wait('RCP-11', 'No working agent for implementers'),
        wait('RCP-12', 'Set an hourly price for Namespace'),
        { ...wait('RCP-13', 'Waits for Namespace: E_LIMIT'), failure: 'E_LIMIT' },
      ],
    }),
  );
  expect(within(section).getByRole('status').textContent).toBe(
    `Some new starts wait. GitHub’s API limit is low until ${clock(until)}. Weekly cloud cap reached ($20.00); running boxes finish their tickets. No working agent for implementers.`,
  );
  const list = within(section).getByRole('list', { name: 'Waiting to start' });
  expect(
    within(list)
      .getAllByRole('listitem')
      .map((li) => li.textContent),
  ).toEqual([
    'RCP-7Ticket RCP-7Queued for This PC',
    `RCP-8Ticket RCP-8Starts wait for GitHub's limit until ${clock(until)}Start`,
    `RCP-9Ticket RCP-9Starts wait for GitHub's limit until ${clock(until)}Start`,
    'RCP-10Ticket RCP-10Weekly cloud cap reached ($20.00)Start',
    'RCP-11Ticket RCP-11No working agent for implementersStart',
    'RCP-12Ticket RCP-12Set an hourly price for NamespaceStart',
    'RCP-13Ticket RCP-13Waits for NamespaceDetails of RCP-13E_LIMITStart',
  ]);
  expect(section.textContent).toContain('1 worker · 7 waiting to start');
});

it('says why a ticket can’t start yet, and quotes a refused claim after three starts (DKT-791)', async () => {
  const step = (id: string) =>
    `Then claim ${id}, or move it to Planning and back to Ready so Docket tries again.`;
  const RAW_REFUSAL = 'Docket refused the claim: RCP-5 is in scope_check.';
  // Cut at 300 characters, with no period: the server adds one after it.
  const CUT_REFUSAL = 'Docket refused the claim: RCP-6 is in scope_check';
  const held =
    "Can't start yet: added mid-flight, waiting for triage. Owner: RCP-3 is held at ready by the owner. Use Clear pin on RCP-3 to release the hold.";
  const section = await show(
    data({
      waiting: [
        wait('RCP-3', held),
        { ...wait('RCP-4', `Three starts failed: ${REFUSED} ${step('RCP-4')}`), failure: REFUSED },
        // A refusal in raw words stands behind Details; the step stays in the line.
        {
          ...wait('RCP-5', `Three starts failed: ${RAW_REFUSAL} ${step('RCP-5')}`),
          failure: RAW_REFUSAL,
        },
        {
          ...wait('RCP-6', `Three starts failed: ${CUT_REFUSAL}. ${step('RCP-6')}`),
          failure: CUT_REFUSAL,
        },
      ],
    }),
  );
  const list = within(section).getByRole('list', { name: 'Waiting to start' });
  expect(
    within(list)
      .getAllByRole('listitem')
      .map((li) => li.textContent),
  ).toEqual([
    `RCP-3Ticket RCP-3${held}Start`,
    `RCP-4Ticket RCP-4Three starts failed: ${REFUSED} ${step('RCP-4')}Start`,
    `RCP-5Ticket RCP-5Three starts failed. ${step('RCP-5')}Details of RCP-5${RAW_REFUSAL}Start`,
    `RCP-6Ticket RCP-6Three starts failed. ${step('RCP-6')}Details of RCP-6${CUT_REFUSAL}Start`,
  ]);
});

it('says which agent a worker switched to and until when, and an agent limit by its local time (DKT-447)', async () => {
  const until = '2026-12-16T08:59:00.000Z';
  const section = await show(
    data({
      groups: [group([row({ agent: 'claude', switched: { agent: 'claude', until } })]), noEpic()],
      waiting: [{ ...wait('RCP-11', 'No working agent for implementers until 08:59 UTC'), until }],
    }),
  );
  expand(/Show the workers of RCP-1/);
  expect(section.textContent).toContain(`Switched to Claude until ${clock(until)}`);
  expect(within(section).getByRole('status').textContent).toBe(
    `Some new starts wait. No working agent for implementers until ${clock(until)}.`,
  );
});

it('says the runner is off, how to start it, and what waits for it', async () => {
  const section = await show(
    data({
      runner: { state: 'off', last_seen_at: null },
      waiting: [
        wait('RCP-7', 'Runner not connected'),
        wait('RCP-8', 'Waits for RCP-2 (same files)'),
      ],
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
    docket_projects: [],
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
  const hold = await screen.findByRole('checkbox', { name: 'Hold new starts for RCP' });
  // The settings can't be read again after the write: the box keeps what was saved.
  api['workers.settings'].mockRejectedValue(new Error('offline'));
  fireEvent.click(hold);
  expect(hold).toHaveProperty('checked', true);
  await waitFor(() =>
    expect(api['workers.holdProject']).toHaveBeenCalledWith({
      params: { key: 'RCP' },
      body: { held: true, expected_version: 3, idempotency_key: expect.any(String) },
    }),
  );
  await waitFor(() => expect(api['workers.settings']).toHaveBeenCalledTimes(2));
  await act(async () => {});
  expect(hold).toHaveProperty('checked', true);
  cleanup();
  shell.scope = 'all';
  await show(data());
  expect(screen.queryByRole('checkbox')).toBeNull();
});

it('offers no hold while Orca starts the workers', async () => {
  await show(data(), { ...S, started_by: 'orca' });
  await waitFor(() => expect(api['workers.settings']).toHaveBeenCalled());
  await act(async () => {});
  expect(screen.queryByRole('checkbox')).toBeNull();
});

it('is set up as soon as one shown project starts workers through Docket', async () => {
  shell.scope = 'all';
  const lost = row({ state: 'lost', item_id: 'RCP-3', title: 'Gone' });
  const section = await show(
    data({
      docket_projects: ['RCP'],
      groups: [group([lost]), noEpic()],
      waiting: [{ ...wait('DOC-7', 'Orca starts workers for this project'), project: 'DOC' }],
    }),
  );
  expect(section.querySelector('[data-workers="running"]')).toBeTruthy();
  expect(section.textContent).toContain('No workers now: 1 lost this week');
});

async function write(text: string) {
  expand(/Show the workers of RCP-1/);
  const open = screen.getByRole('button', { name: 'Message the worker on RCP-2' });
  open.focus();
  fireEvent.click(open);
  const dialog = screen.getByRole('dialog', { name: 'Message the worker on RCP-2' });
  const box = within(dialog).getByRole('textbox');
  fireEvent.change(box, { target: { value: text } });
  return { open, dialog, box, send: within(dialog).getByRole('button', { name: 'Send' }) };
}
const keys = () => api['workers.message'].mock.calls.map(([call]) => call.body.idempotency_key);

it('sends a message to a worker that has a run, keeps the text on an error and returns focus', async () => {
  api['workers.message']
    .mockRejectedValueOnce(new Error('No open worker'))
    .mockRejectedValueOnce(new Error('No answer'))
    .mockResolvedValue({ mutation_id: 'mut_2' });
  const early = row({ item_id: 'RCP-3', title: 'Not up yet', state: 'starting', run_id: null });
  await show(data({ groups: [group([row(), early]), noEpic()] }));
  const { open, dialog, box, send } = await write(' ');
  // Before its run, a worker can be stopped but not written to.
  expect(cells('Not up yet')[6]).toBe('Stop');
  expect(send).toHaveProperty('disabled', true);
  fireEvent.change(box, { target: { value: ' Cover a paused project. ' } });
  fireEvent.click(send);
  expect((await within(dialog).findByRole('alert')).textContent).toContain('No open worker');
  fireEvent.click(send);
  await waitFor(() => expect(keys()).toHaveLength(2));
  expect((await within(dialog).findByRole('alert')).textContent).toContain('No answer');
  // An unchanged message keeps its key; an edited one is another message.
  fireEvent.change(box, { target: { value: 'Cover two paused projects.' } });
  fireEvent.click(send);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const [first, second, third] = keys();
  expect([second === first, third === first]).toEqual([true, false]);
  expect(api['workers.message']).toHaveBeenLastCalledWith({
    params: { id: 'dp_RCP-2_working' },
    body: { text: 'Cover two paused projects.', idempotency_key: third },
  });
  expect(document.activeElement).toBe(open);
});

it('keeps the dialog and its text when a reload fails, and when the worker is gone', async () => {
  await show(data());
  const { box } = await write('Cover a paused project.');
  api['workers.list'].mockRejectedValue(new Error('offline'));
  await act(() => client.refetchQueries());
  await screen.findByText('offline');
  expect(box).toHaveProperty('value', 'Cover a paused project.');
  api['workers.list'].mockResolvedValue(data({ groups: [group([]), noEpic()] }));
  await act(() => client.refetchQueries());
  expect(screen.getByRole('dialog').contains(box)).toBe(true);
  expect(box).toHaveProperty('value', 'Cover a paused project.');
});

it('shows a refusal that arrives after the dialog was closed', async () => {
  let refuse = (_error: Error) => {};
  api['workers.message'].mockReturnValue(new Promise((_, reject) => (refuse = reject)));
  await show(data());
  const { dialog, send } = await write('Cover a paused project.');
  fireEvent.click(send);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  await act(async () => refuse(new Error('This worker has ended.')));
  await waitFor(() =>
    expect(undo.showErrorToast).toHaveBeenCalledWith(new Error('This worker has ended.')),
  );
});

it('moves focus to the first row that Show all adds', async () => {
  const ids = Array.from({ length: 25 }, (_, n) => `RCP-${n + 100}`);
  await show(
    data({
      groups: [group(ids.map((item_id) => row({ item_id, title: 'Job' }))), noEpic()],
      waiting: ids.map((id) => wait(id.replace('-1', '-2'), 'Project held')),
    }),
  );
  expand(/Show the workers of RCP-1/);
  expand(/Show all 25 workers/);
  expect(document.activeElement?.textContent).toBe('RCP-120');
  expand(/Show all 25 waiting/);
  expect(document.activeElement?.textContent).toBe('RCP-220');
});

it('cuts a long text, and a button shows all of it', async () => {
  const text = `Last output ${'word '.repeat(40)}`.trim();
  await show(data({ groups: [group([row({ last_output: text })]), noEpic()] }));
  expand(/Show the workers of RCP-1/);
  const more = screen.getByRole('button', { name: 'Show all of it' });
  expect(more.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(more);
  expect(screen.getByRole('button', { name: 'Show less' }).getAttribute('aria-expanded')).toBe(
    'true',
  );
});

it('says when the producer is off with its runner, and names no machine for one outside Docket', async () => {
  const outside = producer({
    item_id: 'RCP-30',
    state: 'working',
    machine_id: null,
    chat_id: null,
  });
  await show(
    data({
      runner: { state: 'off', last_seen_at: null },
      groups: [group([]), group([], { epic_id: 'RCP-30', title: 'Other epic', rows: [outside] })],
    }),
  );
  expect(cells('Execution capacity')[2]).toBe('Runner not running');
  expect(cells('Other epic').slice(1, 3)).toEqual(['Claude', 'Working']);
});

it('groups the reads after worker events, and reads nothing in a hidden tab', async () => {
  vi.useFakeTimers();
  const invalidateQueries = vi.fn(async (_filters?: { queryKey?: readonly unknown[] }) => {});
  const client = { invalidateQueries };
  const reads = () =>
    invalidateQueries.mock.calls.filter(([read]) => read?.queryKey?.at(-1) === 'workers').length;
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  const change = JSON.stringify({ seq: 1, type: 'worker.updated', objects: [], for_you: false });
  for (let n = 0; n < 12; n++) applyChange(client, change);
  vi.advanceTimersByTime(60_000);
  expect(reads()).toBe(0);
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event('visibilitychange'));
  expect(reads()).toBe(1);
  for (let n = 0; n < 12; n++) applyChange(client, change);
  vi.advanceTimersByTime(2000);
  expect(reads()).toBe(2);
  hidden.mockRestore();
});

it('keeps an epic readable when nothing runs and no machine is known', async () => {
  const section = await show(data({ machines: [], groups: [noEpic()], week_cost_usd: 0 }));
  expect(section.textContent).toContain('No machine is known yet.');
  expect(section.textContent).toContain('No workers are running.');
  expect(section.textContent).toContain('No tickets are waiting to start.');
});

it('stops a worker after a confirm that starts on Cancel, and offers no Stop on a parked or stopped one', async () => {
  api['workers.stop'].mockResolvedValue({
    mutation_id: 'mut_stop',
    dispatch_id: 'dp_RCP-2_working',
  });
  const parked = row({
    item_id: 'RCP-3',
    title: 'Waits for a review',
    state: 'parked',
    reason: 'On RCP-9',
  });
  const stopped = row({
    item_id: 'RCP-4',
    title: 'Already stopped',
    state: 'parked',
    stopped_by_owner_at: ago(60),
  });
  await show(data({ groups: [group([row(), parked, stopped]), noEpic()] }));
  expand(/Show the workers of RCP-1/);
  for (const title of ['Waits for a review', 'Already stopped'])
    expect(
      within(screen.getByText(title).closest('tr')!).queryByRole('button', { name: /^Stop/ }),
    ).toBeNull();
  const open = screen.getByRole('button', { name: 'Stop the worker on RCP-2' });
  open.focus();
  fireEvent.click(open);
  const dialog = screen.getByRole('dialog', { name: 'Stop the implementer on RCP-2?' });
  expect(dialog.textContent).toContain('A claimed ticket stays claimed');
  expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Stop worker' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(api['workers.stop']).toHaveBeenCalledWith({
    params: { id: 'dp_RCP-2_working' },
    body: { idempotency_key: expect.any(String) },
  });
  expect(document.activeElement).toBe(open);
});

it('keeps the Stop dialog open with the reason when Docket refuses it', async () => {
  api['workers.stop'].mockRejectedValue(new Error('This worker has ended'));
  await show(data());
  expand(/Show the workers of RCP-1/);
  fireEvent.click(screen.getByRole('button', { name: 'Stop the worker on RCP-2' }));
  const dialog = screen.getByRole('dialog', { name: 'Stop the implementer on RCP-2?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Stop worker' }));
  expect((await within(dialog).findByRole('alert')).textContent).toContain('This worker has ended');
});

it('starts a waiting ticket at once, and asks before going past the limit, focus on Cancel', async () => {
  const slot = Object.assign(new Error('Waiting for a free slot'), { details: { over_cap: true } });
  api['workers.start']
    .mockResolvedValueOnce({ mutation_id: 'mut_1', dispatch_id: 'dp_1' })
    .mockRejectedValueOnce(slot)
    .mockResolvedValueOnce({ mutation_id: 'mut_2', dispatch_id: 'dp_2' });
  await show(data({ waiting: [wait('RCP-6', 'Waiting for a free slot')] }));
  const start = screen.getByRole('button', { name: 'Start a worker on RCP-6' });
  fireEvent.click(start);
  await waitFor(() => expect(api['workers.start']).toHaveBeenCalledTimes(1));
  expect(api['workers.start']).toHaveBeenLastCalledWith({
    params: { id: 'RCP-6' },
    body: { idempotency_key: expect.any(String) },
  });
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(start);
  const dialog = await screen.findByRole('dialog', { name: 'Start RCP-6 past the limit?' });
  expect(dialog.textContent).toContain('Every worker slot your Settings allow is in use.');
  // It opens after a refused Start, outside act: its focus effect can land a task after the commit.
  await waitFor(() =>
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' })),
  );
  fireEvent.click(within(dialog).getByRole('button', { name: 'Start anyway' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(api['workers.start']).toHaveBeenLastCalledWith({
    params: { id: 'RCP-6' },
    body: { over_cap: true, idempotency_key: expect.any(String) },
  });
});

it('shows any other refusal of a Start as it is, with no confirm', async () => {
  api['workers.start'].mockRejectedValue(new Error('Project held'));
  await show(data({ waiting: [wait('RCP-6', 'Project held')] }));
  fireEvent.click(screen.getByRole('button', { name: 'Start a worker on RCP-6' }));
  await waitFor(() => expect(undo.showErrorToast).toHaveBeenCalledWith(new Error('Project held')));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('starts again a worker the owner stopped, only while its ticket is In progress', async () => {
  const stopped = {
    stopped_by_owner_at: ago(60),
    item_status: 'progress',
    reason: 'Stopped by the owner',
  };
  const ended = { state: 'ended' as const, end_outcome: 'interrupted', ended_at: ago(60) };
  const rows = [
    row({ ...stopped, item_id: 'RCP-3', title: 'Parked by the stop', state: 'parked' }),
    row({ ...stopped, ...ended, item_id: 'RCP-4', title: 'Its run parked' }),
    row({ ...stopped, ...ended, item_id: 'RCP-5', title: 'Never claimed', run_id: null }),
    row({ ...stopped, ...ended, item_id: 'RCP-6', title: 'Released' }),
    row({ ...stopped, ...ended, item_id: 'RCP-7', title: 'Done since', item_status: 'done' }),
    row({ ...stopped, ...ended, item_id: 'RCP-8', title: 'Canceled', item_status: 'canceled' }),
  ];
  await show(
    data({ groups: [group(rows), noEpic()], waiting: [wait('RCP-6', 'Stopped by the owner')] }),
  );
  expand(/Show the workers of RCP-1/);
  const startOf = (title: string) =>
    within(screen.getByText(title).closest('tr')!).queryByRole('button', { name: /^Start/ });
  expect(startOf('Parked by the stop')).toBeTruthy();
  expect(startOf('Its run parked')).toBeTruthy();
  expect(startOf('Never claimed')).toBeNull();
  expect(startOf('Released')).toBeNull();
  expect(startOf('Done since')).toBeNull();
  expect(startOf('Canceled')).toBeNull();
  api['workers.start'].mockResolvedValue({ mutation_id: 'mut_3', dispatch_id: 'dp_3' });
  fireEvent.click(screen.getByRole('button', { name: 'Start the worker on RCP-4 again' }));
  await waitFor(() =>
    expect(api['workers.start']).toHaveBeenCalledWith({
      params: { id: 'RCP-4' },
      body: { idempotency_key: expect.any(String) },
    }),
  );
});

/** DKT-701: a box that its worker left behind, as `GET /api/workers` sends it. */
const left = (fields: object = {}) => ({
  dispatch_id: 'dp_RCP-8',
  item_id: 'RCP-8',
  title: 'Print a menu',
  project: 'RCP',
  epic: 'RCP-1',
  state: 'ended',
  since: ago(3600),
  work: 'branch eps5000/rcp-8-menu',
  box_name: 'docket-k3q7m2xa-01kcv2x9p4t7gq0m5n8r3s6w1y',
  provider: 'namespace',
  provider_name: 'Namespace',
  hourly_price_usd: 0.24,
  finding: null,
  notice: null,
  ...fields,
});

it('lists each box left behind in one line, with This box is gone only once its worker ended or was lost', async () => {
  const boxes = [
    left(),
    left({ dispatch_id: 'dp_RCP-9', item_id: 'RCP-9', title: 'Lost one', state: 'lost' }),
    left({ dispatch_id: 'dp_RCP-10', item_id: 'RCP-10', title: 'Parked one', state: 'parked' }),
  ];
  const section = await show(data({ left_boxes: boxes } as Partial<Data>));
  // Closed, as the epic groups are: the row says what matters.
  const summary = section.querySelector('.wk-left-sum')!;
  expect(summary.textContent?.trim()).toBe(
    'Cloud boxes left behind: 3. They may still cost money, $0.72 an hour.',
  );
  expect(within(section).queryByRole('list', { name: 'Cloud boxes left behind' })).toBeNull();
  const toggle = within(section).getByRole('button', { name: 'Show the cloud boxes left behind' });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(toggle.getAttribute('aria-label')).toBe('Hide the cloud boxes left behind');
  const list = within(section).getByRole('list', { name: 'Cloud boxes left behind' });
  expect(list.id).toBe(toggle.getAttribute('aria-controls'));
  const items = within(list).getAllByRole('listitem');
  expect(items).toHaveLength(3);
  // A local date and time, as everywhere in Workers.
  expect(items[0]!.textContent?.replace(/[A-Z][a-z]{2} \d{1,2} \d\d:\d\d/, '{time}')).toBe(
    `RCP-8 Print a menu · branch eps5000/rcp-8-menu · Its worker ended at {time}. The box isn't reported deleted. It may still cost money: $0.24 an hour. The runner deletes it once its work is on origin. If it can't reach Namespace any more, delete the box there, then press This box is gone.This box is gone`,
  );
  expect(within(items[0]!).getByRole('link', { name: 'RCP-8' })).toBeTruthy();
  const button = (item: HTMLElement) =>
    within(item).queryByRole('button', { name: /^This box is gone/ });
  expect(button(items[0]!)?.getAttribute('aria-label')).toBe('This box is gone: RCP-8');
  expect(button(items[1]!)).toBeTruthy();
  expect(button(items[2]!)).toBeNull();
});

it.each([
  ['one box', [left()], 'Cloud boxes left behind: 1. It may still cost money, $0.24 an hour.'],
  [
    'a box without a price',
    [left(), left({ dispatch_id: 'dp_RCP-9', item_id: 'RCP-9', hourly_price_usd: null })],
    'Cloud boxes left behind: 2. They may still cost money, price unknown.',
  ],
  [
    'boxes kept with their work',
    [
      left({ finding: 'work_not_on_origin' }),
      left({ dispatch_id: 'dp_RCP-9', item_id: 'RCP-9', state: 'parked', notice: 'kept' }),
      left({ dispatch_id: 'dp_RCP-10', item_id: 'RCP-10', finding: 'work_unreadable' }),
      left({ dispatch_id: 'dp_RCP-11', item_id: 'RCP-11', finding: 'delete_failed' }),
    ],
    'Cloud boxes left behind: 4. They may still cost money, $0.96 an hour. 3 hold work not yet on GitHub.',
  ],
  [
    'one box kept with its work',
    [left({ finding: 'work_not_on_origin' }), left({ dispatch_id: 'dp_RCP-9', item_id: 'RCP-9' })],
    'Cloud boxes left behind: 2. They may still cost money, $0.48 an hour. 1 holds work not yet on GitHub.',
  ],
])('sums up the boxes left behind while closed: %s', async (_name, boxes, text) => {
  const section = await show(data({ left_boxes: boxes } as Partial<Data>));
  expect(section.querySelector('.wk-left-sum')!.textContent?.trim()).toBe(text);
});

/** Opens the closed list of boxes left behind. */
const openLeft = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Show the cloud boxes left behind' }));

it('keeps the boxes left behind, and This box is gone, while no project starts workers here', async () => {
  const value = data({
    machines: [],
    groups: [group([]), noEpic()],
    waiting: [],
    docket_projects: [],
    left_boxes: [left()],
  } as Partial<Data>);
  const section = await show(value, { ...S, started_by: 'orca' });
  expect(section.querySelector('[data-workers="not-set-up"] .wk-left-sum')).toBeTruthy();
  // One .wk container: a nested one doubles its padding and moves what follows down.
  expect(section.querySelector('.wk .wk')).toBeNull();
  expect(section.querySelector('.wk-left-sum')!.textContent?.trim()).toBe(
    'Cloud boxes left behind: 1. It may still cost money, $0.24 an hour.',
  );
  openLeft();
  fireEvent.click(screen.getByRole('button', { name: 'This box is gone: RCP-8' }));
  expect(screen.getByRole('dialog', { name: 'Is the box of RCP-8 gone?' })).toBeTruthy();
});

it('names the provider by its id when the box is on another machine', async () => {
  await show(data({ left_boxes: [left({ provider_name: null })] } as Partial<Data>));
  openLeft();
  expect(screen.getByRole('listitem').textContent).toContain(
    "If it can't reach namespace any more",
  );
});

it('shows no list when no box is left behind', async () => {
  const section = await show(data({ left_boxes: [] } as Partial<Data>));
  expect(within(section).queryByRole('list', { name: 'Cloud boxes left behind' })).toBeNull();
  expect(section.querySelector('[data-left-boxes]')).toBeNull();
});

it("clears a box after a confirm that says what Docket can't check, focus on Cancel", async () => {
  api['workers.boxGone'].mockResolvedValue({
    mutation_id: 'mut_gone',
    dispatch_id: 'dp_RCP-8',
    box_state: 'deleted',
  });
  await show(data({ left_boxes: [left()] } as Partial<Data>));
  openLeft();
  fireEvent.click(screen.getByRole('button', { name: 'This box is gone: RCP-8' }));
  const dialog = screen.getByRole('dialog', { name: 'Is the box of RCP-8 gone?' });
  expect(dialog.textContent).toContain(
    "Docket can't check Namespace itself. Say so only after you have deleted docket-k3q7m2xa-01kcv2x9p4t7gq0m5n8r3s6w1y there, or Namespace no longer lists it. Docket then frees its slot, counts its cost up to now and stops showing it. If the box is still there, it keeps costing money and nothing here shows it again.",
  );
  expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'This box is gone' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(api['workers.boxGone']).toHaveBeenCalledWith({
    params: { id: 'dp_RCP-8' },
    body: { idempotency_key: expect.any(String) },
  });
});

it('keeps the box dialog open with the reason when Docket refuses it', async () => {
  api['workers.boxGone'].mockRejectedValue(
    new Error("RCP-8's worker still holds this box. Clear it only once its worker has ended."),
  );
  await show(data({ left_boxes: [left()] } as Partial<Data>));
  openLeft();
  fireEvent.click(screen.getByRole('button', { name: 'This box is gone: RCP-8' }));
  const dialog = screen.getByRole('dialog', { name: 'Is the box of RCP-8 gone?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'This box is gone' }));
  expect((await within(dialog).findByRole('alert')).textContent).toContain(
    "RCP-8's worker still holds this box.",
  );
});

/** DKT-793: a box named by another Docket instance, as `GET /api/workers` sends it. */
const other = (fields: object = {}) => ({
  dispatch_id: 'dp_RCP-12',
  item_id: 'RCP-12',
  title: 'Old box',
  project: 'RCP',
  state: 'ended',
  since: ago(3600),
  box_name: 'docket-zzzzzzzz-01kcv2x9p4t7gq0m5n8r3s6w1y',
  instance: 'zzzzzzzz',
  provider: 'namespace',
  provider_name: 'Namespace',
  hourly_price_usd: 0.24,
  ...fields,
});
const OTHER_EXPLAIN =
  "Their names don't carry this Docket's instance, so this Docket never checks, deletes or counts them: they hold no slot or weekly budget here. On docket-dev after a restage, they are production's boxes: production looks after them, and there is nothing to do here. On a production restored onto a new volume, they may be its own boxes from before the restore, still costing money: stop Docket, copy secrets/instance-id from the old volume or its backup into this one, and start it again, so that its runner looks after them. If that copy is gone, check each box at its provider and delete it there.";

it('names the boxes of another Docket, closed by default, with what to do and no This box is gone', async () => {
  const boxes = [
    other(),
    other({ dispatch_id: 'dp_RCP-13', item_id: 'RCP-13', title: 'Parked one', state: 'parked' }),
    other({
      dispatch_id: 'dp_RCP-14',
      item_id: 'RCP-14',
      title: 'Older one',
      box_name: 'docket-dp--x',
      instance: null,
      provider_name: null,
    }),
  ];
  const section = await show(data({ left_boxes: [left()], other_boxes: boxes } as Partial<Data>));
  const group = section.querySelector('[data-other-boxes]')!;
  expect(group.querySelector('.wk-left-sum')!.textContent?.trim()).toBe(
    "Cloud boxes of another Docket: 3. They may still cost money, $0.72 an hour. This Docket can't check or delete them.",
  );
  const toggle = within(section).getByRole('button', {
    name: 'Show the cloud boxes of another Docket',
  });
  const panel = document.getElementById(toggle.getAttribute('aria-controls')!)!;
  expect([toggle.getAttribute('aria-expanded'), panel.hidden]).toEqual(['false', true]);
  fireEvent.click(toggle);
  expect([toggle.getAttribute('aria-expanded'), panel.hidden]).toEqual(['true', false]);
  expect(within(panel).getByText(OTHER_EXPLAIN)).toBeTruthy();
  const list = within(section).getByRole('list', { name: 'Cloud boxes of another Docket' });
  const items = within(list).getAllByRole('listitem');
  const text = (item: HTMLElement) =>
    item.textContent?.replace(/[A-Z][a-z]{2} \d{1,2} \d\d:\d\d/, '{time}');
  expect(items.map(text)).toEqual([
    'RCP-12 Old box · box docket-zzzzzzzz-01kcv2x9p4t7gq0m5n8r3s6w1y at Namespace · Its worker ended at {time} and left it behind. It may still cost money: $0.24 an hour.',
    'RCP-13 Parked one · box docket-zzzzzzzz-01kcv2x9p4t7gq0m5n8r3s6w1y at Namespace · Its worker parked at {time}; it may still be in use by the other Docket. It may still cost money: $0.24 an hour.',
    "RCP-14 Older one · box docket-dp--x at namespace · Its worker ended at {time} and left it behind. It was named before Docket instances, so no Docket's runner deletes it: delete it at namespace. It may still cost money: $0.24 an hour.",
  ]);
  expect(within(items[0]!).getByRole('link', { name: 'RCP-12' })).toBeTruthy();
  expect(within(list).queryByRole('button')).toBeNull();
  // This instance's own box keeps its own list and button.
  openLeft();
  expect(screen.getAllByRole('button', { name: /^This box is gone/ })).toHaveLength(1);
});

it.each([
  [
    'one box',
    [other()],
    "Cloud boxes of another Docket: 1. It may still cost money, $0.24 an hour. This Docket can't check or delete it.",
  ],
  [
    'a box without a price',
    [other(), other({ dispatch_id: 'dp_RCP-13', item_id: 'RCP-13', hourly_price_usd: null })],
    "Cloud boxes of another Docket: 2. They may still cost money, price unknown. This Docket can't check or delete them.",
  ],
])('sums up the boxes of another Docket while closed: %s', async (_name, boxes, text) => {
  const section = await show(data({ other_boxes: boxes } as Partial<Data>));
  expect(section.querySelector('[data-other-boxes] .wk-left-sum')!.textContent?.trim()).toBe(text);
});

it('names the boxes of another Docket while no project starts workers here', async () => {
  const value = data({
    machines: [],
    groups: [group([]), noEpic()],
    waiting: [],
    docket_projects: [],
    other_boxes: [other()],
  } as Partial<Data>);
  const section = await show(value, { ...S, started_by: 'orca' });
  expect(section.querySelector('[data-workers="not-set-up"] [data-other-boxes]')).toBeTruthy();
});

it('shows nothing of another Docket when it has no box here', async () => {
  const section = await show(data({ other_boxes: [] } as Partial<Data>));
  expect(section.querySelector('[data-other-boxes]')).toBeNull();
  cleanup();
  const without = await show(data({}));
  expect(without.querySelector('[data-other-boxes]')).toBeNull();
});

it('puts unusual spending beside the overage without holding a start', async () => {
  const section = await show(
    data({
      insights: [
        { kind: 'over_budget', provider: 'daytona', amount: 310, workers: ['a', 'b'] },
        {
          kind: 'unusual_week',
          provider: 'daytona',
          this_week: 840,
          usual_week: 350,
          ratio: 2.4,
          boxes_this_week: 14,
          usual_boxes: 6,
        },
      ],
    }),
  );
  expect(section.textContent).toContain(
    "Daytona is USD 3.10 over this week's budget because 2 running workers continued.",
  );
  expect(section.textContent).toContain(
    "Daytona's estimate this week is USD 8.40, about 2.4 times a usual week (USD 3.50): 14 sandboxes so far against 6 in a usual week. Nothing is stopped.",
  );
  expect(section.textContent).not.toContain('Needs you');
});

it('shows never-delete only when Daytona supplies an explicit null date', async () => {
  const sandbox = left({
    state: 'parked',
    provider: 'daytona',
    provider_name: 'Daytona',
    hourly_price_usd: null,
  });
  for (const date of [undefined, null]) {
    const section = await show(
      data({ left_boxes: [{ ...sandbox, provider_delete_at: date }] } as Partial<Data>),
    );
    expect(section.textContent?.includes('Daytona won’t automatically delete this sandbox.')).toBe(
      date === null,
    );
    expect(section.textContent).not.toContain('USD 0.00 an hour');
    cleanup();
  }
});

it('explains a failed snapshot even when the epic is collapsed and the ticket has left the queue', async () => {
  const failure =
    "Daytona could not build or prepare RCP's snapshot. Check the Dockerfile and snapshot build logs.";
  const section = await show(
    data({
      groups: [group([row({ state: 'ended', reason: failure, failure, end_outcome: 'failed' })])],
    }),
  );
  expect(section.textContent).toContain(failure);
});

const daytonaBox = box({
  name: 'Daytona',
  config: { provider: 'daytona', create: ['a'], reach: ['a'], list: ['a'], delete: ['a'] },
});

it.each([true, false])(
  'uses only server budget answers with provider_budgets present=%s',
  async (present) => {
    const machine = {
      ...daytonaBox,
      weekly_cap_usd: 30,
      cap_wait: 'Weekly cloud cap reached',
      budget_wait_projects: ['ALT'],
    };
    const section = await show(
      data({
        machines: [machine],
        weekly_provider_costs: [{ provider: 'daytona', machine_id: machine.id, cost_usd: 19.9 }],
        ...(present
          ? {
              provider_budgets: [
                { provider: 'daytona', weekly_cap_usd: 20, budget_wait_projects: [] },
              ],
            }
          : {}),
      }),
    );
    expect.soft(section.querySelector('meter')?.max).toBe(present ? 20 : undefined);
    expect.soft(section.textContent).not.toContain('of USD 30.00');
    expect.soft(section.textContent).not.toContain('wait until Monday');
    expect(section.textContent).not.toContain('Weekly cap reached');
  },
);

it('names only the project whose next Daytona reservation exceeds the budget', async () => {
  const machine = {
    ...daytonaBox,
    project_prices_usd: { DKT: 0.66, GF: 0.33 },
    budget_wait_projects: ['DKT'],
  };
  const section = await show(
    data({
      machines: [machine],
      provider_budgets: [
        { provider: 'daytona', weekly_cap_usd: 20, budget_wait_projects: ['DKT'] },
      ],
      weekly_provider_costs: [{ provider: 'daytona', machine_id: machine.id, cost_usd: 19.6 }],
    }),
  );
  expect(section.textContent).toContain('New Daytona starts for DKT wait until Monday');
  expect(section.textContent).not.toContain('Weekly cap reached');
  expect(section.textContent).not.toContain('New Daytona starts wait');
});

it.each([
  ['cant_delete', 'delete_failed', 'Deleting it has failed for an hour.'],
  ['cant_list', null, "The runner can't list Daytona"],
  ['record_unknown', null, "The runner can't read its record"],
  [null, null, "The box isn't reported deleted."],
] as const)(
  'keeps the Daytona date and reason without push advice for %s',
  async (notice, finding, reason) => {
    const sandbox = left({
      state: 'parked',
      provider: 'daytona',
      provider_name: 'Daytona',
      provider_delete_at: '2026-12-16T12:00:00Z',
      notice,
      finding,
    });
    const section = await show(data({ left_boxes: [sandbox] } as Partial<Data>));
    expect(section.textContent).toContain(reason);
    expect(section.textContent).toContain('Daytona deletes this sandbox on 16 Dec');
    expect(section.textContent).not.toContain('Push its work');
    expect(section.textContent).not.toContain('work may not be on GitHub');
  },
);

it.each(['Building Daytona snapshot from Dockerfile', 'Waiting for Daytona snapshot'])(
  'qualifies stale snapshot progress after 91 seconds without the runner (%s)',
  async (last_output) => {
    const start = row({
      state: 'starting',
      machine_id: daytonaBox.id,
      last_output,
      last_output_at: ago(95),
    });
    const section = await show(
      data({
        machines: [daytonaBox],
        runner: { state: 'off', last_seen_at: ago(91) },
        groups: [group([start])],
      }),
    );
    expect(section.textContent).toContain('RCP’s Daytona snapshot status is unknown');
    expect(section.textContent).not.toContain("Building RCP's Daytona snapshot");
    expect(section.textContent).not.toContain('another start is building');
  },
);

it('reports every blocked Daytona project and the provider minimum on both meters', async () => {
  const section = await show(
    data({
      machines: [
        {
          ...daytonaBox,
          weekly_cap_usd: 30,
          project_prices_usd: { GF: 0.66, ALT: 0.05 },
          budget_wait_projects: ['GF'],
        },
        {
          ...daytonaBox,
          id: 'wm_second',
          weekly_cap_usd: 20,
          project_prices_usd: { DKT: 0.66 },
          budget_wait_projects: ['DKT'],
        },
      ],
      provider_budgets: [
        { provider: 'daytona', weekly_cap_usd: 20, budget_wait_projects: ['DKT', 'GF'] },
      ],
      weekly_provider_costs: [{ provider: 'daytona', machine_id: daytonaBox.id, cost_usd: 19.9 }],
    }),
  );
  expect.soft(section.textContent).toContain('New Daytona starts for DKT, GF wait until Monday');
  expect.soft(section.textContent).not.toMatch(/New Daytona starts for [^.]*ALT/);
  expect([...section.querySelectorAll('meter')].map((m) => [m.value, m.max])).toEqual([
    [19.9, 20],
    [19.9, 20],
  ]);
});

it.each(['working', 'off'] as const)(
  'shows long snapshot progress with runner %s',
  async (state) => {
    const path = 'a'.repeat(175) + '/Dockerfile';
    const start = row({
      state: 'starting',
      machine_id: daytonaBox.id,
      last_output: 'Building Daytona snapshot from ' + path,
    });
    const section = await show(
      data({
        machines: [daytonaBox],
        runner: { state, last_seen_at: ago(state === 'off' ? 91 : 5) },
        groups: [group([start])],
      }),
    );
    expect(section.textContent).toContain(
      state === 'off'
        ? 'RCP’s Daytona snapshot status is unknown'
        : "Building RCP's Daytona snapshot from " + path,
    );
  },
);
