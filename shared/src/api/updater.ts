/**
 * Updating Docket from its UI (DKT-100; BUILD_SPEC §5.50). The updater is a
 * host process the owner installs (`tools/docket-deploy serve`). It polls these
 * routes over Docket's HTTP API; the container gets no Docker socket and no
 * command channel (decision dec_01M8N1RP609A6SZ55S7XT6HNET).
 *
 * Owner routes (Settings → Updates, the Update notice):
 * - `GET /api/updater`: running version, releases, updater presence, the
 *   pending request, the current or last attempt, full history and runs census;
 * - `POST /api/updater/request`: the owner's request, from the browser only;
 * - `POST /api/updater/cancel`: withdraws a request the updater hasn't started;
 * - `POST /api/updater/acknowledge`: dismisses a finished attempt that failed.
 *
 * Updater routes:
 * - `GET /api/updater/next`: the pending request, if any, and the census;
 * - `POST /api/updater/report`: presence, releases, and an attempt's stages
 *   and outcome, idempotent by `attempt_id` and `seq`.
 *
 * The updater reads this contract as plain JSON (it is a no-dependency
 * `.mjs` tool), so every shape here is plain data.
 */
import { z } from 'zod';
import { input, jsonResponse, noInput } from './common.js';
import { json, route } from './route.js';

// ---- Limits ----

/** A request no updater has started expires after this (FR-027). */
export const UPDATE_REQUEST_TTL_MS = 10 * 60_000;
/** The updater counts as connected while its last report is younger than this. */
export const UPDATER_CONNECTED_MS = 3 * 60_000;
/** A running attempt with no report for this long is stalled and no longer blocks a request. */
export const UPDATE_STALLED_MS = 60 * 60_000;
/** Releases one report may carry. */
export const UPDATE_RELEASES_MAX = 20;
/** Runs listed in each half of the census. */
export const UPDATE_CENSUS_MAX = 50;

// ---- Enums ----

/** When the update may run (FR-028): wait for no open run (the default), or now. */
export const UPDATE_WHEN = ['quiet', 'now'] as const;
export type UpdateWhen = (typeof UPDATE_WHEN)[number];

/** The deploy stages the updater reports, in order (spec FR-002 to FR-011). */
export const UPDATE_STAGES = [
  'wait_quiet',
  'verify',
  'gates',
  'backup',
  'dev_copy',
  'pull',
  'swap',
  'readback',
  'rollback',
] as const;
export type UpdateStage = (typeof UPDATE_STAGES)[number];

export const UPDATE_STAGE_STATES = ['running', 'passed', 'failed', 'skipped', 'held'] as const;
export type UpdateStageState = (typeof UPDATE_STAGE_STATES)[number];

/** How an attempt ended (spec Key entities). */
export const UPDATE_OUTCOMES = ['updated', 'held', 'rolled_back', 'rollback_failed'] as const;
export type UpdateOutcome = (typeof UPDATE_OUTCOMES)[number];

export const UPDATER_HOSTS = ['windows', 'linux', 'other'] as const;
export type UpdaterHost = (typeof UPDATER_HOSTS)[number];

// ---- Versions ----

/** `X.Y.Z`, an optional `-prerelease` and an optional `+build` (semver 2.0.0). */
export const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

const semver = z.string().max(100).regex(SEMVER_RE, { error: 'Expected a semver version.' });

/**
 * Semver precedence: negative when `a` sorts before `b`, 0 when equal, positive
 * after. Build metadata is ignored; a prerelease sorts before its release.
 * Throws on a value that isn't semver.
 */
export function compareSemver(a: string, b: string): number {
  const pa = SEMVER_RE.exec(a);
  const pb = SEMVER_RE.exec(b);
  if (!pa || !pb) throw new Error(`Not a semver version: ${pa ? b : a}`);
  for (let i = 1; i <= 3; i++) {
    const d = Number(pa[i]) - Number(pb[i]);
    if (d !== 0) return Math.sign(d);
  }
  const ra = pa[4];
  const rb = pb[4];
  if (ra === undefined || rb === undefined) {
    return ra === rb ? 0 : ra === undefined ? 1 : -1;
  }
  const xa = ra.split('.');
  const xb = rb.split('.');
  for (let i = 0; i < Math.max(xa.length, xb.length); i++) {
    const x = xa[i];
    const y = xb[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) {
      const d = Number(x) - Number(y);
      if (d !== 0) return Math.sign(d);
    } else if (nx !== ny) {
      return nx ? -1 : 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

/** True when `v` is semver and sorts after `running`. */
export function isNewerVersion(v: string, running: string): boolean {
  if (!SEMVER_RE.test(v) || !SEMVER_RE.test(running)) return false;
  return compareSemver(v, running) > 0;
}

// ---- Shapes ----

const isoTime = z.iso.datetime({ offset: true });
const shortText = z.string().max(500);
const errorCode = z.string().regex(/^[a-z0-9_]{1,40}$/, { error: 'Expected a short error code.' });
const httpsUrl = z
  .string()
  .max(500)
  .regex(/^https:\/\/[^\s]+$/, { error: 'Expected an https URL.' });
const attemptId = z.string().regex(/^upd_[A-Za-z0-9]{8,40}$/, { error: 'Expected an upd_ ID.' });
const runRef = z.string().regex(/^run_[A-Za-z0-9_-]{1,96}$/);

/** A published release the updater found newer than the running one (FR-017). */
export const updateReleaseSchema = z.strictObject({
  version: semver,
  notes_url: httpsUrl,
  commit: z
    .string()
    .regex(/^[0-9a-f]{7,64}$/i)
    .optional(),
  published_at: isoTime.optional(),
  /** The lowest updater version that can apply it (release.json `min_updater`). */
  min_updater: semver.optional(),
  prerelease: z.boolean().optional(),
});
export type UpdateRelease = z.infer<typeof updateReleaseSchema>;

/** The updater's last release check: when, and whether it worked. */
export const updateCheckSchema = z.strictObject({
  at: isoTime,
  ok: z.boolean(),
  error: errorCode.optional(),
});
export type UpdateCheck = z.infer<typeof updateCheckSchema>;

/** Who is reporting: the updater's version and host kind. */
export const updaterInfoSchema = z.strictObject({
  version: semver,
  host: z.enum(UPDATER_HOSTS),
});
export type UpdaterInfo = z.infer<typeof updaterInfoSchema>;

/** The backup a rollback restores (FR-011). */
export const restorePointSchema = z.strictObject({
  backup: z.string().min(1).max(200),
  at: isoTime,
});
export type RestorePoint = z.infer<typeof restorePointSchema>;

/** One run in the census: what the confirm dialog lists (FR-028). */
export const updateCensusRunSchema = z.object({
  run_id: z.string(),
  item_id: z.string().nullable(),
  item_title: z.string().nullable(),
  label: z.string().nullable(),
  client: z.string(),
  state: z.string(),
});
export type UpdateCensusRun = z.infer<typeof updateCensusRunSchema>;

/** Open runs block "when quiet"; parked runs never block and must survive (FR-028, FR-029). */
export const updateCensusSchema = z.object({
  open: z.array(updateCensusRunSchema),
  open_total: z.number().int(),
  parked: z.array(updateCensusRunSchema),
  parked_total: z.number().int(),
});
export type UpdateCensus = z.infer<typeof updateCensusSchema>;

/** The owner's request, as stored (`settings` key `updater.request`). */
export const updateRequestSchema = z.object({
  id: z.string(),
  version: z.string(),
  from_version: z.string().nullable(),
  requested_by: z.literal('owner').nullable(),
  when: z.enum(UPDATE_WHEN),
  requested_at: z.string(),
  expires_at: z.string(),
  /** `expired`: no updater started it in time; nothing changed (FR-027). */
  state: z.enum(['pending', 'expired']),
});
export type UpdateRequest = z.infer<typeof updateRequestSchema>;

export const updateStageReportSchema = z.object({
  seq: z.number().int(),
  stage: z.enum(UPDATE_STAGES),
  state: z.enum(UPDATE_STAGE_STATES),
  detail: z.string().nullable(),
  at: z.string(),
});
export type UpdateStageReport = z.infer<typeof updateStageReportSchema>;

/** The current or last attempt (`settings` key `updater.attempt`). */
export const updateAttemptSchema = z.object({
  id: z.string(),
  version: z.string(),
  from_version: z.string().nullable(),
  requested_by: z.literal('owner').nullable(),
  when: z.enum(UPDATE_WHEN).nullable(),
  requested_at: z.string().nullable(),
  started_at: z.string(),
  last_report_at: z.string(),
  /** Stage reports in `seq` order. */
  stages: z.array(updateStageReportSchema),
  /** Null while it runs. */
  outcome: z.enum(UPDATE_OUTCOMES).nullable(),
  finished_at: z.string().nullable(),
  /** The final report's reason, such as the failing check. */
  detail: z.string().nullable(),
  restore_point: restorePointSchema.nullable(),
  /** Runs the restart ended (FR-029). */
  runs_ended: z.array(z.string()),
  /** The readback found every parked run kept; null when not reported. */
  parked_kept: z.boolean().nullable(),
  /** Running with no report for `UPDATE_STALLED_MS`. */
  stalled: z.boolean(),
  acknowledged_at: z.string().nullable(),
});
export type UpdateAttempt = z.infer<typeof updateAttemptSchema>;

export const updaterPresenceSchema = z.object({
  connected: z.boolean(),
  last_seen_at: z.string(),
  version: z.string(),
  host: z.enum(UPDATER_HOSTS),
});
export type UpdaterPresence = z.infer<typeof updaterPresenceSchema>;

// ---- GET /api/updater ----

export const updaterStatusResponse = jsonResponse({
  running: z.object({ version: z.string() }),
  /** The highest available release newer than the running version. */
  newest: updateReleaseSchema.nullable(),
  /** Every reported release still newer than the running version, newest first. */
  available: z.array(updateReleaseSchema),
  check: updateCheckSchema.nullable(),
  /** Null until an updater has reported. */
  updater: updaterPresenceSchema.nullable(),
  request: updateRequestSchema.nullable(),
  attempt: updateAttemptSchema.nullable(),
  /** Every attempt, newest first, including the current attempt. */
  history: z.array(updateAttemptSchema),
  census: updateCensusSchema,
  /** Passive context beside Update; other projects are recent finished work, not pending deployments. */
  finished_work: z
    .array(
      z.object({
        project: z.string(),
        kind: z.enum(['docket', 'recent']).optional(),
        total: z.number().int(),
        items: z.array(z.object({ id: z.string(), title: z.string() })),
      }),
    )
    .optional(),
  finished_work_docket_revision_known: z.boolean().optional(),
});
export type UpdaterStatusResponse = z.infer<typeof updaterStatusResponse>;

// ---- POST /api/updater/request, cancel, acknowledge ----

export const updateRequestBody = input({
  version: semver,
  when: z.enum(UPDATE_WHEN).default('quiet'),
});
export type UpdateRequestBody = z.infer<typeof updateRequestBody>;

export const updateRequestResponse = jsonResponse({
  mutation_id: z.string(),
  warnings: z.array(z.string()).optional(),
  request: updateRequestSchema,
});
export type UpdateRequestResponse = z.infer<typeof updateRequestResponse>;

export const updateCancelResponse = jsonResponse({
  mutation_id: z.string(),
  warnings: z.array(z.string()).optional(),
  canceled: z.string(),
});
export type UpdateCancelResponse = z.infer<typeof updateCancelResponse>;

export const updateAcknowledgeResponse = jsonResponse({
  attempt: updateAttemptSchema,
});
export type UpdateAcknowledgeResponse = z.infer<typeof updateAcknowledgeResponse>;

// ---- The updater's routes ----

export const updaterNextResponse = jsonResponse({
  running: z.object({ version: z.string() }),
  /** The pending request; null when there is none or it expired. */
  request: updateRequestSchema.nullable(),
  census: updateCensusSchema,
});
export type UpdaterNextResponse = z.infer<typeof updaterNextResponse>;

/**
 * One report. Every report records presence (`updater`). `available` and
 * `check` replace the stored release check. An attempt report names the
 * request it runs (`attempt_id` is the request ID) with `version`, `seq`,
 * `stage` and `state`; `outcome` ends it. Reports are idempotent by
 * `attempt_id` and `seq`.
 */
export const updaterReportBody = input({
  updater: updaterInfoSchema,
  available: z.array(updateReleaseSchema).max(UPDATE_RELEASES_MAX).optional(),
  check: updateCheckSchema.optional(),
  attempt_id: attemptId.optional(),
  version: semver.optional(),
  from_version: semver.optional(),
  requested_by: z.literal('owner').optional(),
  requested_at: isoTime.optional(),
  reported_at: isoTime.optional(),
  when: z.enum(UPDATE_WHEN).optional(),
  seq: z.number().int().min(1).max(100_000).optional(),
  stage: z.enum(UPDATE_STAGES).optional(),
  state: z.enum(UPDATE_STAGE_STATES).optional(),
  detail: shortText.optional(),
  outcome: z.enum(UPDATE_OUTCOMES).optional(),
  restore_point: restorePointSchema.optional(),
  runs_ended: z.array(runRef).max(UPDATE_CENSUS_MAX).optional(),
  parked_kept: z.boolean().optional(),
}).superRefine((b, ctx) => {
  const attemptFields = ['version', 'seq', 'stage', 'state'] as const;
  const later = [
    'when',
    'from_version',
    'requested_by',
    'requested_at',
    'reported_at',
    'detail',
    'outcome',
    'restore_point',
    'runs_ended',
    'parked_kept',
  ] as const;
  if (b.attempt_id === undefined) {
    for (const f of [...attemptFields, ...later]) {
      if (b[f] !== undefined) {
        ctx.addIssue({ code: 'custom', path: [f], message: 'needs attempt_id' });
      }
    }
    return;
  }
  for (const f of attemptFields) {
    if (b[f] === undefined) ctx.addIssue({ code: 'custom', path: [f], message: 'is required' });
  }
});
export type UpdaterReportBody = z.infer<typeof updaterReportBody>;

export const updaterReportResponse = jsonResponse({
  /** False for a report already recorded (same `attempt_id` and `seq`): nothing changed. */
  recorded: z.boolean(),
  /** The attempt as Docket now holds it; null for a presence-only report. */
  attempt: updateAttemptSchema.nullable(),
});
export type UpdaterReportResponse = z.infer<typeof updaterReportResponse>;

export const updaterRoutes = {
  'updater.get': route({
    method: 'GET',
    path: '/api/updater',
    group: 'settings',
    params: noInput,
    query: noInput,
    body: null,
    response: json(updaterStatusResponse),
  }),
  /** The owner's browser only: a script's request is `forbidden` (FR-024). */
  'updater.request': route({
    method: 'POST',
    path: '/api/updater/request',
    group: 'settings',
    params: noInput,
    query: noInput,
    body: updateRequestBody,
    response: json(updateRequestResponse),
  }),
  'updater.cancel': route({
    method: 'POST',
    path: '/api/updater/cancel',
    group: 'settings',
    params: noInput,
    query: noInput,
    body: noInput,
    response: json(updateCancelResponse),
  }),
  'updater.acknowledge': route({
    method: 'POST',
    path: '/api/updater/acknowledge',
    group: 'settings',
    params: noInput,
    query: noInput,
    body: noInput,
    response: json(updateAcknowledgeResponse),
  }),
  /** From the host updater. */
  'updater.next': route({
    method: 'GET',
    path: '/api/updater/next',
    group: 'settings',
    params: noInput,
    query: noInput,
    body: null,
    response: json(updaterNextResponse),
  }),
  /** From the host updater: idempotent by `attempt_id` and `seq`. */
  'updater.report': route({
    method: 'POST',
    path: '/api/updater/report',
    group: 'settings',
    params: noInput,
    query: noInput,
    body: updaterReportBody,
    response: json(updaterReportResponse),
  }),
} as const;
