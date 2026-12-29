/**
 * Token use per ticket and epic (owner decision 48; B63; BUILD_SPEC §5.34;
 * UI_SPEC §6.1c). Tokens are measured from the agents' local session logs by the
 * optional `usage` collector in `tools/docket-sync`. Dollars are an
 * API-equivalent estimate (`usage-prices.ts`). Off by default, and when it's off
 * every read says `enabled: false` and the UI shows nothing.
 *
 * The sync body is strict: usage records keep only numbers, model, session ID,
 * time and known working folder. Optional anonymous totals and session counts
 * below cannot carry conversation text or an unknown folder.
 * Shared contract file (tasks.md, Slice rules).
 */
import { NOTICE_ROLES } from '../notices/index.js';
import { z } from 'zod';
import { itemId, projectKey } from '../mcp/common.js';
import { statusSchema } from '../mcp/types.js';
import { isCalendarDay } from './brief.js';
import { input, jsonResponse, noInput, ownerMutationOutput, scopeSchema } from './common.js';
import { overviewWindowSchema } from './overview.js';
import { json, route } from './route.js';

export const USAGE_CLIENTS = ['claude-code', 'codex'] as const;
export type UsageClient = (typeof USAGE_CLIENTS)[number];

/** How a turn was attributed. Nothing is guessed: what can't be matched is `unlinked`. */
export const USAGE_LINKS = ['ticket', 'overhead', 'unlinked'] as const;
export type UsageLink = (typeof USAGE_LINKS)[number];

/** The most records one sync call may carry. */
export const USAGE_SYNC_MAX_RECORDS = 500;
/** The most coordinator folders the owner can register. */
export const USAGE_MAX_FOLDERS = 50;
/** The longest working folder path Docket stores. */
export const USAGE_MAX_PATH = 500;
/** How often the collector runs. */
export const USAGE_INTERVAL_MS = 5 * 60_000;
/** The helper counts as not running after this long without a finished pass. */
export const USAGE_HELPER_STALE_MS = 20 * 60_000;
/** Rows in the top-ticket and session lists; `count` is always the whole number. */
export const USAGE_TOP_ROWS = 5;
export const USAGE_SESSION_ROWS = 12;

/**
 * One form for a working folder on any OS: forward slashes, no trailing slash,
 * and lower case for a Windows drive path, whose case doesn't matter. The
 * collector keeps an identical copy (it runs with no dependencies), and a test
 * holds the two together.
 */
export function normalizeWorkspace(path: string): string {
  let out = path
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/');
  if (out.length > 1) out = out.replace(/\/+$/, '');
  if (/^[A-Za-z]:(\/|$)/.test(out)) out = out.toLowerCase();
  return out;
}

const count = z.number().int().nonnegative();

/** The four kinds, kept apart: most tokens are usually cheap cache reads. */
export const usageTokensSchema = z.object({
  fresh_input: count,
  cached_input: count,
  cache_write: count,
  output: count,
});
export type UsageTokens = z.infer<typeof usageTokensSchema>;

export const usageCostSchema = z.object({
  /** API-equivalent estimate in US dollars; null when nothing could be priced. */
  usd: z.number().nonnegative().nullable(),
  /** Tokens with no sourced price. The estimate leaves them out. */
  unpriced_tokens: count,
  /** Models with no sourced price; a null model is shown as "unknown model". */
  unpriced_models: z.array(z.string()),
});
export type UsageCost = z.infer<typeof usageCostSchema>;

export const usageBucketSchema = z.object({
  tokens: usageTokensSchema,
  cost: usageCostSchema,
  turns: count,
  sessions: count,
});
export type UsageBucket = z.infer<typeof usageBucketSchema>;

export const usageModelRowSchema = z.object({
  model: z.string().nullable(),
  tokens: usageTokensSchema,
  cost: usageCostSchema,
  turns: count,
});
export type UsageModelRow = z.infer<typeof usageModelRowSchema>;

export const usageTicketRowSchema = z.object({
  id: z.string(),
  title: z.string(),
  project: z.string(),
  status: statusSchema,
  tokens: usageTokensSchema,
  cost: usageCostSchema,
});
export type UsageTicketRow = z.infer<typeof usageTicketRowSchema>;

export const usageSessionRowSchema = z.object({
  session_id: z.string(),
  client: z.enum(USAGE_CLIENTS),
  first_at: z.string(),
  last_at: z.string(),
  turns: count,
  models: z.array(z.string()),
  tokens: usageTokensSchema,
  cost: usageCostSchema,
});
export type UsageSessionRow = z.infer<typeof usageSessionRowSchema>;

/** `off`, on with no recent check-in from the helper, or on and reading. */
export const USAGE_HELPER_STATES = ['off', 'not_running', 'running'] as const;
export type UsageHelperState = (typeof USAGE_HELPER_STATES)[number];

const usageMeta = {
  /** False: the source is off, and the UI shows none of this. */
  enabled: z.boolean(),
  /** The date of the price table the estimate uses. */
  prices_as_of: z.string(),
  /** The newest turn Docket has; null when none. */
  last_turn_at: z.string().nullable(),
};

export const usageQuery = input({
  scope: scopeSchema,
  /** The Overview window. Ignored when `day` is given. */
  window: overviewWindowSchema.optional(),
  /** One day in the configured timezone (the daily brief). */
  day: z.string().refine(isCalendarDay, { error: 'Expected a real day as YYYY-MM-DD.' }).optional(),
});

export { USAGE_SHARE_WORDS } from '../notices/wording.js';
export const usageShareKeys = ['tickets', ...NOTICE_ROLES] as const;
const usageSharesSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('unavailable') }),
  z.object({ state: z.literal('empty') }),
  z.object({
    state: z.literal('ready'),
    tokens: usageTokensSchema,
    rows: z.array(z.object({ key: z.enum(usageShareKeys), pct: count.max(100) })),
  }),
]);
export type UsageShares = z.infer<typeof usageSharesSchema>;

export const usageSummaryResponse = jsonResponse({
  ...usageMeta,
  /** The span is `(from, to]`. */
  from: z.string(),
  to: z.string(),
  total: usageBucketSchema,
  /** Matched to one ticket by working folder and time. */
  linked: usageBucketSchema,
  /** Coordinator and heartbeat sessions: the owner's registered coordinator folders. */
  overhead: usageBucketSchema,
  /** In a known workspace, but no single ticket matched. Never guessed. */
  unlinked: usageBucketSchema,
  /** Quarter-hour attribution of observed usage, including anonymous totals in all scope. */
  shares: usageSharesSchema.optional(),
  /** Whole percent of all tokens linked to a ticket; null with no tokens. */
  linked_pct: z.number().int().min(0).max(100).nullable(),
  models: z.array(usageModelRowSchema),
  /** The tickets that used the most, by tokens that aren't cache reads. */
  top_tickets: z.object({ count, rows: z.array(usageTicketRowSchema) }),
});
export type UsageSummaryResponse = z.infer<typeof usageSummaryResponse>;

export const usageItemParams = input({ id: itemId });

export const usageItemResponse = jsonResponse({
  ...usageMeta,
  item_id: z.string(),
  /** An epic is its own turns plus its tickets'. */
  rollup: z.boolean(),
  total: usageBucketSchema,
  models: z.array(usageModelRowSchema),
  sessions: z.object({ count, rows: z.array(usageSessionRowSchema) }),
  /** For an epic: its tickets that have token use, most first. */
  children: z.array(usageTicketRowSchema),
});
export type UsageItemResponse = z.infer<typeof usageItemResponse>;

const folderPath = z
  .string()
  .trim()
  .min(2, { error: 'Enter the full path of the folder.' })
  .max(USAGE_MAX_PATH);

export const coordinatorFolderSchema = z.strictObject({
  project: projectKey,
  path: folderPath,
});
export type CoordinatorFolder = z.infer<typeof coordinatorFolderSchema>;

const usageSettingsShape = {
  enabled: z.boolean(),
  coordinator_folders: z.array(z.object({ project: z.string(), path: z.string() })),
  helper: z.enum(USAGE_HELPER_STATES),
  /** When the helper last checked in; null if it never has. */
  last_read_at: z.string().nullable(),
  /** Turns Docket holds. They stay when the source is turned off. */
  turns_stored: count,
};

export const usageSettingsResponse = jsonResponse(usageSettingsShape);
export type UsageSettingsResponse = z.infer<typeof usageSettingsResponse>;

export const putUsageSettingsBody = input({
  enabled: z.boolean(),
  coordinator_folders: z.array(coordinatorFolderSchema).max(USAGE_MAX_FOLDERS).optional(),
});
export const putUsageSettingsResponse = ownerMutationOutput(usageSettingsShape);

const inventoryDigest = z.string().regex(/^[a-f0-9]{64}$/);

/**
 * `GET /api/sync/usage`, in the docket-sync runner's shape: `settings` is what
 * `enabled(settings)` and `collect` receive. Off, `workspaces` is empty.
 */
export const usageSyncConfigResponse = jsonResponse({
  name: z.literal('usage'),
  settings: z.object({
    enabled: z.boolean(),
    workspaces: z.array(z.string()),
    /** Registered Orca worktrees in the same repository can supply dedicated review folders. */
    orca_worktrees: z.boolean(),
    coverage_start_at: z.iso.datetime().nullable().optional(),
    codex_parse_status: z.literal(true).optional(),
    inventory: z.strictObject({ floor: count, basis: inventoryDigest }).optional(),
    /** Present even when null on a server that accepts the optional upload fields. */
    session_check: z
      .strictObject({
        client: z.enum(USAGE_CLIENTS),
        session_id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
      })
      .nullable()
      .optional(),
  }),
  status: z.object({
    last_report_at: z.string().nullable(),
    last_success_at: z.string().nullable(),
    last_error: z.string().nullable(),
    interval_ms: z.number().int().nullable(),
    records_total: count,
    stale: z.boolean(),
  }),
});
export type UsageSyncConfigResponse = z.infer<typeof usageSyncConfigResponse>;

const safeId = z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/);
const safeSessionId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const isoTime = z.iso.datetime();
const quarterStart = isoTime.refine((value) => Date.parse(value) % (15 * 60_000) === 0, {
  error: 'Use the UTC start of a quarter hour.',
});

/** The three optional upload shapes have bounded, content-free fields. */
export const usagePlanLimitSchema = z.strictObject({
  client: z.enum(USAGE_CLIENTS),
  account: z.string().regex(/^account [1-9][0-9]{0,3}$/),
  window_minutes: z.number().int().min(1).max(43_200),
  percent_used: z.number().int().min(0).max(100),
  source: z.literal('session_log'),
  read_at: isoTime,
  resets_at: isoTime.nullable(),
});

export const usageOutsideTotalSchema = z.strictObject({
  client: z.enum(USAGE_CLIENTS),
  /** One-way code from a random session ID; never its folder or name. */
  session_code: z.string().regex(/^[0-9a-f]{64}$/),
  quarter_start: quarterStart,
  responses: count,
  fresh_input: count,
  cached_input: count,
  cache_write: count,
  output: count,
});

export const usageSessionCheckSchema = z
  .strictObject({
    client: z.enum(USAGE_CLIENTS),
    session_id: safeSessionId,
    checked_at: isoTime,
    steps: count,
    largest_context_tokens: count,
    tools: z
      .array(z.strictObject({ name: z.string().regex(/^[A-Za-z][A-Za-z0-9._-]{0,59}$/), count }))
      .max(40),
    most_repeated_call_count: count,
    largest_output_bytes: count,
    errors: count,
    helpers_started: count,
  })
  .or(
    z.strictObject({
      client: z.enum(USAGE_CLIENTS),
      session_id: safeSessionId,
      checked_at: isoTime,
      unavailable: z.literal(true),
    }),
  );

export const usageProviderScanSchema = z
  .strictObject({
    client: z.enum(USAGE_CLIENTS),
    logs_grew: count.max(20_000),
    usage_lines: count.max(1_000_000),
    /** Forward Codex bytes only. Omitted by helpers without parse status. */
    malformed: z.boolean().optional(),
  })
  .refine((scan) => scan.client === 'codex' || scan.malformed === undefined);

/** One model response. Strict: a field that isn't a number or an identifier is refused. */
export const usageRecordSchema = z.strictObject({
  key: safeId,
  client: z.enum(USAGE_CLIENTS),
  session_id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  at: z.iso.datetime(),
  workspace: z.string().min(1).max(USAGE_MAX_PATH),
  model: z
    .string()
    .regex(/^[A-Za-z0-9._:/[\]-]{1,100}$/)
    .nullable(),
  fresh_input: count,
  cached_input: count,
  cache_write: count,
  cache_write_1h: count,
  output: count,
});
export type UsageRecord = z.infer<typeof usageRecordSchema>;

const inventoryWitness = z.strictObject({
  attempt: z.number().int().positive(),
  generation: inventoryDigest,
  basis: inventoryDigest,
});

export const usageSyncBody = input({
  records: z.array(usageRecordSchema).max(USAGE_SYNC_MAX_RECORDS),
  plan_limits: z.array(usagePlanLimitSchema).max(100).optional(),
  reservation: inventoryWitness.optional(),
  inventory: inventoryWitness.optional(),
  /** Zero-based position within a reserved scan, including an empty scan. */
  batch: z
    .strictObject({ index: count, total: z.number().int().min(1).max(1000) })
    .refine((b) => b.index < b.total)
    .optional(),
  outside_totals: z.array(usageOutsideTotalSchema).max(500).optional(),
  session_check: usageSessionCheckSchema.optional(),
  /** A modern pass reports success separately after saving the cursor. */
  run: z.strictObject({
    ok: z.boolean(),
    partial: z.boolean().optional(),
    /** True only after a complete inventory and all known log bytes were read. */
    coverage_complete: z.boolean().optional(),
    backlog_files: count.optional(),
    provider_scan: z.array(usageProviderScanSchema).max(USAGE_CLIENTS.length).optional(),
    error: z
      .string()
      .regex(/^[a-z0-9_]{1,40}$/)
      .optional(),
    interval_ms: z.number().int().min(1000).max(86_400_000),
  }),
})
  .refine(
    (body) =>
      !body.batch ||
      (!!body.inventory &&
        !body.reservation &&
        body.run.partial === true &&
        !body.run.ok &&
        body.outside_totals !== undefined),
  )
  .refine(
    (body) =>
      !body.reservation ||
      (body.records.length === 0 &&
        !body.run.ok &&
        body.run.partial === true &&
        !body.inventory &&
        !body.outside_totals &&
        !body.plan_limits &&
        !body.session_check),
  );
export type UsageSyncBody = z.infer<typeof usageSyncBody>;

export const usageSyncResponse = jsonResponse({
  /** Records stored or already held. */
  accepted: count,
  /** New turns, or turns whose numbers grew. */
  changed: count,
  /** Refused: the source is off, or the folder isn't a known workspace. */
  ignored: count,
});
export type UsageSyncResponse = z.infer<typeof usageSyncResponse>;

export const usageLimitsResponse = jsonResponse({
  enabled: z.boolean(),
  limits: z.array(
    z.union([
      usagePlanLimitSchema.extend({ resets_at: isoTime }),
      z.strictObject({ client: z.enum(USAGE_CLIENTS), percent_used: z.null() }),
    ]),
  ),
});
export type UsageLimitsResponse = z.infer<typeof usageLimitsResponse>;
export const usageRoutes = {
  'usage.limits': route({
    method: 'GET',
    path: '/api/usage/limits',
    group: 'usage',
    params: noInput,
    query: noInput,
    body: null,
    response: json(usageLimitsResponse),
  }),
  'usage.get': route({
    method: 'GET',
    path: '/api/usage',
    group: 'usage',
    params: noInput,
    query: usageQuery,
    body: null,
    response: json(usageSummaryResponse),
  }),
  'usage.item': route({
    method: 'GET',
    path: '/api/usage/items/:id',
    group: 'usage',
    params: usageItemParams,
    query: noInput,
    body: null,
    response: json(usageItemResponse),
  }),
  'usageSettings.get': route({
    method: 'GET',
    path: '/api/usage/settings',
    group: 'usage',
    params: noInput,
    query: noInput,
    body: null,
    response: json(usageSettingsResponse),
  }),
  /** Owner only. Not undoable: turning it off or on is the undo. */
  'usageSettings.set': route({
    method: 'PUT',
    path: '/api/usage/settings',
    group: 'usage',
    params: noInput,
    query: noInput,
    body: putUsageSettingsBody,
    response: json(putUsageSettingsResponse),
  }),
  /** The docket-sync collector on the host, behind the owner guards like every `/api` route. */
  'usageSync.config': route({
    method: 'GET',
    path: '/api/sync/usage',
    group: 'usage',
    params: noInput,
    query: noInput,
    body: null,
    response: json(usageSyncConfigResponse),
  }),
  'usageSync.post': route({
    method: 'POST',
    path: '/api/sync/usage',
    group: 'usage',
    params: noInput,
    query: noInput,
    body: usageSyncBody,
    response: json(usageSyncResponse),
  }),
} as const;
export { planLimitWords } from '../notices/index.js';
