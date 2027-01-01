/** DKT-450: cloud money is box time only. Agent usage is display data. */
import {
  estimateCost,
  normalizeWorkspace,
  resolveBoxSettings,
  type BoxAccount,
  type BoxProject,
} from '@docket/shared';
import type { Db } from '../db/client.js';

export function weekStartUtc(now: string): string {
  const week = new Date(now);
  week.setUTCDate(week.getUTCDate() - ((week.getUTCDay() + 6) % 7));
  week.setUTCHours(0, 0, 0, 0);
  return week.toISOString();
}

type BoxRow = {
  id: string;
  dispatch_id: string;
  reserved_at: string;
  started_at: string | null;
  ended_at: string | null;
  hours: number | null;
  provider: string;
  hourly_price_usd: number | null;
};

/** DKT-789: only this instance's boxes cost money here; another instance's rows stay as they are. */
const OWN_BOXES = `SELECT b.id,b.dispatch_id,b.reserved_at,b.started_at,b.ended_at,b.hours,b.provider,
    b.hourly_price_usd
  FROM worker_boxes b JOIN dispatches d ON d.id = b.dispatch_id
  WHERE docket_own_box(d.box_name, d.id)`;

function boxRows(db: Db, start: string): BoxRow[] {
  return db.sqlite
    .prepare(
      `${OWN_BOXES} AND b.ended_at IS NULL
       UNION ALL
       ${OWN_BOXES} AND b.ended_at >= ?`,
    )
    .all(start) as BoxRow[];
}

function boxHours(row: BoxRow, now: string, minimum: boolean): number {
  const hours = row.ended_at
    ? (row.hours ?? 0)
    : Math.max(0, Date.parse(now) - Date.parse(row.started_at ?? row.reserved_at)) / 3_600_000;
  // DKT-530: a closed row without hours is a box the provider never made.
  return minimum && !(row.ended_at && hours === 0) ? Math.max(1, hours) : hours;
}

function boxHoursForDisplay(row: BoxRow, now: string): number {
  return boxHours(row, now, row.ended_at === null);
}

const HOUR = 3_600_000;

function median(values: number[]) {
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid]! : (values[mid - 1]! + values[mid]!) / 2;
}

/** Keep a generation's minimum in its starting week. A carry-over only adds elapsed time. */
function weeklyHours(row: BoxRow, monday: number, until: number, expected = 1) {
  const start = Date.parse(row.started_at ?? row.reserved_at);
  const end = row.ended_at ? Date.parse(row.ended_at) : until;
  if (start > until || (row.ended_at && (!row.hours || end <= monday))) return 0;
  if (start < monday) return Math.max(0, Math.min(end, until) - monday) / HOUR;
  if (row.ended_at && end <= until) return Math.max(1, row.hours ?? 0);
  return Math.max(expected, (until - start) / HOUR);
}

function expectedHours(db: Db, provider: string) {
  const rows = db.sqlite
    .prepare(
      `${OWN_BOXES} AND b.provider=? AND b.ended_at IS NOT NULL AND b.hours>0
    ORDER BY b.ended_at DESC,b.id DESC LIMIT 20`,
    )
    .all(provider) as BoxRow[];
  return rows.length ? Math.max(1, median(rows.map((row) => row.hours!))) : 1;
}

type MachinePrice = {
  id: string;
  provider: string;
  price: number | null;
  expected?: number;
  projects?: Map<string, number>;
};
export function reservation(machine: MachinePrice, project?: string) {
  const price = project && machine.projects ? machine.projects.get(project) : machine.price;
  return price == null ? null : price * (machine.expected ?? 1);
}

export type CloudMoney = {
  providers: { provider: string; cap: number | null; spent: number; machine_id: string }[];
  machines: MachinePrice[];
  reservations?: Map<string, number>;
  queued: string[];
  denied: string[];
  missingPrice: string[];
};

/** Bounded to boxes still open or deleted this week, across projects and machines. */
export function cloudMoney(db: Db, now: string): CloudMoney {
  const start = weekStartUtc(now);
  const providers = new Map<string, CloudMoney['providers'][number]>();
  const machines = db.sqlite
    .prepare(
      `SELECT id,json_extract(config_json,'$.provider') AS provider,
    hourly_price_usd AS price,weekly_cap_usd AS cap FROM worker_machines WHERE kind='box'`,
    )
    .all() as { id: string; provider: string; price: number | null; cap: number | null }[];
  for (const machine of machines) {
    const prior = providers.get(machine.provider);
    if (prior)
      prior.cap =
        prior.cap === null
          ? machine.cap
          : machine.cap === null
            ? prior.cap
            : Math.min(prior.cap, machine.cap);
    else
      providers.set(machine.provider, {
        provider: machine.provider,
        cap: machine.cap,
        spent: 0,
        machine_id: machine.id,
      });
  }
  const expected = new Map([...providers.keys()].map((key) => [key, expectedHours(db, key)]));
  const prices = new Map<string, MachinePrice>();
  for (const m of machines)
    prices.set(m.id, {
      id: m.id,
      provider: m.provider,
      price: m.price,
      expected: expected.get(m.provider) ?? 1,
    });
  const settings = db.sqlite
    .prepare(
      `SELECT s.machine_id,s.project_key,s.settings_json,json_extract(m.config_json,'$.box_settings') AS account
    FROM box_project_settings s JOIN worker_machines m ON m.id=s.machine_id
    WHERE json_extract(m.config_json,'$.provider')='daytona'`,
    )
    .all() as {
    machine_id: string;
    project_key: string;
    settings_json: string;
    account: string | null;
  }[];
  for (const row of settings) {
    const machine = prices.get(row.machine_id);
    if (!machine || !row.account) continue;
    machine.projects ??= new Map();
    machine.projects.set(
      row.project_key,
      resolveBoxSettings(
        JSON.parse(row.account) as BoxAccount,
        JSON.parse(row.settings_json) as BoxProject,
      ).hourly_price_usd,
    );
  }
  for (const row of boxRows(db, start)) {
    const prior = providers.get(row.provider);
    if (!prior) continue;
    prior.spent +=
      weeklyHours(row, Date.parse(start), Date.parse(now), expected.get(row.provider)) *
      (row.hourly_price_usd ?? 0);
  }
  const queued = db.sqlite
    .prepare(
      `SELECT d.id,d.created_at,json_extract(m.config_json,'$.provider') AS provider,
        d.machine_id,d.project_key FROM dispatches d
       JOIN worker_machines m ON m.id=d.machine_id
       JOIN worker_settings s ON s.project_key=d.project_key
       WHERE d.state='queued' AND m.kind='box' AND s.started_by='docket'`,
    )
    .all() as {
    id: string;
    created_at: string;
    provider: string;
    machine_id: string;
    project_key: string;
  }[];
  queued.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  const denied: string[] = [];
  const missingPrice: string[] = [];
  const reservations = new Map<string, number>();
  for (const row of queued) {
    const price = reservation(prices.get(row.machine_id)!, row.project_key);
    const provider = providers.get(row.provider);
    if (!provider) continue;
    if (provider.cap !== null && price === null) {
      denied.push(row.id);
      missingPrice.push(row.id);
    } else if (provider.cap !== null && exceedsWeeklyCap(provider.spent, price ?? 0, provider.cap))
      denied.push(row.id);
    else {
      provider.spent += price ?? 0;
      reservations.set(row.id, price ?? 0);
    }
  }
  return {
    providers: [...providers.values()],
    machines: [...prices.values()],
    reservations,
    queued: queued.map((row) => row.id),
    denied,
    missingPrice,
  };
}

/** "Namespace", as its machine is called. */
export const providerName = ({ provider }: { provider: string }) =>
  provider.charAt(0).toUpperCase() + provider.slice(1);

function weeklyWait(provider: string, cap: number) {
  return provider === 'daytona'
    ? `Weekly cloud cap reached (USD ${cap.toFixed(2)}) for Daytona. Starts again on Monday, or when you raise the budget.`
    : `Weekly cloud cap reached ($${cap.toFixed(2)})`;
}

export function exceedsWeeklyCap(spent: number, price: number, cap: number) {
  return spent + price > cap + 1e-9;
}

export function nextBoxReason(
  money: CloudMoney,
  machineId: string,
  spent?: number,
  project?: string,
): string | null {
  const machine = money.machines.find((row) => row.id === machineId);
  if (!machine) return null;
  const provider = money.providers.find((row) => row.provider === machine.provider);
  if (!provider || provider.cap === null) return null;
  const price = reservation(machine, project);
  if (price === null) return `Set an hourly price for ${providerName(provider)}`;
  if (exceedsWeeklyCap(spent ?? provider.spent, price, provider.cap))
    return weeklyWait(provider.provider, provider.cap);
  return null;
}

export function cloudCapReason(
  db: Db,
  now: string,
  machineId: string,
  claiming?: string,
  snapshot?: CloudMoney,
): string | null {
  const money = snapshot ?? cloudMoney(db, now);
  if (claiming && money.queued.includes(claiming)) {
    if (!money.denied.includes(claiming)) return null;
    const machine = money.machines.find((row) => row.id === machineId);
    if (!machine) return null;
    const provider = money.providers.find((row) => row.provider === machine.provider);
    if (!provider || provider.cap === null) return null;
    return money.missingPrice.includes(claiming)
      ? `Set an hourly price for ${providerName(provider)}`
      : weeklyWait(provider.provider, provider.cap);
  }
  const project = claiming
    ? (db.sqlite.prepare('SELECT project_key FROM dispatches WHERE id=?').pluck().get(claiming) as
        string | undefined)
    : undefined;
  return nextBoxReason(money, machineId, undefined, project);
}

/** Called inside the claim or wake transaction, after cap and slot admission. */
export function reserveBox(
  db: Db,
  now: string,
  dispatchId: string,
  machineId: string,
  provider: string,
  price: number | null,
  resolvedSettings: string | null = null,
): void {
  const next = db.sqlite
    .prepare('SELECT coalesce(max(generation),0)+1 AS n FROM worker_boxes WHERE dispatch_id=?')
    .get(dispatchId) as { n: number };
  db.sqlite
    .prepare(
      `INSERT INTO worker_boxes
       (id,dispatch_id,generation,provider,machine_id,hourly_price_usd,resolved_settings_json,reserved_at,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      `wb_${dispatchId}_${next.n}`,
      dispatchId,
      next.n,
      provider,
      machineId,
      price,
      resolvedSettings,
      now,
      now,
      now,
    );
}

export function boxCreated(db: Db, dispatchId: string, at: string): void {
  const result = db.sqlite
    .prepare(
      `UPDATE worker_boxes SET started_at=coalesce(started_at,?),updated_at=?,version=version+1
       WHERE dispatch_id=? AND ended_at IS NULL`,
    )
    .run(at, at, dispatchId);
  if (result.changes !== 1) throw new Error('Missing reserved box row');
}

export function boxDeleted(db: Db, dispatchId: string, at: string, hours: number): void {
  const result = db.sqlite
    .prepare(
      `UPDATE worker_boxes SET ended_at=?,hours=?,updated_at=?,version=version+1
       WHERE dispatch_id=? AND ended_at IS NULL`,
    )
    .run(at, hours, at, dispatchId);
  if (result.changes !== 1) throw new Error('Missing reserved box row');
}

export type WeekDispatch = {
  id: string;
  item_id: string;
  project_key: string;
  epic_id: string | null;
  role: string;
  machine_id: string | null;
  created_at: string;
  ended_at: string | null;
  state: string;
  box_name: string | null;
  box_state: string | null;
  box_observed_at: string | null;
  box_hours: number | null;
  cost_usd: number | null;
  price: number | null;
  provider: string | null;
  workspace: string | null;
};
type SessionRow = {
  id: string;
  dispatch_id: string;
  acp_session_id: string | null;
  mcp_session_id: string | null;
  started_at: string;
  ended_at: string | null;
  model: string | null;
  usage_json: string | null;
};
type TurnRow = {
  key: string;
  item_id: string;
  session_id: string;
  workspace: string;
  at: string;
  model: string | null;
  fresh_input: number;
  cached_input: number;
  cache_write: number;
  cache_write_1h: number;
  output: number;
};
export type WorkerCost = {
  box_hours: number | null;
  box_cost_usd: number | null;
  agent_tokens: number | null;
  agent_cost_usd: number | null;
  cost_usd: number | null;
  week_cost_usd: number;
};

function reported(usageJson: string | null): { tokens: number | null; cost: number | null } {
  if (!usageJson) return { tokens: null, cost: null };
  try {
    const u = JSON.parse(usageJson) as Record<string, unknown>;
    const input = typeof u.input_tokens === 'number' ? u.input_tokens : null;
    const output = typeof u.output_tokens === 'number' ? u.output_tokens : null;
    return {
      tokens:
        input !== null || output !== null
          ? (input ?? 0) + (output ?? 0)
          : typeof u.total_tokens === 'number'
            ? u.total_tokens
            : null,
      cost: typeof u.cost_usd === 'number' ? u.cost_usd : null,
    };
  } catch {
    return { tokens: null, cost: null };
  }
}

/** DKT-452: a run's saved path, or null when the saved workspace is damaged or has none. */
const savedPathSql = `CASE WHEN json_valid(r.workspace) THEN CASE json_type(r.workspace,'$.path')
    WHEN 'text' THEN json_extract(r.workspace,'$.path') END END`;

/** Every dispatch that is open, or that was created, ended or had a box this week; oldest first. */
export function weekDispatches(db: Db, start: string): WeekDispatch[] {
  return db.sqlite
    .prepare(
      `SELECT d.id,d.item_id,d.project_key,d.role,
    CASE WHEN i.type='Epic' THEN i.id ELSE i.epic_id END AS epic_id,
    d.machine_id,d.created_at,d.ended_at,d.state,
    d.box_name,d.box_state,d.box_observed_at,d.box_hours,d.cost_usd,
    m.hourly_price_usd AS price,json_extract(m.config_json,'$.provider') AS provider,
    ${savedPathSql} AS workspace
    FROM dispatches d JOIN items i ON i.id=d.item_id
    LEFT JOIN worker_machines m ON m.id=d.machine_id
    LEFT JOIN runs r ON r.id=d.run_id
    WHERE d.created_at >= ? OR d.ended_at >= ? OR d.state NOT IN ('ended','lost')
       OR EXISTS (SELECT 1 FROM worker_boxes b WHERE b.dispatch_id=d.id
                  AND (b.ended_at IS NULL OR b.ended_at >= ?))
    ORDER BY d.created_at,d.id`,
    )
    .all(start, start, start) as WeekDispatch[];
}

/** One row per dispatch. A collector turn belongs to at most one worker session. */
export function workerCosts(
  db: Db,
  now: string,
  rows = weekDispatches(db, weekStartUtc(now)),
): Map<string, WorkerCost> {
  const start = weekStartUtc(now);
  const cloud = cloudMoney(db, now);
  const allowedQueued = new Set(cloud.queued.filter((id) => !cloud.denied.includes(id)));
  if (!rows.length) return new Map();
  const oldest = rows[0]!.created_at;
  const sessions = db.sqlite
    .prepare(
      'SELECT id,dispatch_id,acp_session_id,mcp_session_id,started_at,ended_at,model,usage_json FROM worker_sessions WHERE started_at >= ?',
    )
    .all(oldest) as SessionRow[];
  // DKT-712: only the turns of these workers' tickets, in time order as before (sums keep their bits).
  const turns = db.sqlite
    .prepare(
      `SELECT key,item_id,session_id,workspace,at,model,fresh_input,cached_input,cache_write,
    cache_write_1h,output FROM usage_turns INDEXED BY usage_turns_item
    WHERE item_id IN (SELECT value FROM json_each(?)) AND link='ticket' AND at >= ?
    ORDER BY at,rowid`,
    )
    .all(JSON.stringify([...new Set(rows.map((row) => row.item_id))]), oldest) as TurnRow[];
  const turnsByItem = new Map<string, TurnRow[]>();
  for (const turn of turns) {
    const list = turnsByItem.get(turn.item_id) ?? [];
    list.push(turn);
    turnsByItem.set(turn.item_id, list);
  }
  const result = new Map<string, WorkerCost>();
  // DKT-452: one read for all boxes, not one per dispatch. DKT-789: each says whose it is; only
  // this instance's cost money here, but a reported cost leaves out every box.
  const boxesByDispatch = new Map<string, (BoxRow & { own: number })[]>();
  for (const box of db.sqlite
    .prepare(
      `SELECT b.id,b.dispatch_id,b.reserved_at,b.started_at,b.ended_at,b.hours,b.provider,
         b.hourly_price_usd,docket_own_box(d.box_name, d.id) AS own
       FROM worker_boxes b JOIN dispatches d ON d.id = b.dispatch_id
       ORDER BY b.dispatch_id,b.generation`,
    )
    .all() as (BoxRow & { own: number })[]) {
    const list = boxesByDispatch.get(box.dispatch_id) ?? [];
    list.push(box);
    boxesByDispatch.set(box.dispatch_id, list);
  }
  const sessionByDispatch = new Map<string, SessionRow[]>();
  const claimedTurns = new Set<string>();
  const knownSessions = new Set<string>();
  for (const row of db.sqlite
    .prepare('SELECT acp_session_id,mcp_session_id FROM worker_sessions')
    .all() as { acp_session_id: string | null; mcp_session_id: string | null }[]) {
    if (row.acp_session_id) knownSessions.add(row.acp_session_id);
    if (row.mcp_session_id) knownSessions.add(row.mcp_session_id);
  }
  for (const session of sessions) {
    const list = sessionByDispatch.get(session.dispatch_id) ?? [];
    list.push(session);
    sessionByDispatch.set(session.dispatch_id, list);
  }
  for (const row of rows) {
    const itemTurns = turnsByItem.get(row.item_id) ?? [];
    const workspace = row.workspace ? normalizeWorkspace(row.workspace) : null;
    const allBoxes = boxesByDispatch.get(row.id) ?? [];
    const ownBoxes = allBoxes.filter((box) => box.own);
    const queuedPrice = cloud.reservations?.get(row.id) ?? 0;
    const expected = cloud.machines.find((m) => m.id === row.machine_id)?.expected ?? 1;
    const lifetimeHours = ownBoxes.reduce((sum, box) => sum + boxHoursForDisplay(box, now), 0);
    const savedBoxCost = ownBoxes.reduce(
      (sum, box) => sum + boxHoursForDisplay(box, now) * (box.hourly_price_usd ?? 0),
      0,
    );
    const weeklyBoxCost = ownBoxes.reduce(
      (sum, box) =>
        sum +
        (box.ended_at === null || box.ended_at >= start
          ? weeklyHours(box, Date.parse(start), Date.parse(now), expected) *
            (box.hourly_price_usd ?? 0)
          : 0),
      queuedPrice,
    );
    const hasBoxCost = ownBoxes.length > 0 || allowedQueued.has(row.id);
    const hours = hasBoxCost ? lifetimeHours + (allowedQueued.has(row.id) ? expected : 0) : null;
    const boxCost = hasBoxCost ? savedBoxCost + queuedPrice : null;
    let tokens = 0;
    let agentCost = 0;
    let weeklyAgentCost = 0;
    let hasTokens = false;
    let hasCost = false;
    const ownSessions = sessionByDispatch.get(row.id) ?? [];
    const sessionGroups = new Map<string, SessionRow[]>();
    for (const session of ownSessions) {
      const key = session.acp_session_id ? `acp:${session.acp_session_id}` : `row:${session.id}`;
      const group = sessionGroups.get(key) ?? [];
      group.push(session);
      sessionGroups.set(key, group);
    }
    for (const group of sessionGroups.values()) {
      const reports = group.map((session) => reported(session.usage_json));
      const report = {
        tokens: reports.findLast((value) => value.tokens !== null)?.tokens ?? null,
        cost: reports.findLast((value) => value.cost !== null)?.cost ?? null,
      };
      const matched = itemTurns.filter(
        (turn) =>
          turn.item_id === row.item_id &&
          !claimedTurns.has(turn.key) &&
          group.some(
            (session) =>
              (session.acp_session_id && turn.session_id === session.acp_session_id) ||
              (session.mcp_session_id && turn.session_id === session.mcp_session_id) ||
              (workspace &&
                turn.workspace === workspace &&
                !knownSessions.has(turn.session_id) &&
                turn.at >= session.started_at &&
                (!session.ended_at || turn.at <= session.ended_at)),
          ),
      );
      for (const turn of matched) {
        claimedTurns.add(turn.key);
      }
      const collectorTokens = matched.reduce(
        (sum, turn) => sum + turn.fresh_input + turn.cached_input + turn.cache_write + turn.output,
        0,
      );
      const collectorCosts = matched.map((turn) => estimateCost(turn.model, turn).usd);
      const collectorCost = collectorCosts.reduce<number>((sum, cost) => sum + (cost ?? 0), 0);
      if (report.tokens !== null || matched.length) {
        tokens += report.tokens ?? collectorTokens;
        hasTokens = true;
      }
      if (report.cost !== null || collectorCosts.some((cost) => cost !== null)) {
        agentCost += report.cost ?? collectorCost;
        const ending = group.reduce(
          (latest, session) =>
            (session.ended_at ?? session.started_at) > latest
              ? (session.ended_at ?? session.started_at)
              : latest,
          '',
        );
        weeklyAgentCost +=
          report.cost !== null
            ? ending >= start
              ? report.cost
              : 0
            : matched.reduce(
                (sum, turn, index) => sum + (turn.at >= start ? (collectorCosts[index] ?? 0) : 0),
                0,
              );
        hasCost = true;
      }
    }
    const unmatched = itemTurns.filter(
      (turn) =>
        turn.item_id === row.item_id &&
        !claimedTurns.has(turn.key) &&
        !knownSessions.has(turn.session_id) &&
        workspace !== null &&
        turn.workspace === workspace &&
        turn.at >= row.created_at &&
        (!row.ended_at || turn.at <= row.ended_at),
    );
    let unmatchedHasCost = false;
    for (const turn of unmatched) {
      claimedTurns.add(turn.key);
      tokens += turn.fresh_input + turn.cached_input + turn.cache_write + turn.output;
      const cost = estimateCost(turn.model, turn).usd;
      if (cost !== null) {
        agentCost += cost;
        if (turn.at >= start) weeklyAgentCost += cost;
        unmatchedHasCost = true;
      }
    }
    if (unmatched.length) {
      hasTokens = true;
      hasCost ||= unmatchedHasCost;
    }
    // A host end can report cost without first binding a session. Its cost_usd also holds every
    // deleted box's cost (boxGone), another instance's included (DKT-789), so all are left out.
    if (!hasCost && row.cost_usd !== null) {
      const inferred = Math.max(
        0,
        row.cost_usd -
          allBoxes.reduce(
            (sum, box) => sum + (box.ended_at ? (box.hours ?? 0) * (box.hourly_price_usd ?? 0) : 0),
            0,
          ),
      );
      if (inferred > 1e-9) {
        agentCost = inferred;
        if ((row.ended_at ?? now) >= start) weeklyAgentCost = inferred;
        hasCost = true;
      }
    }
    result.set(row.id, {
      box_hours: hours,
      box_cost_usd: boxCost,
      agent_tokens: hasTokens ? tokens : null,
      agent_cost_usd: hasCost ? agentCost : null,
      cost_usd: boxCost === null && !hasCost ? null : (boxCost ?? 0) + agentCost,
      week_cost_usd: weeklyBoxCost + weeklyAgentCost,
    });
  }
  return result;
}

/** A complete provider list replaces the previous observation. No names survive the sweep. */
const observations = new WeakMap<Db, Map<string, { machine: string; count: number }>>();
export function reportStrays(db: Db, machine: string, provider: string, count: number) {
  const latest = observations.get(db) ?? new Map();
  latest.set(provider, { machine, count });
  observations.set(db, latest);
}

const WEEK = 168 * HOUR;
type Week = { cost: number; boxes: number };
/** Admission projects future hours. Insights count only created boxes and positive closes. */
function observedHours(row: BoxRow, monday: number, until: number) {
  if (!row.started_at && !row.ended_at) return 0;
  return weeklyHours(row, monday, until, 0);
}

function pastWeeks(db: Db, provider: string, monday: number) {
  const weeks = new Map<number, Week>();
  // Latest endings first. A long-running box can contribute to multiple active weeks.
  const rows = db.sqlite
    .prepare(
      `${OWN_BOXES} AND b.provider=? AND (b.ended_at IS NULL OR b.hours>0)
  AND coalesce(b.started_at,b.reserved_at) < ? ORDER BY b.ended_at IS NULL DESC,b.ended_at DESC`,
    )
    .iterate(provider, new Date(monday).toISOString()) as Iterable<BoxRow>;
  for (const row of rows) {
    const end = row.ended_at ? Math.min(monday, Date.parse(row.ended_at)) : monday;
    const start = Date.parse(row.started_at ?? row.reserved_at);
    let week = monday - Math.max(1, Math.floor((monday - end) / WEEK) + 1) * WEEK;
    if (weeks.size >= 8 && week < Math.min(...weeks.keys())) break;
    for (let n = 0; n < 8 && week + WEEK > start; n++, week -= WEEK) {
      const hours = observedHours(row, week, week + WEEK);
      if (!hours) continue;
      const sum = weeks.get(week) ?? { cost: 0, boxes: 0 };
      sum.cost += hours * (row.hourly_price_usd ?? 0);
      sum.boxes++;
      weeks.set(week, sum);
    }
  }
  return [...weeks]
    .sort(([a], [b]) => b - a)
    .slice(0, 8)
    .map(([, sum]) => sum);
}

export function spendInsights(db: Db, now: string, money: CloudMoney) {
  const insights = [];
  const start = weekStartUtc(now);
  const current = boxRows(db, start);
  const running = new Set(
    db.sqlite
      .prepare("SELECT id FROM dispatches WHERE state NOT IN ('ended','lost','parked','queued')")
      .pluck()
      .all() as string[],
  );
  const monday = Date.parse(start);
  const until = Date.parse(now);
  for (const { provider, cap } of money.providers) {
    let spent = 0;
    const boxes: BoxRow[] = [];
    for (const row of current) {
      if (row.provider !== provider) continue;
      const hours = observedHours(row, monday, until);
      if (!hours) continue;
      boxes.push(row);
      spent += hours * (row.hourly_price_usd ?? 0);
    }
    if (cap !== null && spent > cap + 1e-9) {
      insights.push({
        kind: 'over_budget' as const,
        provider,
        amount: Math.round((spent - cap) * 100),
        workers: boxes
          .filter((row) => !row.ended_at && running.has(row.dispatch_id) && row.hourly_price_usd)
          .map((row) => row.dispatch_id),
      });
    }
    const report = observations.get(db)?.get(provider);
    const machine = money.machines.find((m) => m.id === report?.machine && m.provider === provider);
    if (report?.count && machine)
      insights.push({
        kind: 'strays' as const,
        provider,
        machine_id: machine.id,
        count: report.count,
        hourly_cost_usd: machine.price === null ? null : machine.price * report.count,
      });
    if (spent < 1 - 1e-9) continue;
    const history = pastWeeks(db, provider, monday);
    if (history.length < 2) continue;
    const usual = median(history.map((w) => w.cost));
    if (usual <= 0 || spent + 1e-9 < 2 * usual || spent - usual + 1e-9 < 1) continue;
    insights.push({
      kind: 'unusual_week' as const,
      provider,
      this_week: Math.round(spent * 100),
      usual_week: Math.round(usual * 100),
      ratio: Math.round((10 * spent) / usual) / 10,
      boxes_this_week: boxes.length,
      usual_boxes: median(history.map((w) => w.boxes)),
    });
  }
  return insights;
}
