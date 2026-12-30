/** DKT-441: owner and agent-managed, nonsecret worker capacity records. */
import {
  boxAccountSchema,
  resolveBoxSettings,
  type BoxAccount,
  type BoxProject,
  validationError,
  ToolError,
  type RouteBody,
} from '@docket/shared';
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
  if (c.provider === 'daytona' || c.box_settings !== undefined) {
    if (c.provider !== 'daytona')
      throw new ToolError('validation', 'box_settings requires a Daytona machine.');
    const parsed = boxAccountSchema.safeParse(c.box_settings);
    if (!parsed.success) throw validationError('box_settings', boxAccountSchema, parsed.error);
    if (!input.weekly_cap_usd)
      throw new ToolError('validation', 'weekly_cap_usd must be above zero.');
    return;
  }
  if (input.kind === 'box' && (input.hourly_price_usd == null || input.weekly_cap_usd == null))
    throw new ToolError('validation', 'Set the box hourly price and weekly cap before saving it.');
  if (input.kind !== 'box' && (input.hourly_price_usd != null || input.weekly_cap_usd != null))
    throw new ToolError('validation', 'Only a box has an hourly price or weekly cap.');
}
function values(input: MachineInput, r: ReadContext, id: string) {
  const account = (input.config as { box_settings?: BoxAccount }).box_settings;
  if (
    sandboxRows(r, id).some(
      (row) => !account || (input.project_key && row.project_key !== input.project_key),
    )
  )
    throw new ToolError(
      'validation',
      'The machine must remain available to projects with sandbox settings.',
    );

  return {
    project_key: input.project_key ?? null,
    name: input.name,
    kind: input.kind,
    config_json: JSON.stringify(input.config),
    slots: input.slots,
    sort: input.sort,
    hourly_price_usd: account ? highest(r, id, account) : (input.hourly_price_usd ?? null),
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

export const SANDBOX_WAIT =
  "Set this project's Daytona sandbox size, auto-delete and tools in Settings > Workers.";
export function sandboxProjects(r: Pick<ReadContext, 'db'>) {
  const projects = new Map<string, Set<string>>();
  const rows = r.db.sqlite
    .prepare(
      `SELECT m.id,s.project_key FROM worker_machines m LEFT JOIN box_project_settings s ON s.machine_id=m.id AND json_type(m.config_json,'$.box_settings')='object'
 WHERE m.kind='box' AND json_extract(m.config_json,'$.provider')='daytona'`,
    )
    .all() as { id: string; project_key: string | null }[];
  for (const row of rows) {
    const keys = projects.get(row.id) ?? new Set<string>();
    if (row.project_key) keys.add(row.project_key);
    projects.set(row.id, keys);
  }
  return projects;
}
type SandboxRow = { id: string; project_key: string; settings_json: string; version: number };
function sandboxRows(r: ReadContext, id: string) {
  return r.db.sqlite
    .prepare('SELECT * FROM box_project_settings WHERE machine_id=?')
    .all(id) as SandboxRow[];
}
function accountOf(row: MachineRow) {
  return objectJson(row.config_json).box_settings as BoxAccount | undefined;
}
function checkSize(account: BoxAccount, settings: BoxProject) {
  for (const field of ['vcpu', 'ram_gib', 'disk_gib'] as const)
    if (settings.size[field] > account.account_limits[field])
      throw new ToolError('validation', `size.${field} exceeds account_limits.${field}.`);
  const price = resolveBoxSettings(account, settings).hourly_price_usd;
  if (!Number.isFinite(price))
    throw new ToolError('validation', 'The rates and size exceed the hourly price range.');
  return price;
}
function highest(r: ReadContext, id: string, account: BoxAccount) {
  let price: number | null = null;
  for (const row of sandboxRows(r, id))
    price = Math.max(price ?? 0, checkSize(account, JSON.parse(row.settings_json) as BoxProject));
  return price;
}
export function forgetProjectSandboxes(w: WriteContext, key: string) {
  const machines = w.db.sqlite
    .prepare(
      'SELECT m.* FROM worker_machines m JOIN box_project_settings s ON s.machine_id=m.id WHERE s.project_key=? AND m.project_key IS NULL',
    )
    .all(key) as MachineRow[];
  w.db.sqlite.prepare('DELETE FROM box_project_settings WHERE project_key=?').run(key);
  for (const m of machines)
    w.update('worker_machines', m.id, { hourly_price_usd: highest(read(w), m.id, accountOf(m)!) });
}
function sandboxMachine(r: ReadContext, id: string, key: string) {
  project(r, key);
  const m = machine(r, id);
  if (!accountOf(m) || (m.project_key && m.project_key !== key))
    throw new ToolError('validation', 'Choose a Daytona machine available to this project.');
  return m;
}

export const workerMachinesService = {
  sandbox(r: ReadContext, id: string, key: string) {
    sandboxMachine(r, id, key);
    const row = sandboxRows(r, id).find((s) => s.project_key === key);
    return {
      settings: row ? (JSON.parse(row.settings_json) as BoxProject) : null,
      version: row?.version ?? 0,
    };
  },
  saveSandbox(w: WriteContext, id: string, key: string, input: RouteBody<'workers.saveSandbox'>) {
    owner(w);
    const r = read(w);
    const m = sandboxMachine(r, id, key);
    const before = this.sandbox(r, id, key);
    if (before.version !== input.expected_version)
      throw new ToolError('conflict', 'Sandbox settings changed. Reload and retry.', {
        current: before,
      });
    const rowId = id + '_' + key;
    const values = { settings_json: JSON.stringify(input.settings) };
    const inverse = before.version
      ? w.update('box_project_settings', rowId, values)
      : w.insert('box_project_settings', {
          id: rowId,
          machine_id: id,
          project_key: key,
          ...values,
          version: 1,
        });
    const price = highest(r, id, accountOf(m)!);
    const reprice = w.update('worker_machines', id, { hourly_price_usd: price });
    const after = this.sandbox(r, id, key);
    changed(
      w,
      'Owner saved Daytona sandbox settings',
      key,
      [{ kind: 'worker_machine', id }],
      { version: before.version },
      { version: after.version },
      [inverse, reprice],
    );
    return { settings: input.settings, version: after.version };
  },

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
      ...values(input, read(w), id),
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
    const inverse = w.update('worker_machines', id, values(input, read(w), id));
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
