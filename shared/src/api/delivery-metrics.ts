/** Selected UTC delivery window. Source sections can be extended without changing existing totals. */
import { z } from 'zod';
import { projectKey } from '../mcp/common.js';
import { input, jsonResponse, noInput } from './common.js';
import { json, route } from './route.js';
import { usageTokensSchema } from './usage.js';

const nonnegative = z.number().nonnegative();
const duration = z.object({
  count: nonnegative,
  p50_ms: nonnegative.nullable(),
  p90_ms: nonnegative.nullable(),
});
const source = z.object({
  state: z.enum(['available', 'partial', 'unavailable']),
  as_of: z.string().nullable(),
  reason: z.string().nullable(),
});

export const deliveryQuery = input({
  project: projectKey,
  start: z.iso.datetime(),
  end: z.iso.datetime(),
});

export const deliveryResponse = jsonResponse({
  project: projectKey,
  start: z.string(),
  end: z.string(),
  generated_at: z.string(),
  effective_end: z.string(),
  tickets: z.object({
    source,
    completed: duration,
    open_count: nonnegative,
    canceled_count: nonnegative,
    canceled: z.array(
      z.object({
        item_id: z.string(),
        title: z.string(),
        ready_at: z.string(),
        ready_seq: nonnegative,
        canceled_at: z.string(),
        canceled_seq: nonnegative,
      }),
    ),
    missing_start_count: nonnegative,
    attempts: z.array(
      z.object({
        item_id: z.string(),
        title: z.string(),
        ready_at: z.string(),
        ready_seq: nonnegative,
        done_at: z.string().nullable(),
        done_seq: nonnegative.nullable(),
        duration_ms: nonnegative.nullable(),
        clock_skew: z.boolean(),
      }),
    ),
  }),
  activity: z.object({
    source,
    eligible_ms: nonnegative,
    observed_ms: nonnegative,
    declared_wait_ms: nonnegative,
    unknown_ms: nonnegative,
    attempts_without_events: nonnegative,
    intervals: z.array(
      z.object({
        item_id: z.string(),
        from: z.string(),
        to: z.string(),
        observed_ms: nonnegative,
        declared_wait_ms: nonnegative,
        unknown_ms: nonnegative,
        conflict_ms: nonnegative,
        evidence_seq: z.array(nonnegative),
      }),
    ),
  }),
  usage: z.object({
    source,
    collector: z.enum(['off', 'incomplete', 'zero_turn', 'complete']),
    backlog_files: nonnegative.nullable(),
    turns: nonnegative,
    tokens: usageTokensSchema.nullable(),
    linked: z.object({ turns: nonnegative, tokens: usageTokensSchema }),
    overhead: z.object({ turns: nonnegative, tokens: usageTokensSchema }),
    unlinked: z.object({ turns: nonnegative, tokens: usageTokensSchema }),
    linked_sample_count: nonnegative,
    record_count: nonnegative,
    records_truncated: z.boolean(),
    records: z.array(
      z.object({
        key: z.string(),
        item_id: z.string().nullable(),
        link: z.enum(['ticket', 'overhead', 'unlinked']),
        at: z.string(),
        tokens: usageTokensSchema,
      }),
    ),
  }),
  pr: z.object({
    source,
    merged: duration,
    open_count: nonnegative,
    closed_unmerged_count: nonnegative,
    missing_head_count: nonnegative,
    clock_skew_count: nonnegative,
    record_count: nonnegative,
    records_truncated: z.boolean(),
    records: z.array(
      z.object({
        repo: z.string(),
        number: nonnegative,
        head_sha: z.string().nullable(),
        state: z.enum(['open', 'closed', 'merged']),
        censored: z.boolean(),
        opened_at: z.string(),
        merged_at: z.string().nullable(),
        duration_ms: nonnegative.nullable(),
        clock_skew: z.boolean(),
        ticket_ids: z.array(z.string()),
        missing: z.string().nullable(),
      }),
    ),
  }),
  ci: z.object({
    source,
    total_attempts: nonnegative,
    pending_count: nonnegative,
    superseded_count: nonnegative,
    incomplete_job_count: nonnegative,
    skipped_canceled_count: nonnegative,
    retry_count: nonnegative,
    missing_source_count: nonnegative,
    missing_sources: z.array(
      z.object({
        repo: z.string(),
        number: nonnegative,
        ticket_ids: z.array(z.string()),
        reason: z.string(),
      }),
    ),
    clock_skew_count: nonnegative,
    failures: z.object({ failed: nonnegative, total: nonnegative }),
    queue: duration,
    execution: duration,
    wall: duration,
    record_count: nonnegative,
    records_truncated: z.boolean(),
    records: z.array(
      z.object({
        repo: z.string(),
        number: nonnegative,
        head_sha: z.string(),
        phase: z.enum(['pr_head', 'main']),
        run_id: nonnegative,
        attempt: nonnegative,
        outcome: z.enum(['pending', 'passed', 'failed', 'skipped', 'canceled', 'superseded']),
        observed_at: z.string(),
        superseded_at: z.string().nullable(),
        jobs_observed_at: z.string().nullable(),
        created_at: z.string().nullable(),
        terminal_at: z.string().nullable(),
        first_job_started_at: z.string().nullable(),
        last_job_completed_at: z.string().nullable(),
        queue_ms: nonnegative.nullable(),
        execution_ms: nonnegative.nullable(),
        wall_ms: nonnegative.nullable(),
        clock_skew: z.boolean(),
        ticket_ids: z.array(z.string()),
        missing: z.string().nullable(),
      }),
    ),
  }),
});
export type DeliveryResponse = z.infer<typeof deliveryResponse>;

export const deliveryRoutes = {
  'delivery.get': route({
    method: 'GET',
    path: '/api/reports/delivery',
    group: 'read',
    params: noInput,
    query: deliveryQuery,
    body: null,
    response: json(deliveryResponse),
  }),
} as const;
