/** DKT-450: cloud money is box time only. Agent usage is display data. */
import { estimateCost } from '@docket/shared';
import type { Db } from '../db/client.js';

export function weekStartUtc(now: string): string {
  const week = new Date(now);
  week.setUTCDate(week.getUTCDate() - ((week.getUTCDay() + 6) % 7));
  week.setUTCHours(0, 0, 0, 0);
  return week.toISOString();
}

type BoxRow = {
  id: string;
  created_at: string;
  state: string;
  box_name: string | null;
  box_state: string | null;
  box_observed_at: string | null;
  box_hours: number | null;
  machine_id: string;
  provider: string;
  price: number | null;
  cap: number | null;
};

function boxRows(db: Db): BoxRow[] {
  return db.sqlite
    .prepare(
      `SELECT d.id,d.created_at,d.state,d.box_name,d.box_state,d.box_observed_at,
    d.box_hours,d.machine_id,json_extract(m.config_json,'$.provider') AS provider,
    m.hourly_price_usd AS price,m.weekly_cap_usd AS cap
    FROM dispatches d JOIN worker_machines m ON m.id=d.machine_id WHERE m.kind='box'`,
    )
    .all() as BoxRow[];
}

function countedThisWeek(row: BoxRow, start: string): boolean {
  return (
    row.created_at >= start ||
    row.box_state !== 'deleted' ||
    (row.box_observed_at !== null && row.box_observed_at >= start)
  );
}

function pendingHours(row: BoxRow, now: string): number {
  if (row.box_state === 'deleted' || (['ended', 'lost'].includes(row.state) && !row.box_name))
    return 0;
  if (!row.box_name || !row.box_observed_at) return 1;
  return Math.max(1, (Date.parse(now) - Date.parse(row.box_observed_at)) / 3_600_000);
}

export type CloudMoney = {
  providers: { provider: string; cap: number; spent: number; machine_id: string }[];
  machines: { id: string; provider: string; price: number }[];
  queued: string[];
  denied: string[];
};

/** Includes every box in a week, across projects and machines sharing a provider. */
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
    if (prior) prior.cap = Math.min(prior.cap, machine.cap ?? Infinity);
    else
      providers.set(machine.provider, {
        provider: machine.provider,
        cap: machine.cap ?? Infinity,
        spent: 0,
        machine_id: machine.id,
      });
  }
  for (const provider of providers.values()) if (provider.cap === Infinity) provider.cap = 0;
  const queued: BoxRow[] = [];
  for (const row of boxRows(db)) {
    if (!countedThisWeek(row, start)) continue;
    const prior = providers.get(row.provider);
    if (!prior) continue;
    prior.spent += (row.box_hours ?? 0) * (row.price ?? 0);
    if (row.state === 'queued') queued.push(row);
    else prior.spent += pendingHours(row, now) * (row.price ?? 0);
  }
  queued.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  const denied: string[] = [];
  for (const row of queued) {
    const provider = providers.get(row.provider)!;
    const price = row.price ?? Infinity;
    if (provider.spent + price > provider.cap + 1e-9) denied.push(row.id);
    else provider.spent += price;
  }
  return {
    providers: [...providers.values()],
    machines: machines.map(({ id, provider, price }) => ({
      id,
      provider,
      price: price ?? Infinity,
    })),
    queued: queued.map((row) => row.id),
    denied,
  };
}

export function cloudCapReason(
  db: Db,
  now: string,
  machineId: string,
  claiming?: string,
  snapshot?: CloudMoney,
): string | null {
  const money = snapshot ?? cloudMoney(db, now);
  const machine = money.machines.find((row) => row.id === machineId);
  if (!machine) return null;
  const provider = money.providers.find((row) => row.provider === machine.provider);
  if (!provider) return null;
  if (claiming && money.queued.includes(claiming)) {
    if (!money.denied.includes(claiming)) return null;
  } else if (provider.spent + machine.price <= provider.cap + 1e-9) return null;
  return `Weekly cloud cap reached ($${provider.cap.toFixed(2)})`;
}

type WorkerRow = {
  id: string;
  item_id: string;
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
};
type SessionRow = {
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

/** One row per dispatch. A collector turn belongs to at most one worker session. */
export function workerCosts(db: Db, now: string): Map<string, WorkerCost> {
  const start = weekStartUtc(now);
  const rows = db.sqlite
    .prepare(
      `SELECT d.id,d.item_id,d.machine_id,d.created_at,d.ended_at,d.state,
    d.box_name,d.box_state,d.box_observed_at,d.box_hours,d.cost_usd,
    m.hourly_price_usd AS price,json_extract(m.config_json,'$.provider') AS provider
    FROM dispatches d LEFT JOIN worker_machines m ON m.id=d.machine_id
    WHERE d.created_at >= ? OR d.state NOT IN ('ended','lost') OR d.box_observed_at >= ?
    ORDER BY d.created_at,d.id`,
    )
    .all(start, start) as WorkerRow[];
  if (!rows.length) return new Map();
  const oldest = rows[0]!.created_at;
  const sessions = db.sqlite
    .prepare(
      'SELECT dispatch_id,acp_session_id,mcp_session_id,started_at,ended_at,model,usage_json FROM worker_sessions WHERE started_at >= ?',
    )
    .all(oldest) as SessionRow[];
  const turns = db.sqlite
    .prepare(
      `SELECT key,item_id,session_id,at,model,fresh_input,cached_input,cache_write,
    cache_write_1h,output FROM usage_turns WHERE link='ticket' AND item_id IS NOT NULL AND at >= ?`,
    )
    .all(oldest) as TurnRow[];
  const turnsByItem = new Map<string, TurnRow[]>();
  for (const turn of turns) {
    const list = turnsByItem.get(turn.item_id) ?? [];
    list.push(turn);
    turnsByItem.set(turn.item_id, list);
  }
  const result = new Map<string, WorkerCost>();
  const sessionByDispatch = new Map<string, SessionRow[]>();
  const claimedTurns = new Set<string>();
  for (const session of sessions) {
    const list = sessionByDispatch.get(session.dispatch_id) ?? [];
    list.push(session);
    sessionByDispatch.set(session.dispatch_id, list);
  }
  for (const row of rows) {
    const itemTurns = turnsByItem.get(row.item_id) ?? [];
    const box =
      row.provider === null
        ? null
        : {
            ...row,
            machine_id: row.machine_id!,
            provider: row.provider,
            price: row.price ?? 0,
            cap: 0,
          };
    const hours = box ? (row.box_hours ?? 0) + pendingHours(box, now) : null;
    let tokens = 0;
    let agentCost = 0;
    let hasTokens = false;
    let hasCost = false;
    const ownSessions = sessionByDispatch.get(row.id) ?? [];
    const reportedAgentCost = ownSessions.reduce(
      (sum, session) => sum + (reported(session.usage_json).cost ?? 0),
      0,
    );
    const boxCost = box
      ? (row.cost_usd === null
          ? (row.box_hours ?? 0) * box.price
          : Math.max(0, row.cost_usd - reportedAgentCost)) +
        pendingHours(box, now) * box.price
      : null;
    for (const session of ownSessions) {
      const report = reported(session.usage_json);
      const matched = itemTurns.filter(
        (turn) =>
          turn.item_id === row.item_id &&
          !claimedTurns.has(turn.key) &&
          ((session.acp_session_id && turn.session_id === session.acp_session_id) ||
            (session.mcp_session_id && turn.session_id === session.mcp_session_id) ||
            (turn.at >= session.started_at && (!session.ended_at || turn.at <= session.ended_at))),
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
        hasCost = true;
      }
    }
    const unmatched = itemTurns.filter(
      (turn) =>
        turn.item_id === row.item_id &&
        !claimedTurns.has(turn.key) &&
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
        unmatchedHasCost = true;
      }
    }
    if (unmatched.length) {
      hasTokens = true;
      hasCost ||= unmatchedHasCost;
    }
    // A host end can report cost without first binding a session.
    if (!hasCost && row.cost_usd !== null) {
      const inferred = Math.max(0, row.cost_usd - (row.box_hours ?? 0) * (row.price ?? 0));
      if (inferred > 1e-9) {
        agentCost = inferred;
        hasCost = true;
      }
    }
    result.set(row.id, {
      box_hours: hours,
      box_cost_usd: boxCost,
      agent_tokens: hasTokens ? tokens : null,
      agent_cost_usd: hasCost ? agentCost : null,
      cost_usd: boxCost === null && !hasCost ? null : (boxCost ?? 0) + agentCost,
    });
  }
  return result;
}
