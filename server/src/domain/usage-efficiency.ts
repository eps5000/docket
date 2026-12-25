import {
  estimateCost,
  LONG_CONTEXT_THRESHOLDS,
  TREND_RULE,
  type UsageEfficiency,
} from '@docket/shared';
import type { Db } from '../db/client.js';
import { usageGaps } from './notices/service.js';
import { OWNER_ZONE } from './notices/rule.js';
import { readUsageSlots, HISTORY_KEY } from './usage-slots.js';

const calendar = new Intl.DateTimeFormat('en-CA', {
  timeZone: OWNER_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: OWNER_ZONE,
  hour: '2-digit',
  hourCycle: 'h23',
});
const {
  recent_weeks: recent,
  before_weeks: before,
  minimum_tickets: minimum,
  change_fraction: threshold,
} = TREND_RULE;

// At UTC noon Chicago is on the same date. Resolve each Monday separately
// so the two endpoints of a DST week can have different offsets.
function boundaries(now: string) {
  const date = new Date(calendar.format(new Date(now)) + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return Array.from({ length: recent + before + 1 }, () => {
    const week = date.toISOString().slice(0, 10);
    const at = new Date(date.getTime() - Number(clock.format(date)) * 3600000).toISOString();
    date.setUTCDate(date.getUTCDate() - 7);
    return { week, at };
  });
}
type PriceGroup = {
  project_key: string;
  model: string | null;
  tier: number;
  responses: number;
  fresh_input: number;
  cached_input: number;
  cache_write: number;
  cache_write_1h: number;
  output: number;
};
type Total = {
  finished: number;
  tokens: number;
  responses: number;
  outside: number;
  missing: boolean;
  priced: number;
  pricedResponses: number;
  usd: number | null;
};
function empty(): Total {
  return {
    finished: 0,
    tokens: 0,
    responses: 0,
    outside: 0,
    missing: false,
    priced: 0,
    pricedResponses: 0,
    usd: 0,
  };
}

function compare(rows: Total[]): Pick<UsageEfficiency, 'change' | 'verdict'> {
  const cohort = (group: Total[]) => {
    const n = group.reduce((sum, w) => sum + w.finished, 0);
    return n < minimum || group.some((w) => w.missing || !w.responses)
      ? null
      : { tokens: group.reduce((sum, w) => sum + w.tokens, 0), n };
  };
  const a = cohort(rows.slice(0, recent)),
    b = cohort(rows.slice(recent));
  if (a === null || b === null) return { change: null, verdict: 'insufficient' };
  if (!b.tokens && a.tokens) return { change: null, verdict: 'worse' };
  // Compare ratios before division to preserve exact threshold ties.
  const base = b.tokens * a.n;
  const change = base ? (a.tokens * b.n - base) / base : 0;
  return {
    change,
    verdict: change >= threshold ? 'worse' : change <= -threshold ? 'better' : 'same',
  };
}

export function usageEfficiency(db: Db, now: string, project: string | null): UsageEfficiency[] {
  const sql = db.sqlite;
  const bounds = boundaries(now);
  const byProject = new Map<string, Total[]>();
  function totals(key: string) {
    let rows = byProject.get(key);
    if (!rows) {
      rows = bounds.slice(1).map(empty);
      byProject.set(key, rows);
    }
    return rows;
  }
  if (project) totals(project);
  const finished = sql.prepare(`SELECT project_key,count(*) n FROM items
 WHERE type IN ('Implementation','Bug') AND status='done' AND closed_at>=? AND closed_at<?
 AND (? IS NULL OR project_key=?) GROUP BY project_key`);
  // Same per-prompt tiers as usage.ts. Integer sums and a fixed fold order
  // make the serialized dollar estimate independent of upload order.
  const [low, high] = LONG_CONTEXT_THRESHOLDS;
  const prices = sql.prepare(`SELECT project_key,model,
 CASE WHEN fresh_input+cached_input+cache_write>${high} THEN ${high + 1}
 WHEN fresh_input+cached_input+cache_write>${low} THEN ${low + 1} ELSE 0 END tier,
 count(*) responses,sum(fresh_input) fresh_input,sum(cached_input) cached_input,
 sum(cache_write) cache_write,sum(cache_write_1h) cache_write_1h,sum(output) output
 FROM usage_turns WHERE at>=? AND at<? AND (? IS NULL OR project_key=?)
 GROUP BY project_key,model,tier ORDER BY project_key,model,tier`);
  const setting = sql.prepare('SELECT value FROM settings WHERE key=?').pluck();
  function readSetting<T>(key: string): T | undefined {
    const value = setting.get(key);
    return value ? JSON.parse(String(value)) : undefined;
  }
  const source = sql
    .prepare("SELECT updated_at FROM settings WHERE key='usage_source'")
    .pluck()
    .get() as string;
  const gaps = usageGaps(
    readSetting('usage_notice_progress') ?? { gaps: [] },
    readSetting('usage_helper_seen_at'),
    readSetting('usage_helper_pass'),
    source,
    now,
  );
  const history = setting.get(HISTORY_KEY);
  const rebuilding =
    history !== undefined && !(JSON.parse(String(history)) as { done?: boolean }).done;
  for (const [i, { at: from }] of bounds.slice(1).entries()) {
    const to = bounds[i]!.at;
    for (const row of finished.all(from, to, project, project) as {
      project_key: string;
      n: number;
    }[])
      totals(row.project_key)[i]!.finished = row.n;
    if (rebuilding || gaps.some((g) => g.start < to && (!g.end || g.end > from))) continue;
    const slots = readUsageSlots(db, from, to);
    if (!slots.length) continue;
    for (const s of slots) {
      if (project && s.project_key !== project) continue;
      const w = totals(s.project_key)[i]!;
      w.missing ||= !!(s.ambiguous_responses || s.ambiguous_tokens);
      w.tokens += s.confident_tokens;
      w.responses += s.responses;
      if (!s.item_id) w.outside += s.confident_tokens;
    }
    for (const row of prices.all(from, to, project, project) as PriceGroup[]) {
      const w = totals(row.project_key)[i]!;
      const cost = estimateCost(row.model, row, row.tier);
      w.priced += row.fresh_input + row.cached_input + row.cache_write + row.output;
      w.pricedResponses += row.responses;
      if (cost.unpriced_tokens || cost.usd === null) w.usd = null;
      else if (w.usd !== null) w.usd += cost.usd;
    }
  }
  return [...byProject.keys()].sort().map((key) => {
    const rows = totals(key);
    return {
      project: key,
      ...compare(rows),
      weeks: rows.map((w, i) => {
        const known = !w.missing && w.responses > 0;
        const perTicket = known && w.finished > 0;
        return {
          week: bounds[i + 1]!.week,
          finished: w.finished,
          tokens: perTicket ? w.tokens / w.finished : null,
          usd:
            perTicket &&
            w.usd !== null &&
            w.priced === w.tokens &&
            w.pricedResponses === w.responses
              ? w.usd / w.finished
              : null,
          steps: perTicket ? w.responses / w.finished : null,
          context: known ? w.tokens / w.responses : null,
          outside: known && w.tokens ? w.outside / w.tokens : null,
        };
      }),
    };
  });
}
