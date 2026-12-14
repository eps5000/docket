/**
 * Updating Docket from its UI (DKT-100; BUILD_SPEC §5.50).
 *
 * Docket records the owner's request and the host updater's reports; it never
 * acts on the host. The updater (`tools/docket-deploy serve`) polls
 * `GET /api/updater/next`, checks the release itself, runs the staged deploy
 * and posts each stage to `POST /api/updater/report`.
 *
 * Storage, no migration:
 * - `settings` `updater.request`: the pending request (one at a time);
 * - `settings` `updater.attempt`: the current or last attempt and its stages;
 * - `settings` `updater.history`: every attempt, without a cap;
 * - `settings` `updater.available`: the updater's last release check;
 * - `sync_sources` row `updater`: presence (last report, version, host).
 *
 * Events: `update.requested` (the owner, browser only), `update.canceled`
 * (the owner, or an expired request replaced) and `update.finished` (the
 * system, from the updater's final report). Stage reports, presence and the
 * release check are bookkeeping and record no event, like the sync status.
 *
 * A rollback restores Docket's database to before the request, so the
 * updater's state file is the source of truth: a final report for an attempt
 * Docket doesn't know is recorded from the report itself, and writes
 * `update.finished` once.
 */
import {
  ToolError,
  assertNoSecrets,
  UPDATE_CENSUS_MAX,
  UPDATE_REQUEST_TTL_MS,
  UPDATE_STALLED_MS,
  UPDATER_CONNECTED_MS,
  compareSemver,
  isNewerVersion,
  type UpdateAttempt,
  type UpdateCensus,
  type UpdateCensusRun,
  type UpdateCheck,
  type UpdateOutcome,
  type UpdateRelease,
  type UpdateRequest,
  type UpdateWhen,
  type UpdaterInfo,
  type UpdaterPresence,
  type UpdaterReportBody,
} from '@docket/shared';
import { monotonicFactory } from 'ulid';
import type { Db } from '../db/client.js';
import { APP_VERSION } from '../version.js';
import { finishedWork } from './finished-work.js';
import type { ServiceDeps, UpdaterService } from './contracts.js';
import { SYSTEM_ACTOR, type WriteContext } from './write.js';

export const UPDATER_REQUEST_KEY = 'updater.request';
export const UPDATER_ATTEMPT_KEY = 'updater.attempt';
export const UPDATER_HISTORY_KEY = 'updater.history';
export const UPDATER_AVAILABLE_KEY = 'updater.available';
export const UPDATER_SOURCE = 'updater';

const ulid = monotonicFactory();

// ---- Stored shapes ----

interface StoredRequest {
  id: string;
  version: string;
  from_version: string;
  requested_by: 'owner';
  when: UpdateWhen;
  requested_at: string;
  expires_at: string;
}

type StoredAttempt = Omit<UpdateAttempt, 'stalled'>;

function attemptHistory(db: Db): StoredAttempt[] {
  const history = readSetting<StoredAttempt[]>(db, UPDATER_HISTORY_KEY);
  if (Array.isArray(history)) return history;
  // Existing installations have only the last attempt; keep it when upgrading.
  const previous = readSetting<StoredAttempt>(db, UPDATER_ATTEMPT_KEY);
  return previous ? [previous] : [];
}

function upsertAttempt(history: StoredAttempt[], attempt: StoredAttempt): StoredAttempt[] {
  const index = history.findIndex((entry) => entry.id === attempt.id);
  if (index < 0) return [...history, attempt];
  return history.map((entry, position) => (position === index ? attempt : entry));
}

interface StoredAvailable {
  releases: UpdateRelease[];
  check: UpdateCheck | null;
  reported_at: string;
}

interface StoredPresence {
  version: string;
  host: UpdaterInfo['host'];
}

function readSetting<T>(db: Db, key: string): T | null {
  const row = db.sqlite.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
    { value: string | null } | undefined;
  if (!row?.value) return null;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return null;
  }
}

/** A bookkeeping write: no event (stage reports, presence, the release check). */
function putSettingRaw(db: Db, key: string, value: unknown, now: string): void {
  db.sqlite
    .prepare(
      `INSERT INTO settings (key, value, created_at, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .run(key, JSON.stringify(value), now, now);
}

function deleteSettingRaw(db: Db, key: string): void {
  db.sqlite.prepare('DELETE FROM settings WHERE key = ?').run(key);
}

/** A write inside the write path (the caller records the event). */
function putSetting(w: WriteContext, key: string, value: unknown): void {
  if (w.get('settings', key)) w.update('settings', key, { value });
  else w.insert('settings', { key, value });
}

// ---- Reads ----

const isExpired = (r: StoredRequest, now: string) => Date.parse(r.expires_at) <= Date.parse(now);

const requestView = (r: StoredRequest, now: string): UpdateRequest => ({
  ...r,
  from_version: r.from_version ?? null,
  requested_by: r.requested_by ?? null,
  state: isExpired(r, now) ? 'expired' : 'pending',
});

const attemptView = (a: StoredAttempt, now: string): UpdateAttempt => ({
  ...a,
  from_version: a.from_version ?? null,
  requested_by: a.requested_by ?? null,
  stalled: a.outcome === null && Date.parse(now) - Date.parse(a.last_report_at) > UPDATE_STALLED_MS,
});

/** Running, not stalled: blocks a new request. */
const isRunning = (a: StoredAttempt | null, now: string): boolean =>
  !!a && !attemptView(a, now).stalled && a.outcome === null;

function presence(db: Db, now: string): UpdaterPresence | null {
  const row = db.sqlite
    .prepare('SELECT last_report_at, detail FROM sync_sources WHERE name = ?')
    .get(UPDATER_SOURCE) as { last_report_at: string | null; detail: string | null } | undefined;
  if (!row?.last_report_at || !row.detail) return null;
  let detail: StoredPresence;
  try {
    detail = JSON.parse(row.detail) as StoredPresence;
  } catch {
    return null;
  }
  return {
    connected: Date.parse(now) - Date.parse(row.last_report_at) < UPDATER_CONNECTED_MS,
    last_seen_at: row.last_report_at,
    version: detail.version,
    host: detail.host,
  };
}

/** Reported releases still newer than the running version, newest first. */
function availableReleases(db: Db, running: string): UpdateRelease[] {
  const stored = readSetting<StoredAvailable>(db, UPDATER_AVAILABLE_KEY);
  return (stored?.releases ?? [])
    .filter((r) => isNewerVersion(r.version, running))
    .sort((a, b) => compareSemver(b.version, a.version));
}

interface CensusRow {
  id: string;
  item_id: string | null;
  title: string | null;
  label: string | null;
  client: string;
  state: string;
}

function census(db: Db): UpdateCensus {
  const rows = (states: string) =>
    db.sqlite
      .prepare(
        `SELECT r.id, r.item_id, i.title, r.label, r.client, r.state
           FROM runs r LEFT JOIN items i ON i.id = r.item_id
          WHERE r.state IN (${states})
          ORDER BY r.last_signal_at DESC, r.id`,
      )
      .all() as CensusRow[];
  const view = (r: CensusRow): UpdateCensusRun => ({
    run_id: r.id,
    item_id: r.item_id,
    item_title: r.title,
    label: r.label,
    client: r.client,
    state: r.state,
  });
  const open = rows(`'open', 'needs_input'`);
  const parked = rows(`'parked'`);
  return {
    open: open.slice(0, UPDATE_CENSUS_MAX).map(view),
    open_total: open.length,
    parked: parked.slice(0, UPDATE_CENSUS_MAX).map(view),
    parked_total: parked.length,
  };
}

// ---- Reports ----

const OUTCOME_SUMMARY: Record<UpdateOutcome, (v: string) => string> = {
  updated: (v) => `Docket updated to ${v}`,
  held: (v) => `The update to ${v} held; nothing changed`,
  rolled_back: (v) => `The update to ${v} failed and rolled back to the previous version`,
  rollback_failed: (v) => `The update to ${v} failed and its rollback failed: recovery needed`,
};

function finalSummary(a: StoredAttempt): string {
  const base = OUTCOME_SUMMARY[a.outcome!](a.version);
  const failed = [...a.stages].reverse().find((s) => s.state === 'failed' || s.state === 'held');
  if (a.outcome === 'updated' || !failed) return base;
  return `${base} (at ${failed.stage}${a.detail ? `: ${a.detail}` : ''})`;
}

/** The attempt this report belongs to: the stored one, the pending request, or the report itself. */
function attemptFor(
  db: Db,
  body: UpdaterReportBody & { attempt_id: string; version: string },
  now: string,
): StoredAttempt {
  const stored = readSetting<StoredAttempt>(db, UPDATER_ATTEMPT_KEY);
  if (stored?.id === body.attempt_id) return stored;
  const historical = attemptHistory(db).find((a) => a.id === body.attempt_id);
  if (historical) return historical;
  const request = readSetting<StoredRequest>(db, UPDATER_REQUEST_KEY);
  const fromRequest = request?.id === body.attempt_id ? request : null;
  return {
    id: body.attempt_id,
    version: fromRequest?.version ?? body.version,
    from_version: fromRequest?.from_version ?? body.from_version ?? null,
    requested_by: fromRequest?.requested_by ?? body.requested_by ?? null,
    when: fromRequest?.when ?? body.when ?? null,
    requested_at: fromRequest?.requested_at ?? body.requested_at ?? null,
    started_at: body.reported_at ?? now,
    last_report_at: now,
    stages: [],
    outcome: null,
    finished_at: null,
    detail: null,
    restore_point: null,
    runs_ended: [],
    parked_kept: null,
    acknowledged_at: null,
  };
}

export function createUpdaterService(deps: ServiceDeps): UpdaterService {
  const runningVersion = () => APP_VERSION;

  const pendingRequest = (db: Db, now: string): UpdateRequest | null => {
    const r = readSetting<StoredRequest>(db, UPDATER_REQUEST_KEY);
    return r ? requestView(r, now) : null;
  };

  return {
    status(r) {
      const running = runningVersion();
      const available = availableReleases(r.db, running);
      const attempt = readSetting<StoredAttempt>(r.db, UPDATER_ATTEMPT_KEY);
      const finished = finishedWork(r.db, running, r.now);
      return {
        running: { version: running },
        newest: available[0] ?? null,
        available,
        check: readSetting<StoredAvailable>(r.db, UPDATER_AVAILABLE_KEY)?.check ?? null,
        updater: presence(r.db, r.now),
        request: pendingRequest(r.db, r.now),
        attempt: attempt ? attemptView(attempt, r.now) : null,
        history: attemptHistory(r.db)
          .map((a) => attemptView(a, r.now))
          .reverse(),
        census: census(r.db),
        finished_work: finished.groups,
        finished_work_docket_revision_known: finished.docket_revision_known,
      };
    },

    next(r) {
      const request = pendingRequest(r.db, r.now);
      return {
        running: { version: runningVersion() },
        request: request?.state === 'pending' ? request : null,
        census: census(r.db),
      };
    },

    request(w, input) {
      if (w.actor.kind !== 'owner' || w.actor.via?.via !== 'browser') {
        throw new ToolError(
          'forbidden',
          'Only the owner asks for an update, with Update in Docket. A script or an agent can not.',
        );
      }
      const now = w.now;
      const existing = readSetting<StoredRequest>(w.db, UPDATER_REQUEST_KEY);
      if (existing && !isExpired(existing, now)) {
        throw new ToolError(
          'conflict',
          `An update to ${existing.version} is already waiting for the updater. Cancel it first.`,
          { details: { request_id: existing.id } },
        );
      }
      const attempt = readSetting<StoredAttempt>(w.db, UPDATER_ATTEMPT_KEY);
      if (attempt && isRunning(attempt, now)) {
        throw new ToolError(
          'conflict',
          `An update to ${attempt.version} is running. Wait for its outcome.`,
          { details: { attempt_id: attempt.id } },
        );
      }
      const running = runningVersion();
      if (!isNewerVersion(input.version, running)) {
        throw new ToolError(
          'validation',
          `${input.version} is not newer than the running version ${running}. Docket only updates forward; a rollback is the only way back.`,
          { details: { running } },
        );
      }
      if (!availableReleases(w.db, running).some((r) => r.version === input.version)) {
        throw new ToolError(
          'validation',
          `${input.version} is not a release the updater reported. Pick a version Settings → Updates lists.`,
          { details: { running } },
        );
      }
      const request: StoredRequest = {
        id: `upd_${ulid(Date.parse(now))}`,
        version: input.version,
        from_version: running,
        requested_by: 'owner',
        when: input.when,
        requested_at: now,
        expires_at: new Date(Date.parse(now) + UPDATE_REQUEST_TTL_MS).toISOString(),
      };
      putSetting(w, UPDATER_REQUEST_KEY, request);
      w.event({
        type: 'update.requested',
        summary: `Update to ${request.version} requested (${request.when === 'now' ? 'now' : 'when quiet'})`,
        data: {
          request_id: request.id,
          version: request.version,
          when: request.when,
          ...(existing ? { replaced_expired: existing.id } : {}),
        },
      });
      return { request: requestView(request, now) };
    },

    cancel(w) {
      const existing = readSetting<StoredRequest>(w.db, UPDATER_REQUEST_KEY);
      if (!existing) {
        const attempt = readSetting<StoredAttempt>(w.db, UPDATER_ATTEMPT_KEY);
        throw new ToolError(
          'conflict',
          attempt && isRunning(attempt, w.now)
            ? `The update to ${attempt.version} has started and can't be canceled. The updater rolls back if it fails.`
            : 'There is no update request to cancel.',
        );
      }
      const expired = isExpired(existing, w.now);
      w.remove('settings', UPDATER_REQUEST_KEY);
      w.event({
        type: 'update.canceled',
        summary: expired
          ? `Expired update request to ${existing.version} cleared`
          : `Update to ${existing.version} canceled`,
        data: { request_id: existing.id, version: existing.version, expired },
      });
      return { canceled: existing.id };
    },

    acknowledge(r) {
      const attempt = readSetting<StoredAttempt>(r.db, UPDATER_ATTEMPT_KEY);
      if (!attempt || attempt.outcome === null || attempt.outcome === 'updated') {
        throw new ToolError('conflict', 'There is no failed update to acknowledge.');
      }
      if (attempt.acknowledged_at === null) {
        attempt.acknowledged_at = r.now;
        const history = upsertAttempt(attemptHistory(r.db), attempt);
        r.db.sqlite.transaction(() => {
          putSettingRaw(r.db, UPDATER_ATTEMPT_KEY, attempt, r.now);
          putSettingRaw(r.db, UPDATER_HISTORY_KEY, history, r.now);
        })();
      }
      return { attempt: attemptView(attempt, r.now) };
    },

    report(write, body) {
      // Nothing a report carries is stored or shown with a secret in it (constitution VI).
      assertNoSecrets(body, { known: deps.secrets.known() });
      const now = write.now().toISOString();
      const db = write.db;
      let out: { recorded: boolean; attempt: UpdateAttempt | null } = {
        recorded: true,
        attempt: null,
      };

      db.sqlite.transaction(() => {
        // Presence: every report.
        const presenceDetail: StoredPresence = {
          version: body.updater.version,
          host: body.updater.host,
        };
        db.sqlite
          .prepare(
            `INSERT INTO sync_sources (name, last_report_at, last_success_at, records_total, detail, created_at, updated_at)
             VALUES (@name, @now, @now, 0, @detail, @now, @now)
             ON CONFLICT(name) DO UPDATE SET last_report_at = @now, last_success_at = @now,
               detail = @detail, updated_at = @now`,
          )
          .run({ name: UPDATER_SOURCE, now, detail: JSON.stringify(presenceDetail) });

        // The release check.
        if (body.available !== undefined || body.check !== undefined) {
          const before = readSetting<StoredAvailable>(db, UPDATER_AVAILABLE_KEY);
          const stored: StoredAvailable = {
            releases: body.available ?? before?.releases ?? [],
            check: body.check ?? before?.check ?? null,
            reported_at: now,
          };
          putSettingRaw(db, UPDATER_AVAILABLE_KEY, stored, now);
        }
      })();

      if (body.attempt_id === undefined) return out;
      const report = body as UpdaterReportBody & {
        attempt_id: string;
        version: string;
        seq: number;
        stage: NonNullable<UpdaterReportBody['stage']>;
        state: NonNullable<UpdaterReportBody['state']>;
      };

      const attempt = attemptFor(db, report, now);
      const duplicate =
        attempt.stages.some((s) => s.seq === report.seq) ||
        (attempt.outcome !== null && report.outcome !== undefined);
      if (duplicate) {
        return { recorded: false, attempt: attemptView(attempt, now) };
      }

      attempt.stages = [
        ...attempt.stages,
        {
          seq: report.seq,
          stage: report.stage,
          state: report.state,
          detail: report.detail ?? null,
          at: report.reported_at ?? now,
        },
      ].sort((a, b) => a.seq - b.seq);
      attempt.last_report_at = now;
      if (report.restore_point) attempt.restore_point = report.restore_point;
      if (report.runs_ended) attempt.runs_ended = [...new Set(report.runs_ended)];
      if (report.parked_kept !== undefined) attempt.parked_kept = report.parked_kept;

      const request = readSetting<StoredRequest>(db, UPDATER_REQUEST_KEY);
      const startsRequest = request?.id === attempt.id;
      const latest = readSetting<StoredAttempt>(db, UPDATER_ATTEMPT_KEY);
      const isLatest =
        !latest ||
        latest.id === attempt.id ||
        Date.parse(attempt.requested_at ?? attempt.started_at) >=
          Date.parse(latest.requested_at ?? latest.started_at);

      if (report.outcome === undefined) {
        // A stage report: bookkeeping. The request becomes the attempt on its first report.
        const history = upsertAttempt(attemptHistory(db), attempt);
        db.sqlite.transaction(() => {
          if (isLatest) putSettingRaw(db, UPDATER_ATTEMPT_KEY, attempt, now);
          putSettingRaw(db, UPDATER_HISTORY_KEY, history, now);
          if (startsRequest) deleteSettingRaw(db, UPDATER_REQUEST_KEY);
        })();
        out = { recorded: true, attempt: attemptView(attempt, now) };
        return out;
      }

      // The final report: one `update.finished`, as the system (the updater's report).
      attempt.outcome = report.outcome;
      attempt.finished_at = report.reported_at ?? now;
      attempt.detail = report.detail ?? null;
      const history = upsertAttempt(attemptHistory(db), attempt);
      write.run(
        {
          actor: SYSTEM_ACTOR,
          operation: 'updater.report',
          args: {
            attempt_id: attempt.id,
            seq: report.seq,
            outcome: report.outcome,
            detail: attempt.detail,
          },
        },
        (w) => {
          if (isLatest) putSetting(w, UPDATER_ATTEMPT_KEY, attempt);
          putSetting(w, UPDATER_HISTORY_KEY, history);
          if (startsRequest) w.remove('settings', UPDATER_REQUEST_KEY);
          w.event({
            type: 'update.finished',
            summary: finalSummary(attempt),
            data: {
              attempt_id: attempt.id,
              version: attempt.version,
              outcome: attempt.outcome,
              stage: report.stage,
              ...(attempt.detail ? { detail: attempt.detail } : {}),
              ...(attempt.restore_point ? { restore_point: attempt.restore_point } : {}),
              runs_ended: attempt.runs_ended,
              ...(attempt.parked_kept !== null ? { parked_kept: attempt.parked_kept } : {}),
              updater: body.updater,
            },
          });
        },
      );
      deps.log(`updater: attempt ${attempt.id} finished ${attempt.outcome}`);
      return { recorded: true, attempt: attemptView(attempt, now) };
    },
  };
}
