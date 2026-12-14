/** DKT-452: `GET /api/workers` data for the Workers page test and browser test. */
import type { RouteResult } from '@docket/shared';

type Data = RouteResult<'workers.list'>;
type Row = Data['groups'][number]['rows'][number];
type Machine = Data['machines'][number];

export function workersFixture(now: number) {
  const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString();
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
    week_cost_usd: 12.6,
    rows: [producer(), ...rows],
    ...over,
  });
  const noEpic = (rows: Row[] = []) =>
    group(rows, { epic_id: null, title: 'No epic', producer_label: null, rows, week_cost_usd: 2 });
  const data = (over: Partial<Data> = {}): Data => ({
    machines: [machine()],
    groups: [group([row()]), noEpic()],
    waiting: [],
    week_cost_usd: 14.6,
    weekly_provider_costs: [{ machine_id: 'wm_box', provider: 'namespace', cost_usd: 3.4 }],
    runner: { state: 'working', last_seen_at: ago(5) },
    docket_projects: ['RCP'],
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
  return { ago, row, producer, machine, box, group, noEpic, data, wait };
}
