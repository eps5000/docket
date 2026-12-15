// @vitest-environment jsdom
/**
 * DKT-453: the ticket's Worker panel and the epic's Workers line, over `GET /api/workers` as the
 * Agents page reads it. Every state's sentence is DKT-452's; here is what the ticket page adds.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActivityRow, ItemDetailResponse } from '@docket/shared';
import { formatClock, formatStamp } from '../../lib/format';
import { workersFixture } from '../agents/workers.fixture';
import type { Row, Workers as Data } from '../agents/workersModel';
import { EpicWorkers } from './activity/EpicWorkers';
import { WorkerPanel } from './WorkerPanel';

const api = vi.hoisted(() => ({
  'workers.list': vi.fn(),
  'workers.message': vi.fn(),
  'workers.stop': vi.fn(),
  'workers.start': vi.fn(),
  'workers.holdEpic': vi.fn(),
}));
const undo = vi.hoisted(() => ({ showErrorToast: vi.fn(), toastSuccess: vi.fn() }));
vi.mock('../../lib/undo', async (load) => ({ ...(await load<object>()), ...undo }));
vi.mock('../../app/queryClient', () => ({ apiClient: api }));

const NOW = Date.parse('2026-12-14T12:00:00.000Z');
const { ago, row, group, data, wait } = workersFixture(NOW);
const LEAD = { client: 'codex', label: 'rcp-2-implementer', run_id: 'run_2', run_state: 'open' };

/** The item page's answer, with only what the panel reads. */
function item(over: { status?: string; activity?: ActivityRow[]; lead?: object | null } = {}) {
  return {
    item: {
      id: 'RCP-2',
      project: 'RCP',
      type: 'Implementation',
      status: over.status ?? 'progress',
      lead: over.lead === undefined ? LEAD : over.lead,
    },
    activity: over.activity ?? [],
  } as unknown as ItemDetailResponse;
}
let n = 0;
/** One Activity row; the answer lists them newest first. */
const note = (
  type: string,
  summary: string,
  at: string,
  extra: Partial<ActivityRow> = {},
): ActivityRow =>
  ({
    cursor: String(++n),
    at,
    actor: 'codex · rcp-2-implementer',
    actor_kind: 'agent',
    item_id: 'RCP-2',
    project: 'RCP',
    type,
    summary,
    ...extra,
  }) as ActivityRow;

/** Its text, as read; a string matches as a part of it. */
const text = (el: HTMLElement) => (el.textContent ?? '').replace(/\s+/g, ' ');

let client: QueryClient;
function mount(ui: React.ReactNode, value: Data) {
  api['workers.list'].mockResolvedValue(value);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}
/** The answer is read and shown: what isn't there now won't come. */
const settled = () =>
  waitFor(() =>
    expect(client.getQueryCache().find({ queryKey: ['docket'], exact: false })?.state.status).toBe(
      'success',
    ),
  );
async function panel(value: Data, detail = item()) {
  mount(<WorkerPanel data={detail} />, value);
  return screen.findByRole('region', { name: 'Worker' });
}
/** A worker of RCP-2 in the epic's group. */
const only = (...rows: Row[]) => data({ groups: [group(rows)] });

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  n = 0;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('DKT-453 the Worker panel', () => {
  it('a working worker: state, role, machine, agent, who started it and when, cost', async () => {
    const started = ago(42 * 60);
    const region = await panel(only(row({ started_at: started, started_by: 'docket' })));
    const line = within(region).getByTestId('worker-RCP-2-implementer');
    expect(text(line)).toMatch('Working');
    expect(text(line)).toMatch('Implementer on This PC with Codex (gpt-5.5)');
    expect(text(line)).toMatch(`started ${formatClock(started)} by Docket`);
    expect(text(line)).toMatch('42 min');
    expect(text(line)).toMatch('Running pnpm test (1 min ago)');
    expect(text(line)).toMatch('~$1.80');
    expect(within(region).getByRole('button', { name: 'Stop the worker on RCP-2' })).toBeTruthy();
  });

  it.each([
    ['owner', (at: string) => `started ${at} by you`],
    ['producer', (at: string) => `asked for by its producer at ${at}`],
  ] as const)('started by %s', async (by, words) => {
    const started = ago(600);
    const region = await panel(only(row({ started_at: started, started_by: by })));
    expect(text(region)).toMatch(words(formatClock(started)));
  });

  it('tokens not reported reads so, never as a cost of 0', async () => {
    const region = await panel(
      only(row({ cost_usd: null, agent_cost_usd: null, agent_tokens: null })),
    );
    expect(text(region)).toMatch('tokens not reported');
    expect(text(region)).not.toMatch('$0');
  });

  it('a restart says which of its two it is and what it waits for', async () => {
    const region = await panel(
      only(
        row({ state: 'lost', dispatch_id: 'dp_old', reason: 'Lost', ended_at: ago(300) }),
        row({
          state: 'queued',
          dispatch_id: 'dp_new',
          run_id: null,
          restarts: 1,
          reason: 'Waiting for a free slot',
        }),
      ),
    );
    expect(text(region)).toMatch('Starting again (1 of 2): waiting for a free slot');
  });

  it("a lost worker in DKT-452's words", async () => {
    const reason = `exited reported at ${ago(240)}; grace after latest evidence ${ago(240)}`;
    const region = await panel(
      only(row({ state: 'lost', reason, ended_at: ago(120), end_outcome: null })),
    );
    expect(text(region)).toMatch('Lost');
    expect(text(region)).toMatch(/Its process exited at .+, then no sign of life for 2 min/);
    expect(within(region).queryByRole('button')).toBeNull();
  });

  it("the runner off: DKT-452's words, and a waiting ticket waits for it", async () => {
    const region = await panel(
      data({
        groups: [group([])],
        runner: { state: 'off', last_seen_at: ago(600) },
        waiting: [wait('RCP-2', 'Waiting for a free slot')],
      }),
    );
    expect(text(region)).toMatch('Workers need the Docket runner on this PC.');
    expect(within(region).getByRole('link', { name: 'How to start it' })).toBeTruthy();
    expect(text(region)).toMatch('Waiting to start: Waits for the runner');
  });

  it('a waiting ticket offers Start; when only the caps hold it, the confirm starts on Cancel', async () => {
    api['workers.start']
      .mockRejectedValueOnce(
        Object.assign(new Error('Waiting for a free slot'), { details: { over_cap: true } }),
      )
      .mockResolvedValueOnce({ mutation_id: 'mut_1', dispatch_id: 'dp_x' });
    const region = await panel(
      data({ groups: [group([])], waiting: [wait('RCP-2', 'Waiting for a free slot')] }),
      item({ status: 'ready', lead: null }),
    );
    expect(text(region)).toMatch('Waiting to start: Waiting for a free slot');
    fireEvent.click(within(region).getByRole('button', { name: 'Start a worker on RCP-2' }));
    const dialog = await screen.findByRole('dialog', { name: 'Start RCP-2 past the limit?' });
    await waitFor(() =>
      expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' })),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start anyway' }));
    await waitFor(() => expect(api['workers.start']).toHaveBeenCalledTimes(2));
    const [first, second] = api['workers.start'].mock.calls.map(([call]) => call);
    expect(first).toMatchObject({ params: { id: 'RCP-2' } });
    expect(first.body).not.toHaveProperty('over_cap');
    expect(second.body).toMatchObject({ over_cap: true });
  });

  it('Stop asks first, then stops the worker through the owner route', async () => {
    api['workers.stop'].mockResolvedValue({ mutation_id: 'mut_2' });
    const region = await panel(only(row()));
    fireEvent.click(within(region).getByRole('button', { name: 'Stop the worker on RCP-2' }));
    const dialog = await screen.findByRole('dialog', { name: 'Stop the implementer on RCP-2?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stop worker' }));
    await waitFor(() =>
      expect(api['workers.stop']).toHaveBeenCalledWith(
        expect.objectContaining({ params: { id: 'dp_RCP-2_working' } }),
      ),
    );
  });

  it('a worker the owner stopped reads so, has no Stop, and starts again from here', async () => {
    const region = await panel(
      only(row({ state: 'parked', stopped_by_owner_at: ago(60), item_status: 'progress' })),
    );
    expect(text(region)).toMatch('Stopped by the owner');
    expect(within(region).queryByRole('button', { name: /^Stop/ })).toBeNull();
    expect(
      within(region).getByRole('button', { name: 'Start the worker on RCP-2 again' }),
    ).toBeTruthy();
  });

  it('a worker stopped while it still runs offers no second Stop', async () => {
    const region = await panel(
      only(row({ stopped_by_owner_at: ago(10), item_status: 'progress' })),
    );
    expect(text(region)).toMatch('Stopped by the owner');
    expect(within(region).queryByRole('button', { name: /^Stop/ })).toBeNull();
  });

  it('a parked worker has no process anywhere', async () => {
    const region = await panel(only(row({ state: 'parked', reason: 'Run parked' })));
    expect(text(region)).toMatch('Implementer with Codex (gpt-5.5), no process while parked');
  });

  it('a start of another day says its date', async () => {
    const started = ago(2 * 86_400);
    const region = await panel(only(row({ started_at: started, started_by: 'docket' })));
    expect(text(region)).toMatch(`started ${formatStamp(started)} by Docket`);
  });

  it("a stopped worker's Start waits while its ticket waits to start, as on Agents", async () => {
    const region = await panel(
      data({
        groups: [
          group([row({ state: 'parked', stopped_by_owner_at: ago(60), item_status: 'progress' })]),
        ],
        waiting: [{ ...wait('RCP-2', 'Queued for This PC'), role: 'verifier' }],
      }),
    );
    expect(text(region)).toMatch('Waiting to start: Queued for This PC (verifier)');
    expect(within(region).queryByRole('button', { name: /^Start/ })).toBeNull();
  });

  it('nothing for a ticket with no Docket worker and no wait', async () => {
    mount(<WorkerPanel data={item()} />, data({ groups: [group([row({ item_id: 'RCP-9' })])] }));
    await settled();
    expect(screen.queryByRole('region', { name: 'Worker' })).toBeNull();
  });
});

describe('DKT-453 messages on the panel', () => {
  const activity = [
    note('note.added', 'Please also cover a paused project.', ago(120), {
      actor: 'owner',
      actor_kind: 'owner',
      to: 'worker',
    }),
    note('note.added', 'A plain note, not a message.', ago(200)),
    note('note.added', 'Name the ticket and the file.', ago(600), {
      actor: 'claude · rcp-producer',
      to: 'worker',
    }),
    note('producer_note.added', 'Should wait reasons name the file?', ago(900), {
      to: 'producer',
    }),
    note('producer_note.added', 'The review is done.', ago(950), {
      actor: 'codex · rcp-2-reviewer',
      to: 'producer',
    }),
    // Docket's own notes to the producer or the worker aren't messages between them.
    note('producer_note.added', 'Clean up the resources of RCP-2.', ago(980), {
      actor: 'system',
      actor_kind: 'system',
      to: 'producer',
    }),
    note('note.added', 'The task budget stopped this worker.', ago(990), {
      actor: 'system',
      actor_kind: 'system',
      to: 'worker',
    }),
  ];
  const lines = (region: HTMLElement) =>
    within(within(region).getByRole('list', { name: 'Messages' }))
      .getAllByRole('listitem')
      .map((li) => text(li));

  it('lists the messages oldest first, who to whom, with the state on the newest only', async () => {
    const region = await panel(
      only(row({ last_message: { from: 'owner', state: 'queued', created_at: ago(120) } })),
      item({ activity }),
    );
    expect(lines(region)).toEqual([
      `codex · rcp-2-reviewer → producer The review is done. ${formatClock(ago(950))}`,
      `Worker → producer Should wait reasons name the file? ${formatClock(ago(900))}`,
      `Producer → worker Name the ticket and the file. ${formatClock(ago(600))}`,
      `You → worker Please also cover a paused project. ${formatClock(ago(120))} · queued: delivered after its current step`,
    ]);
    // Said once: the message list, not the last-sign lines, says that it is queued.
    expect(text(region)).not.toMatch('Your message is queued');
  });

  it('a delivered message reads delivered', async () => {
    const region = await panel(
      only(row({ last_message: { from: 'owner', state: 'delivered', created_at: ago(120) } })),
      item({ activity }),
    );
    expect(lines(region).at(-1)).toMatch(/ · delivered$/);
  });

  const mine = (at: string) =>
    note('note.added', 'Run the e2e too.', at, {
      actor: 'owner',
      actor_kind: 'owner',
      to: 'worker',
    });

  it("the owner's message still waiting while Docket's is newer", async () => {
    const region = await panel(
      only(
        row({
          last_message: { from: 'docket', state: 'queued', created_at: ago(10) },
          owner_message: { created_at: ago(120), earlier: false },
        }),
      ),
      item({ activity: [mine(ago(120))] }),
    );
    expect(lines(region)).toEqual([
      `You → worker Run the e2e too. ${formatClock(ago(120))} · queued: delivered after its current step`,
    ]);
    // Docket's own message isn't a note on the ticket: its line stays under the worker.
    expect(text(region)).toMatch('Docket’s message is queued');
    expect(text(region)).not.toMatch('Your message is queued');
  });

  it('a message an ended or earlier worker never got: not delivered', async () => {
    const ended = { state: 'ended', end_outcome: 'ended', ended_at: ago(30) } as const;
    for (const worker of [
      row({ ...ended, last_message: { from: 'owner', state: 'queued', created_at: ago(120) } }),
      row({ owner_message: { created_at: ago(120), earlier: true } }),
    ]) {
      const region = await panel(only(worker), item({ activity: [mine(ago(120))] }));
      expect(lines(region).at(-1)).toMatch(/ · not delivered$/);
      cleanup();
    }
  });

  it('Shift+Enter makes a new line and sends nothing', async () => {
    const region = await panel(only(row()));
    const box = within(region).getByRole('textbox', { name: 'Message the worker' });
    fireEvent.change(box, { target: { value: 'Two' } });
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(api['workers.message']).not.toHaveBeenCalled();
  });

  it('the box sends the next prompt through the owner route', async () => {
    api['workers.message'].mockResolvedValue({
      mutation_id: 'mut_3',
      message_id: 'msg_1',
      dispatch_id: 'dp_RCP-2_working',
      state: 'queued',
    });
    const region = await panel(only(row()), item({ activity }));
    const box = within(region).getByRole('textbox', { name: 'Message the worker' });
    fireEvent.change(box, { target: { value: 'Run the e2e too.' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() =>
      expect(api['workers.message']).toHaveBeenCalledWith({
        params: { id: 'dp_RCP-2_working' },
        body: { text: 'Run the e2e too.', idempotency_key: expect.any(String) },
      }),
    );
    await waitFor(() => expect((box as HTMLTextAreaElement).value).toBe(''));
    expect(undo.toastSuccess).toHaveBeenCalledWith(
      'Message queued for the worker on RCP-2',
      'mut_3',
    );
  });

  it('no box where Agents offers no Message', async () => {
    const region = await panel(only(row({ state: 'ending' })));
    expect(within(region).queryByRole('textbox')).toBeNull();
  });
});

describe("DKT-453 the epic's Workers line", () => {
  async function line(value: Data) {
    mount(<EpicWorkers epicId="RCP-1" project="RCP" />, value);
    return screen.findByRole('group', { name: 'Workers' });
  }

  it('counts, the epic’s cost this week and a link to Workers', async () => {
    const box = await line(
      data({
        groups: [group([row(), row({ item_id: 'RCP-3', state: 'parked' })])],
        waiting: [wait('RCP-4', 'Waiting for a free slot')],
      }),
    );
    // A ticket waiting to start counts as one of the epic's workers: the parts add up to the head.
    expect(text(box)).toMatch('3 workers: 1 working · 1 parked · 1 waiting to start');
    expect(text(box)).toMatch('Worker cost this week ~$12.60');
    expect(within(box).getByRole('link', { name: 'Open Workers' }).getAttribute('href')).toBe(
      '/agents#workers',
    );
  });

  it('a worker starting again and a ticket waiting are one count of waiting to start', async () => {
    const box = await line(
      data({
        groups: [
          group([row(), row({ item_id: 'RCP-3', state: 'queued', run_id: null, restarts: 1 })]),
        ],
        waiting: [wait('RCP-4', 'Waiting for a free slot')],
      }),
    );
    expect(text(box)).toMatch('3 workers: 1 working · 2 waiting to start');
    expect(text(box)).not.toMatch(/waiting to start.*waiting to start/);
  });

  it('Hold new starts for this epic writes the epic hold with its version', async () => {
    api['workers.holdEpic'].mockResolvedValue({
      mutation_id: 'mut_4',
      scope: 'epic',
      held: true,
      affected_waiting_count: 1,
    });
    const box = await line(data({ groups: [group([row()], { hold_version: 7 })] }));
    expect(text(box)).toMatch('Running workers finish; nothing new starts here.');
    fireEvent.click(within(box).getByRole('checkbox', { name: 'Hold new starts for this epic' }));
    await waitFor(() =>
      expect(api['workers.holdEpic']).toHaveBeenCalledWith({
        params: { id: 'RCP-1' },
        body: { held: true, expected_version: 7, idempotency_key: expect.any(String) },
      }),
    );
  });

  it('a held epic says so', async () => {
    const box = await line(data({ groups: [group([row()], { held: true })] }));
    expect(text(box)).toMatch('new starts held');
    const hold = within(box).getByRole('checkbox', { name: 'Hold new starts for this epic' });
    expect((hold as HTMLInputElement).checked).toBe(true);
  });

  it('an epic of a project that Orca starts shows its line while it has Docket workers', async () => {
    const box = await line(data({ groups: [group([row()])], docket_projects: [] }));
    expect(text(box)).toMatch('1 worker: 1 working');
  });

  it('nothing for an epic of a project that Docket starts no workers for', async () => {
    // Its group has only its producer: no worker of Docket's.
    mount(
      <EpicWorkers epicId="RCP-1" project="RCP" />,
      data({ groups: [group([])], docket_projects: [] }),
    );
    await settled();
    expect(screen.queryByRole('group', { name: 'Workers' })).toBeNull();
  });
});
