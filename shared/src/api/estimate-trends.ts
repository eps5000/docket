/** DKT-370: source-aware estimates and delivery trends (BUILD_SPEC §5.71). */
import { z } from 'zod';
export { efficiencyWords } from '../notices/wording.js';
import { projectKey } from '../mcp/common.js';
import { input, jsonResponse, noInput } from './common.js';
import { json, route } from './route.js';
import { estimateHoursSchema } from '../mcp/types.js';
import { ticketActualsSchema } from './estimates.js';

/** Full UTC weeks, relative change, and minimum usable tickets per comparison cohort. */
export const TREND_RULE = {
  max_window_weeks: 26,
  recent_weeks: 2,
  before_weeks: 4,
  change_fraction: 0.25,
  minimum_tickets: 5,
  baseline_start: '2026-12-09T00:00:00.000Z',
  baseline_end: '2026-12-11T00:00:00.000Z',
} as const;

const source = z.enum(['available', 'partial', 'unavailable']);
const excluded = z.object({ reason: z.string(), count: z.number().int().nonnegative() });
const measureBase = { source, count: z.number().int().nonnegative(), excluded: z.array(excluded) };
export const trendNumberMeasureSchema = z.object({
  ...measureBase,
  p50: z.number().nullable(),
  p90: z.number().nullable(),
  sum: z.number().nullable(),
});
export const trendShareMeasureSchema = z.object({
  ...measureBase,
  share: z.number().min(0).max(1).nullable(),
});
export const trendMeasuresSchema = z.object({
  ticket_time: trendNumberMeasureSchema,
  time_to_land: trendNumberMeasureSchema,
  build: trendNumberMeasureSchema,
  review: trendNumberMeasureSchema,
  land: trendNumberMeasureSchema,
  review_rounds: trendNumberMeasureSchema,
  dequeues: trendNumberMeasureSchema,
  cost_per_ticket: trendNumberMeasureSchema,
  actual_over_estimate: trendNumberMeasureSchema,
  on_estimate: trendShareMeasureSchema,
  bigger_than_intended: trendShareMeasureSchema,
});
export type TrendMeasures = z.infer<typeof trendMeasuresSchema>;

const aggregate = z.object({
  project: z.union([projectKey, z.literal('all')]),
  tickets: z.number().int().nonnegative(),
  ticket_ids: z.array(z.string()),
  source,
  /** Tickets missing at least one measure; a ticket may have several reasons. */
  excluded_count: z.number().int().nonnegative(),
  excluded: z.array(excluded),
  measures: trendMeasuresSchema,
});
export const trendWeekSchema = aggregate.extend({ week: z.string() });
export const trendEpicSchema = aggregate.extend({
  epic_id: z.string(),
  epic_title: z.string(),
  build_hours: z.number().nullable(),
  build_source: source,
  build_reason: z.string().nullable(),
  planned_tickets: z.number().int().nonnegative(),
  midflight_tickets: z.number().int().nonnegative(),
  unknown_join_count: z.number().int().nonnegative(),
  join_source: source,
  estimate_total_hours: z.number().nullable(),
  estimate_source: source,
  estimate_excluded: z.array(excluded),
  actual_total_hours: z.number().nullable(),
  actual_source: source,
  actual_excluded: z.array(excluded),
  cost_usd: z.number().nullable(),
  cost_source: source,
  cost_excluded: z.array(excluded),
});

const verdictMeasure = z.object({
  recent: z.number().nullable(),
  before: z.number().nullable(),
  baseline: z.number().nullable(),
  recent_count: z.number().int().nonnegative(),
  before_count: z.number().int().nonnegative(),
  change_fraction: z.number().nullable(),
  verdict: z.enum(['slower', 'steady', 'faster', 'not_enough_data']),
  label: z.string(),
});
export const trendVerdictSchema = z.object({
  project: z.union([projectKey, z.literal('all')]),
  recent_start: z.string(),
  before_start: z.string(),
  end: z.string(),
  measures: z.object({
    ticket_time: verdictMeasure,
    time_to_land: verdictMeasure,
    review_rounds: verdictMeasure,
    cost_per_ticket: verdictMeasure,
    estimate_accuracy: verdictMeasure,
  }),
});

export const estimateTrendsQuery = input({
  project: z.union([projectKey, z.literal('all')]).optional(),
  start: z.iso.datetime(),
  end: z.iso.datetime(),
});
const reading = z.number().nonnegative().nullable();
const efficiency = z.object({
  project: projectKey,
  verdict: z.enum(['better', 'same', 'worse', 'insufficient']),
  change: z.number().nullable(),
  weeks: z.array(
    z.object({
      week: z.string(),
      finished: z.number().int().nonnegative(),
      tokens: reading,
      usd: reading,
      steps: reading,
      context: reading,
      outside: reading,
    }),
  ),
});
export type UsageEfficiency = z.infer<typeof efficiency>;
export const estimateTrendsResponse = jsonResponse({
  efficiency: z.array(efficiency).optional(),
  project: z.union([projectKey, z.literal('all')]).nullable(),
  start: z.string(),
  end: z.string(),
  generated_at: z.string(),
  weeks: z.array(trendWeekSchema),
  projects: z.array(aggregate),
  epics: z.array(trendEpicSchema),
  /** Selected-window tickets behind the week and epic IDs. */
  ticket_rows: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      project: projectKey,
      epic_id: z.string().nullable(),
      done_at: z.string(),
      estimate: estimateHoursSchema.nullable(),
      actuals: ticketActualsSchema,
    }),
  ),
  /** Named Dec 9/10 DKT cohort, independent of the report window. */
  baseline: z.array(aggregate),
  verdicts: z.array(trendVerdictSchema),
});
export type EstimateTrendsResponse = z.infer<typeof estimateTrendsResponse>;

export const estimateTrendsRoutes = {
  'estimateTrends.get': route({
    method: 'GET',
    path: '/api/reports/estimates',
    group: 'read',
    params: noInput,
    query: estimateTrendsQuery,
    body: null,
    response: json(estimateTrendsResponse),
  }),
} as const;
