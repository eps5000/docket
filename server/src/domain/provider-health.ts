/**
 * DKT-530: box provider health. Failed box starts are counted per provider name,
 * across its machines; a runner heartbeat never writes this fact.
 */
import type { Db } from '../db/client.js';
import { providerName } from './worker-cost.js';
import type { Row, WriteContext } from './write.js';

const MINUTE = 60_000;
/** After any counted failure the provider gets no dispatch for this long. */
const PAUSE_MS = 10 * MINUTE;
/** A provider that is not working gets one trial dispatch this long after its last failure. */
const TRIAL_MS = 15 * MINUTE;
const FAILURE_LIMIT = 3;

export type BoxProvider = {
  provider: string;
  slots: number | null;
  /** Boxes that hold a slot, kept ones of ended dispatches included. */
  used: number;
  state: 'working' | 'paused' | 'not_working';
  message: string | null;
  /** When the pause ends, or when one trial may start. */
  until: string | null;
  /** Not working, but one dispatch may try it now. */
  trial: boolean;
  /** DKT-563: the runner's last heartbeat didn't say that it runs boxes. */
  off?: boolean;
};

type HealthRow = {
  provider: string;
  failures: number;
  message: string;
  last_failure_at: string;
};

/**
 * The trial is the start that claimed a box after the provider's last failure and has
 * neither worked nor ended. A runner that never comes back holds it until its lease ends.
 */
export const OPEN_TRIAL_SQL = `SELECT 1 FROM worker_machines m
  CROSS JOIN dispatches d ON d.machine_id=m.id AND d.start_open=1 AND d.lease_until > ?
    AND d.state IN ('starting','waiting','stalled','ending') AND docket_own_box(d.box_name, d.id)
  CROSS JOIN worker_boxes b ON b.dispatch_id=d.id AND b.reserved_at > ?
  WHERE m.kind='box' AND b.provider=? LIMIT 1`;

export const BOX_PROVIDERS_SQL = `SELECT json_extract(m.config_json,'$.provider') AS provider,
    min(m.slots) AS slots, count(d.id) AS used
  FROM worker_machines m
  LEFT JOIN dispatches d ON d.machine_id = m.id AND coalesce(d.box_state,'') <> 'deleted'
    AND (d.state NOT IN ('queued','ended','lost') OR d.box_name IS NOT NULL)
    AND docket_own_box(d.box_name, d.id)
  WHERE m.kind = 'box' GROUP BY 1`;

const RUNS_BOXES_KEY = 'worker_runner_boxes';
export const BOXES_OFF = 'Cloud boxes are not switched on yet';
/** Keeps what the header of a heartbeat says, for the planner: an older runner says nothing. */
export function keepRunsBoxes(w: WriteContext, on: boolean): void {
  const saved = w.get('settings', RUNS_BOXES_KEY);
  const before = !!saved && (JSON.parse(String(saved.value)) as { on: boolean }).on;
  if (before === on) return;
  if (saved) w.update('settings', RUNS_BOXES_KEY, { value: { on } });
  else w.insert('settings', { key: RUNS_BOXES_KEY, value: { on } });
  w.event({
    type: 'worker.updated',
    summary: on ? 'The runner can run cloud boxes' : 'The runner can no longer run cloud boxes',
    objects: [],
    data: { runs_boxes: on },
  });
}

/** Each box machine's provider, with its slots and health. Machines of one provider share the record. */
export function boxProviders(db: Db, now: string): Map<string, BoxProvider> {
  const sql = db.sqlite;
  const health = new Map(
    (sql.prepare('SELECT * FROM worker_provider_health').all() as HealthRow[]).map((row) => [
      row.provider,
      row,
    ]),
  );
  const off = !sql
    .prepare("SELECT 1 FROM settings WHERE key=? AND json_extract(value,'$.on')=1")
    .get(RUNS_BOXES_KEY);
  const facts = new Map<string, BoxProvider>();
  for (const row of sql.prepare(BOX_PROVIDERS_SQL).all() as Pick<
    BoxProvider,
    'provider' | 'slots' | 'used'
  >[]) {
    const fact: BoxProvider = {
      ...row,
      state: 'working',
      message: null,
      until: null,
      trial: false,
      off,
    };
    facts.set(row.provider, fact);
    const stored = health.get(row.provider);
    if (!stored) continue;
    const broken = stored.failures >= FAILURE_LIMIT;
    const until = Date.parse(stored.last_failure_at) + (broken ? TRIAL_MS : PAUSE_MS);
    const passed = Date.parse(now) >= until;
    if (!broken && passed) continue;
    fact.state = broken ? 'not_working' : 'paused';
    fact.message = stored.message;
    fact.until = new Date(until).toISOString();
    fact.trial =
      broken &&
      passed &&
      !sql.prepare(OPEN_TRIAL_SQL).get(now, stored.last_failure_at, row.provider);
  }
  return new Map(
    (
      sql
        .prepare(
          "SELECT id,json_extract(config_json,'$.provider') AS provider FROM worker_machines WHERE kind='box'",
        )
        .all() as { id: string; provider: string }[]
    ).map(({ id, provider }) => [id, facts.get(provider)!]),
  );
}

export const providerFull = (fact: BoxProvider) => !fact.slots || fact.used >= fact.slots;

/** Why nothing starts on this provider now, or null. */
export function providerWait(fact: BoxProvider): string | null {
  if (fact.state === 'working') return null;
  return fact.state === 'paused'
    ? `Waits for ${providerName(fact)}: ${fact.message}`
    : `${providerName(fact)} is not working: ${fact.message}`;
}

type BoxStart = { id: string; machine_id: string | null; start_open: number; box_failures: number };

/**
 * Settles a start once: it worked, it failed, or it ended without saying either.
 * Returns the dispatch columns to write with the caller's own update. Only a box
 * counts for its provider; another machine only continues a box ticket's tries.
 */
export function settleBoxStart(
  w: WriteContext,
  row: BoxStart,
  result: 'worked' | 'failed' | 'other',
  reason = '',
): Row {
  if (!row.start_open) return {};
  if (result === 'other') return { start_open: false };
  // The provider of the box as it was reserved, whatever its machine says now.
  const box = w.db.sqlite
    .prepare(
      `SELECT b.provider FROM worker_boxes b JOIN worker_machines m ON m.id=? AND m.kind='box'
       WHERE b.dispatch_id=? ORDER BY b.generation DESC LIMIT 1`,
    )
    .get(row.machine_id, row.id) as { provider: string } | undefined;
  const stored = box && (w.get('worker_provider_health', box.provider) as HealthRow | undefined);
  if (result === 'worked') {
    // The pause after a refusal outlasts a success elsewhere; only the count ends.
    if (stored?.failures) w.update('worker_provider_health', stored.provider, { failures: 0 });
    return { start_open: false, box_failures: 0, failed_machine_id: null };
  }
  if (box) {
    const next = {
      failures: (stored?.failures ?? 0) + 1,
      message: reason,
      last_failure_at: w.now,
    };
    if (stored) w.update('worker_provider_health', box.provider, next);
    else w.insert('worker_provider_health', { provider: box.provider, ...next });
  } else if (!row.box_failures) return { start_open: false };
  return {
    start_open: false,
    box_failures: row.box_failures + 1,
    failed_machine_id: row.machine_id,
  };
}

/** The owner changed a machine of this provider: start afresh. */
export function clearProviderHealth(w: WriteContext, provider: unknown): void {
  if (typeof provider === 'string' && w.get('worker_provider_health', provider))
    w.remove('worker_provider_health', provider);
}
