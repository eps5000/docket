import { QUARTER_MS } from '../usage-slots.js';

export type Quarter = {
  slots: readonly {
    session_id: string;
    responses: number;
    confident_tokens: number;
    ambiguous_tokens: number;
    ambiguous_responses?: number;
  }[];
  limits: ReadonlyMap<string, { percent: number; reset: number }>;
};
export type Window = {
  tokens: number;
  responses: number;
  totals: Map<string, number>;
  limits: Map<string, number | null>;
};
export type Sample =
  | { status: 'unavailable' }
  | { status: 'learning'; workingHours: number }
  | {
      status: 'ready';
      workingHours: number;
      tokens: number;
      typical: number;
      busy: number;
      p99: number;
      sessions: string[];
      limits: Map<string, { rise: number; busy: number } | null>;
      unexpected?: boolean;
    };

// Spec v2 line 134 and DKT-584 decision note 259507. DST follows the owner.
export const OWNER_ZONE = 'America/Chicago';
const hour = 4 * QUARTER_MS;
export const rule = {
  quarter: QUARTER_MS,
  span: 3 * hour,
  join: 12 * hour,
  lookback: 14 * 24 * hour,
  minTurns: 10,
  minHours: 48,
  high: 1.5,
  normal: 1.2,
  daily: 2,
  busy: 0.9,
  session: 0.99,
} as const;

// Keys are UTC quarter starts in milliseconds. An explicitly covered idle
// quarter has an empty slots list. Absent quarters have unknown coverage.
export function measure(data: ReadonlyMap<number, Quarter>, at: number): Window | null {
  if (at % rule.quarter !== 0) return null;
  const totals = new Map<string, number>();
  const limits = new Map<string, number | null>();
  let tokens = 0,
    responses = 0;
  const start = at - rule.span;
  const before = data.get(start - rule.quarter)?.limits;
  for (const key of before?.keys() ?? []) limits.set(key, null);
  for (let t = start; t < at; t += rule.quarter) {
    const quarter = data.get(t);
    if (!quarter) return null;
    for (const slot of quarter.slots) {
      if (
        slot.ambiguous_tokens !== 0 ||
        (slot.ambiguous_responses ?? 0) !== 0 ||
        !Number.isSafeInteger(slot.confident_tokens) ||
        slot.confident_tokens < 0 ||
        !Number.isSafeInteger(slot.responses) ||
        slot.responses < 0
      )
        return null;
      tokens += slot.confident_tokens;
      responses += slot.responses;
      totals.set(slot.session_id, (totals.get(slot.session_id) ?? 0) + slot.confident_tokens);
    }
    for (const key of quarter.limits.keys()) limits.set(key, null);
  }
  // The key identifies provider, account ordinal and window length. Never
  // interpolate a missing reading or compare across a reset.
  for (const key of limits.keys()) {
    const first = before?.get(key);
    if (!first || !(first.reset > at) || !(first.percent >= 0 && first.percent <= 100)) continue;
    let previous = first.percent;
    for (let t = start; t < at; t += rule.quarter) {
      const point = data.get(t)?.limits.get(key);
      if (
        !point ||
        point.reset !== first.reset ||
        !(point.percent >= previous && point.percent <= 100)
      )
        break;
      previous = point.percent;
      if (t === at - rule.quarter) limits.set(key, previous - first.percent);
    }
  }
  return { tokens, responses, totals, limits };
}

function percentile(values: number[], p: number) {
  values.sort((a, b) => a - b);
  return values[Math.floor((values.length - 1) * p)]!;
}

// History ends before the current window. Adjacent history samples overlap
// by two hours, matching the approved hourly sampling convention.
export function compare(read: (at: number) => Window | null, at: number): Sample {
  const current = read(at);
  if (!current) return { status: 'unavailable' };
  const history: Window[] = [];
  for (let t = at - rule.span; t > at - rule.lookback; t -= hour) {
    const prior = read(t);
    if (prior && prior.responses >= rule.minTurns) history.push(prior);
  }
  const workingHours = history.length;
  if (workingHours < rule.minHours) return { status: 'learning', workingHours };
  const amounts = history.map((w) => w.tokens);
  const busy = percentile(amounts, rule.busy);
  const typical = amounts[Math.floor(amounts.length / 2)]!;
  const values = history.flatMap((w) => Array.from(w.totals.values()));
  if (!values.length) return { status: 'unavailable' };
  const p99 = percentile(values, rule.session);
  const sessions = Array.from(current.totals)
    .filter(([, n]) => n > rule.high * p99)
    .map(([id]) => id)
    .sort();
  const limits = new Map<string, { rise: number; busy: number } | null>();
  const keys = new Set([
    ...current.limits.keys(),
    ...history.flatMap((w) => Array.from(w.limits.keys())),
  ]);
  for (const key of keys) {
    const rise = current.limits.get(key);
    const prior = history.map((w) => w.limits.get(key)).filter((v): v is number => v != null);
    limits.set(
      key,
      rise != null && prior.length ? { rise, busy: percentile(prior, rule.busy) } : null,
    );
  }
  return {
    status: 'ready',
    workingHours,
    tokens: current.tokens,
    typical,
    busy,
    p99,
    sessions,
    limits,
  };
}
