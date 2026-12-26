/** DKT-539 notice reads and owner actions. No agent tool or Needs you field. */
import { z } from 'zod';
import {
  NOTICE_CHECKS,
  NOTICE_KINDS,
  NOTICE_REASONS,
  NOTICE_ROLES,
  NOTICE_STATES,
} from '../notices/index.js';
import {
  expectedVersion,
  input,
  jsonResponse,
  noInput,
  ownerMutationOutput,
  queryInt,
  scopeSchema,
} from './common.js';
import { json, route } from './route.js';

export {
  NOTICE_CHECKS,
  NOTICE_KINDS,
  NOTICE_REASONS,
  NOTICE_ROLES,
  NOTICE_STATES,
  OVERVIEW_STATES,
  NOTICE_KIND_WORDS,
  NOTICE_ACTION_WORDS,
  NOTICE_PAGE,
  INVESTIGATION_WORDS,
  noticeWords,
  triageWords,
  healthWords,
  overviewNoticeWords,
  overviewHealthWords,
} from '../notices/index.js';
export type {
  NoticeCheck,
  NoticeKind,
  NoticeReason,
  NoticeRole,
  NoticeState,
  NoticeWordsInput,
  HealthState,
  OverviewState,
} from '../notices/index.js';

export const noticeCheckSchema = z.enum(NOTICE_CHECKS);
export const noticeKindSchema = z.enum(NOTICE_KINDS);
export const noticeReasonSchema = z.enum(NOTICE_REASONS);
export const noticeRoleSchema = z.enum(NOTICE_ROLES);
export const noticeStateSchema = z.enum(NOTICE_STATES);

const provider = z.enum(['codex', 'claude-code']);
const timestamp = z.string().datetime();
const number = z.number().finite().nonnegative().optional();
const noticeNumbers = z.object({
  pending: z.union([z.literal(0), z.literal(1)]).optional(),
  amount: number,
  tickets: number,
  usual_tickets: number,
  share: number,
  context_tokens: number,
  prior_at: timestamp.optional(),
  prior_amount: number,
  ticket: number,
  agent_used: number,
  agent_limit: number,
  provider: provider.optional(),
  window_minutes: number,
  rise: number,
  usual: number,
  percent: number,
  reset_at: timestamp.optional(),
  parts: z.object({ sessions: z.number(), steps: z.number(), context: z.number() }).optional(),
});
const healthSchema = z.object({
  state: z.enum(['ok', 'run', 'learn', 'miss', 'part', 'off', 'unknown']),
  checked_at: timestamp.nullable(),
  attempted_at: timestamp.nullable(),
  seen: number,
  provider: provider.optional(),
});
export type NoticeHealth = z.infer<typeof healthSchema>;
export type NoticeNumbers = z.infer<typeof noticeNumbers>;
export const noticeRecordSchema = z.object({
  numbers: noticeNumbers.optional(),
  id: z.string(),
  version: z.number().int().nonnegative(),
  check: noticeCheckSchema,
  kind: noticeKindSchema,
  state: noticeStateSchema,
  reason: noticeReasonSchema,
  role: noticeRoleSchema.nullable(),
  subject: z.string(),
  started_at: z.string(),
  last_seen_at: z.string(),
  ended_at: z.string().nullable(),
  observed_at: z.string(),
  bug_id: z.string().nullable(),
  investigation: z
    .object({
      status: z.enum([
        'pending',
        'running',
        'done',
        'stopped',
        'lost',
        'never_started',
        'failed',
        'unavailable',
      ]),
      answer: z.enum([...NOTICE_REASONS, 'empty', 'unavailable']).nullable(),
      used: z.number().int().nonnegative().nullable(),
      limit: z.number().int().positive(),
    })
    .optional(),
  investigation_state: z.enum(['not_needed', 'pending', 'running', 'done', 'failed']).optional(),
  acknowledged_by: z.string().nullable(),
  acknowledged_at: z.string().nullable(),
  useful: z.boolean().nullable(),
});
export type NoticeRecord = z.infer<typeof noticeRecordSchema>;

export const noticeParams = input({ id: z.string().trim().min(1) });
export const noticesListQuery = input({
  bug_id: z.string().min(1).optional(),
  scope: scopeSchema,
  cursor: z.string().optional(),
  limit: queryInt(1, 100).default(50),
});
export const noticesListResponse = jsonResponse({
  notices: z.array(noticeRecordSchema),
  health: healthSchema.optional(),
  next_cursor: z.string().nullable(),
});
const value = z.number().finite().nonnegative();
const point = z.tuple([value, value.nullable(), value.nullable()]);
const comparison = z.tuple([value, value, value.nullable(), value.nullable()]);
const detailSchema = z.object({
  at: value.optional(),
  usage: z.array(point),
  marks: z.array(value).optional(),
  current: comparison.optional(),
  typical: comparison.optional(),
  leaders: z.array(z.tuple([z.string(), value, value.nullable()])).optional(),
  limits: z
    .array(
      z.object({
        provider,
        account: value,
        minutes: value,
        series: z.array(point),
        rise: value.nullable(),
        busy: value.nullable(),
        reset: value.nullable(),
        full: value.nullable(),
      }),
    )
    .optional(),
  session: z
    .object({
      series: z.array(point),
      tokens: value.nullable(),
      steps: value.nullable(),
      p99: value.nullable(),
      checks: z.array(z.tuple([value, z.boolean()])).optional(),
    })
    .optional(),
  earlier: z.array(point).optional(),
});
export type NoticeEvidence = z.infer<typeof detailSchema>;
export const noticeReadResponse = jsonResponse({
  notice: noticeRecordSchema.extend({ detail: detailSchema.optional() }),
});

export const noticeMutationBody = input({
  expected_version: expectedVersion,
  idempotency_key: z.string().optional(),
});
export const noticeUsefulBody = input({
  expected_version: expectedVersion,
  useful: z.boolean(),
  idempotency_key: z.string().optional(),
});
export const noticeMutationResponse = ownerMutationOutput({ notice: noticeRecordSchema });

export const noticesRoutes = {
  'notices.list': route({
    method: 'GET',
    path: '/api/notices',
    group: 'notices',
    params: noInput,
    query: noticesListQuery,
    body: null,
    response: json(noticesListResponse),
  }),
  'notices.read': route({
    method: 'GET',
    path: '/api/notices/:id',
    group: 'notices',
    params: noticeParams,
    query: input({ detail: z.literal('history').optional() }),
    body: null,
    response: json(noticeReadResponse),
  }),
  'notices.acknowledge': route({
    method: 'POST',
    path: '/api/notices/:id/acknowledge',
    group: 'notices',
    params: noticeParams,
    query: noInput,
    body: noticeMutationBody,
    response: json(noticeMutationResponse),
    undoable: true,
  }),
  'notices.undo': route({
    method: 'POST',
    path: '/api/notices/:id/undo',
    group: 'notices',
    params: noticeParams,
    query: noInput,
    body: noticeMutationBody,
    response: json(noticeMutationResponse),
  }),
  'notices.useful': route({
    method: 'POST',
    path: '/api/notices/:id/useful',
    group: 'notices',
    params: noticeParams,
    query: noInput,
    body: noticeUsefulBody,
    response: json(noticeMutationResponse),
  }),
} as const;
