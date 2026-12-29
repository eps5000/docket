/** DKT-441: owner and agent-managed, nonsecret worker capacity records. */
import { ToolError, type RouteBody } from '@docket/shared';
import type { ReadContext } from './contracts.js';
import type { WriteContext } from './write.js';
import { assertCallerRun } from './model.js';
import { newId } from './ids.js';
import { clearProviderHealth } from './provider-health.js';

type MachineInput = Omit<RouteBody<'workers.createMachine'>, 'idempotency_key'>;
type SettingsInput = RouteBody<'workers.saveSettings'>;
type MachineRow = {
  id: string;
  project_key: string | null;
  name: string;
  kind: 'local' | 'ssh' | 'box';
  config_json: string;
  slots: number | null;
  sort: number;
  hourly_price_usd: number | null;
  weekly_cap_usd: number | null;
  state: string;
  facts_json: string;
  last_seen: string | null;
  version: number;
};
type SettingsRow = {
  project_key: string;
  started_by: 'orca' | 'docket';
  total_workers: number | null;
  role_agents_json: string;
  own_starts: 'over_cap_after_confirm' | 'within_caps';
  remote_sign_in_json: string;
  memory_threshold_mb: number | null;
  held: number;
  version: number;
};

function objectJson(value: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function machineActor(w: WriteContext): string {
  if (w.actor.kind === 'owner') return 'Owner';
  if (w.actor.kind === 'agent' && w.actor.run_id) {
    const run = assertCallerRun(w.db, w.actor, w.now);
    if (run && run.client === w.actor.client) return run.label ?? w.actor.client ?? 'Agent';
  }
  throw new ToolError('forbidden', 'Use a live run to save a worker machine.');
}
function owner(w: WriteContext): void {
  if (w.actor.kind !== 'owner')
    throw new ToolError('forbidden', 'Only the owner can change worker settings.');
}
function project(r: ReadContext, key: string): void {
  const row = r.db.sqlite
    .prepare('SELECT 1 FROM projects WHERE key = ? AND deleted_at IS NULL')
    .get(key);
  if (!row) throw new ToolError('not_found', `No project ${key}. Check the key in Settings.`);
}
function machineView(row: MachineRow) {
  return {
    id: row.id,
    project_key: row.project_key,
    name: row.name,
    kind: row.kind,
    config: objectJson(row.config_json) as MachineInput['config'],
    slots: row.slots,
    sort: row.sort,
    hourly_price_usd: row.hourly_price_usd,
    weekly_cap_usd: row.weekly_cap_usd,
    state: row.state,
    facts: objectJson(row.facts_json),
    last_seen: row.last_seen,
    version: row.version,
  };
}
function machine(r: ReadContext, id: string): MachineRow {
  const row = r.db.sqlite.prepare('SELECT * FROM worker_machines WHERE id = ?').get(id) as
    MachineRow | undefined;
  if (!row) throw new ToolError('not_found', 'No worker machine has that ID.');
  return row;
}
function settings(r: ReadContext, key: string): SettingsRow {
  project(r, key);
  const row = r.db.sqlite
    .prepare('SELECT * FROM worker_settings WHERE project_key = ?')
    .get(key) as SettingsRow | undefined;
  if (!row) throw new ToolError('internal', `Project ${key} has no worker settings row.`);
  return row;
}
function settingsView(row: SettingsRow) {
  return {
    project_key: row.project_key,
    started_by: row.started_by,
    total_workers: row.total_workers,
    role_agents: objectJson(row.role_agents_json) as Record<string, string>,
    own_starts: row.own_starts,
    remote_sign_in: objectJson(row.remote_sign_in_json) as Record<
      string,
      'copy_from_this_pc' | 'signed_in_on_machine'
    >,
    memory_threshold_mb: row.memory_threshold_mb,
    held: !!row.held,
    version: row.version,
  };
}
function checkConfig(input: MachineInput): void {
  const c = input.config as Record<string, unknown>;
  const fields = Object.keys(c);
  if (input.kind === 'local' && fields.length !== 0)
    throw new ToolError('validation', 'This PC needs no adapter config.');
  if (input.kind !== 'local' && input.slots === null)
    throw new ToolError('validation', 'Only This PC can follow the total worker limit.');
  if (
    input.kind === 'ssh' &&
    !(typeof c.target === 'string' && typeof c.work_dir === 'string' && fields.length === 2)
  )
    throw new ToolError('validation', 'An SSH machine needs a target alias and work_dir only.');
  if (
    input.kind === 'box' &&
    !(
      typeof c.provider === 'string' &&
      ['create', 'reach', 'list', 'delete'].every((k) => Array.isArray(c[k]))
    )
  )
    throw new ToolError(
      'validation',
      'A box needs a provider and create, reach, list and delete commands.',
    );
  if (input.kind === 'box' && (input.hourly_price_usd == null || input.weekly_cap_usd == null))
    throw new ToolError('validation', 'Set the box hourly price and weekly cap before saving it.');
  if (input.kind !== 'box' && (input.hourly_price_usd != null || input.weekly_cap_usd != null))
    throw new ToolError('validation', 'Only a box has an hourly price or weekly cap.');
}
function values(input: MachineInput) {
  return {
    project_key: input.project_key ?? null,
    name: input.name,
    kind: input.kind,
    config_json: JSON.stringify(input.config),
    slots: input.slots,
    sort: input.sort,
    hourly_price_usd: input.hourly_price_usd ?? null,
    weekly_cap_usd: input.weekly_cap_usd ?? null,
  };
}
const read = (w: WriteContext): ReadContext => ({ db: w.db, actor: w.actor, now: w.now });
function changed(
  w: WriteContext,
  summary: string,
  key: string | null,
  objects: { kind: 'worker_machine' | 'project' | 'item'; id: string }[],
  old: unknown,
  next: unknown,
  inverse: ReturnType<WriteContext['insert']>[],
) {
  w.event({
    type: 'worker.updated',
    summary,
    project_key: key,
    objects,
    data: { old, new: next },
    inverse,
  });
}

export const workerMachinesService = {
  machines(r: ReadContext, key?: string) {
    if (key) project(r, key);
    const rows = (
      key
        ? r.db.sqlite
            .prepare(
              "SELECT * FROM worker_machines WHERE project_key IS NULL OR project_key = ? ORDER BY sort, (kind != 'local'), id",
            )
            .all(key)
        : r.db.sqlite
            .prepare("SELECT * FROM worker_machines ORDER BY sort, (kind != 'local'), id")
            .all()
    ) as MachineRow[];
    return { machines: rows.map(machineView) };
  },
  createMachine(w: WriteContext, input: MachineInput) {
    const by = machineActor(w);
    checkConfig(input);
    if (input.project_key) project(read(w), input.project_key);
    const id = newId('wm');
    const inverse = w.insert('worker_machines', {
      id,
      ...values(input),
      state: 'unknown',
      facts_json: '{}',
      last_seen: null,
      version: 1,
    });
    const after = machineView(machine(read(w), id));
    changed(
      w,
      `${by} added a worker machine`,
      input.project_key ?? null,
      [{ kind: 'worker_machine', id }],
      null,
      { id, version: 1 },
      [inverse],
    );
    return { machine: after };
  },
  updateMachine(w: WriteContext, id: string, input: MachineInput, expected: number) {
    const by = machineActor(w);
    checkConfig(input);
    if (input.project_key) project(read(w), input.project_key);
    const before = machine(read(w), id);
    if (before.version !== expected)
      throw new ToolError('conflict', 'Machine changed since you read it. Reload and retry.', {
        current: machineView(before),
      });
    const inverse = w.update('worker_machines', id, values(input));
    for (const config of [objectJson(before.config_json), input.config as Record<string, unknown>])
      clearProviderHealth(w, config.provider);
    const after = machineView(machine(read(w), id));
    changed(
      w,
      `${by} changed a worker machine`,
      input.project_key ?? null,
      [{ kind: 'worker_machine', id }],
      { id, version: before.version },
      { id, version: after.version },
      [inverse],
    );
    return { machine: after };
  },
  settings(r: ReadContext, key: string) {
    return { settings: settingsView(settings(r, key)) };
  },
  saveSettings(w: WriteContext, key: string, input: SettingsInput) {
    owner(w);
    const before = settings(read(w), key);
    if (before.version !== input.expected_version)
      throw new ToolError(
        'conflict',
        'Worker settings changed since you read them. Reload and retry.',
        { current: settingsView(before) },
      );
    const inverse = w.update('worker_settings', key, {
      started_by: input.started_by,
      total_workers: input.total_workers,
      role_agents_json: JSON.stringify(input.role_agents),
      own_starts: input.own_starts,
      remote_sign_in_json: JSON.stringify(input.remote_sign_in),
      memory_threshold_mb: input.memory_threshold_mb,
      held: input.held,
    });
    const after = settingsView(settings(read(w), key));
    changed(
      w,
      'Owner changed worker settings',
      key,
      [{ kind: 'project', id: key }],
      { version: before.version },
      { version: after.version },
      [inverse],
    );
    return { settings: after, waiting: [] as string[] };
  },
  holdProject(w: WriteContext, key: string, held: boolean, expected: number) {
    owner(w);
    const before = settings(read(w), key);
    if (before.version !== expected)
      throw new ToolError(
        'conflict',
        'Worker settings changed since you read them. Reload and retry.',
        { current: settingsView(before) },
      );
    const inverse = w.update('worker_settings', key, { held });
    const count = (
      w.db.sqlite
        .prepare("SELECT count(*) AS n FROM dispatches WHERE project_key = ? AND state = 'queued'")
        .get(key) as { n: number }
    ).n;
    changed(
      w,
      held ? 'Owner held project workers' : 'Owner released project worker hold',
      key,
      [{ kind: 'project', id: key }],
      { held: !!before.held },
      { held },
      [inverse],
    );
    return { scope: 'project' as const, held, affected_waiting_count: count };
  },
  holdEpic(w: WriteContext, id: string, held: boolean, expected: number) {
    owner(w);
    const item = w.db.sqlite
      .prepare("SELECT id, project_key FROM items WHERE id = ? AND type = 'Epic'")
      .get(id) as { id: string; project_key: string } | undefined;
    if (!item) throw new ToolError('not_found', 'No epic has that ID.');
    project(read(w), item.project_key);
    const before = w.db.sqlite
      .prepare('SELECT held, version FROM worker_epic_holds WHERE item_id = ?')
      .get(id) as { held: number; version: number } | undefined;
    if ((before?.version ?? 1) !== expected)
      throw new ToolError('conflict', 'Epic hold changed since you read it. Reload and retry.', {
        current: { held: !!before?.held, version: before?.version ?? 1 },
      });
    const inverse = before
      ? w.update('worker_epic_holds', id, { held })
      : w.insert('worker_epic_holds', { item_id: id, held, version: 2 });
    const count = (
      w.db.sqlite
        .prepare(
          "SELECT count(*) AS n FROM dispatches d JOIN items i ON i.id = d.item_id WHERE (i.epic_id = ? OR (i.id = ? AND i.type = 'Epic')) AND d.state = 'queued'",
        )
        .get(id, id) as { n: number }
    ).n;
    changed(
      w,
      held ? 'Owner held epic workers' : 'Owner released epic worker hold',
      item.project_key,
      [{ kind: 'item', id }],
      { held: !!before?.held },
      { held },
      [inverse],
    );
    return { scope: 'epic' as const, held, affected_waiting_count: count };
  },
};
