/**
 * Runs each source on its interval. For one source:
 *
 * 1. read its settings from Docket; if Docket is down, nothing else happens,
 *    so no GitHub request is spent on data that couldn't be delivered;
 * 2. `collect`, then post the records in batches;
 * 3. save the source's `state` only after every batch was accepted.
 *
 * A failure keeps the old state and backs off. Every record is idempotent by
 * its `key`, so sending a batch twice changes nothing.
 */
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const BATCH_SIZE = 200;
export const TICK_MS = 30_000;
const BACKOFF_START_MS = 60_000;
const BACKOFF_MAX_MS = 30 * 60_000;
const RATE_BACKOFF_MS = 15 * 60_000;

const SOURCES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'sources');
const USAGE_SEAMS = new Set(['usage-limits.mjs', 'usage-outside.mjs', 'usage-session.mjs']);

const isSource = (mod) =>
  typeof mod?.name === 'string' &&
  /^[a-z][a-z0-9-]{0,39}$/.test(mod.name) &&
  Number.isFinite(mod.intervalMs) &&
  mod.intervalMs > 0 &&
  typeof mod.enabled === 'function' &&
  typeof mod.collect === 'function';

/** Every valid source in `sources/`, by file name. A broken file is logged and skipped. */
export async function loadSources(log, dir = SOURCES_DIR) {
  const sources = [];
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith('.mjs') && !USAGE_SEAMS.has(f))
    .sort()) {
    try {
      const imported = await import(pathToFileURL(join(dir, file)).href);
      const mod = imported.default ?? imported;
      if (isSource(mod)) sources.push(mod);
      else log('source_invalid', { file });
    } catch (err) {
      log('source_invalid', { file, error: err.code ?? 'load_failed' });
    }
  }
  return sources;
}

import { deliver, deliveryKey } from '../sources/usage-outside.mjs';

/** A source may send smaller batches (B76: its records can be larger), never larger ones. */
const batchOf = (source) =>
  Number.isInteger(source.batchSize) && source.batchSize > 0
    ? Math.min(source.batchSize, BATCH_SIZE)
    : BATCH_SIZE;

export function backoffMs(failures, code) {
  const exponential = Math.min(BACKOFF_MAX_MS, BACKOFF_START_MS * 2 ** Math.max(0, failures - 1));
  return code === 'rate_limited' ? Math.max(RATE_BACKOFF_MS, exponential) : exponential;
}

/** A short code for what went wrong. Never an error message, which could quote output. */
const codeOf = (err) =>
  typeof err?.code === 'string' && /^[a-z0-9_]{1,40}$/.test(err.code) ? err.code : 'collect_failed';

/** Errors from Docket's side: there's no one to report them to. */
const DOCKET_CODES = new Set([
  'unreachable',
  'docket_error',
  'needs_local_trust',
  'bad_response',
  'rejected',
]);

/** Keep the 19403f9 PR shape; its strict nested parser otherwise drops the whole PR. */
export function forServer(record, source, capabilities) {
  if (source === 'github' && record?.kind === 'deployment' && !capabilities?.githubDeployments)
    return null;
  if (source === 'github' && record?.kind === 'rate_limit' && !capabilities?.githubRateFacts)
    return null;
  if (source !== 'github' || record?.kind !== 'pr') return record;
  if (
    capabilities.githubCiFields &&
    capabilities.githubDeliveryCi &&
    capabilities.githubDecisionMain &&
    capabilities.githubQueueFacts &&
    (record.queue_request_cancelled === undefined || capabilities.githubQueueCancellation)
  )
    return record;
  const {
    delivery_ci,
    workflow_runs,
    base_branch,
    default_branch,
    additions,
    deletions,
    queue_events,
    queue_request_cancelled,
    ...pr
  } = record;
  return {
    ...pr,
    ...(capabilities.githubQueueCancellation && queue_request_cancelled !== undefined
      ? { queue_request_cancelled }
      : {}),
    // DKT-366: all three or none (null in all three means not collected).
    ...(capabilities.githubQueueFacts &&
    additions !== undefined &&
    deletions !== undefined &&
    queue_events !== undefined
      ? { additions, deletions, queue_events }
      : {}),
    ...(capabilities.githubDecisionMain && base_branch !== undefined && default_branch !== undefined
      ? { base_branch, default_branch }
      : {}),
    ...(capabilities.githubDeliveryCi && delivery_ci !== undefined ? { delivery_ci } : {}),
    ...(workflow_runs === undefined
      ? {}
      : {
          workflow_runs: capabilities.githubCiFields
            ? workflow_runs
            : workflow_runs.map(
                ({ started_at: _started, completed_at: _completed, jobs: _jobs, ...run }) => run,
              ),
        }),
  };
}

export function createRunner({ docket, sources, store, log, now = Date.now }) {
  const compatReasons = new Map();
  const wait = (ms, signal) =>
    new Promise((resolve) => {
      if (signal.aborted) return resolve();
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      }
      signal.addEventListener('abort', done, { once: true });
    });
  const fail = async (source, entry, err, signal, key) => {
    const code = codeOf(err);
    entry.failures += 1;
    entry.last_error = code;
    entry.next_at = now() + backoffMs(entry.failures, code);
    log('source_failed', { source: source.name, error: code, failures: entry.failures });
    try {
      store.save();
    } catch (saveError) {
      if (!key) throw saveError;
      // Loss of the cursor must not suppress a reserved attempt's failure.
      log('usage_state_unavailable', {});
    }
    // Tell Settings why, unless the failure is that Docket can't be told.
    if ((!key && DOCKET_CODES.has(code)) || source.local === true) return;
    try {
      await deliver({ docket, source, signal, key, error: code });
    } catch (postErr) {
      if (signal?.aborted) return;
      log('report_failed', { source: source.name, error: codeOf(postErr) });
    }
  };

  /** One source, once. Returns `ran`, `skipped`, `disabled`, `unavailable` or `failed`. */
  const runSource = async (source, { signal, force = false } = {}) => {
    const entry = store.source(source.name);
    if (!force && now() < entry.next_at) return 'skipped';
    let info;
    try {
      info =
        source.local === true ? { settings: {} } : await docket.readSource(source.name, { signal });
    } catch (err) {
      if (signal?.aborted) return 'skipped';
      await fail(source, entry, err, signal);
      return 'failed';
    }
    if (info === null) {
      if (entry.last_error !== 'source_unavailable')
        log('source_unavailable', { source: source.name, reason: 'server_source_absent' });
      entry.last_error = 'source_unavailable';
      entry.next_at = now() + source.intervalMs;
      store.save();
      return 'unavailable';
    }
    const settings = info.settings ?? {};
    if (!source.enabled(settings)) {
      // Off: no GitHub call. Check again soon, so turning it on takes effect quickly.
      entry.next_at = now() + TICK_MS;
      entry.failures = 0;
      entry.last_error = null;
      store.save();
      return 'disabled';
    }
    let reservation;
    entry.last_attempt_at = new Date(now()).toISOString();
    try {
      const capabilities =
        source.name === 'github' || source.name === 'usage'
          ? await docket.syncCapabilities({ signal })
          : null;
      if (capabilities?.reason && compatReasons.get(source.name) !== capabilities.reason) {
        log('sync_compat', { source: source.name, reason: capabilities.reason });
        compatReasons.set(source.name, capabilities.reason);
      }
      if (!capabilities?.reason) compatReasons.delete(source.name);
      let inventory,
        attemptFailed = false;
      if (source.name === 'usage' && Object.hasOwn(settings, 'session_check') && source.attempt) {
        try {
          inventory = source.attempt(entry.state, settings, now());
          entry.state = { ...entry.state, inventory };
          // Forward readers persist the attempt together with the file
          // snapshot in reserve(), before the first upload.
          if (!settings.inventory || !Object.hasOwn(settings, 'coverage_start_at'))
            store.save({ immediate: true });
        } catch {
          attemptFailed = true;
          log('usage_attempt_unavailable', {});
        }
      }
      const result = await source.collect({
        ...(inventory || attemptFailed ? { inventory, attemptFailed } : {}),
        ...(inventory && !attemptFailed && settings.inventory
          ? {
              reserve: (key, snapshot) => {
                if (snapshot) {
                  entry.state = snapshot;
                  store.save({ immediate: true });
                }
                reservation = key;
                return deliver({ docket, source, signal, key });
              },
            }
          : {}),
        state: structuredClone(entry.state),
        log,
        signal,
        settings,
        docket: docket.reader(),
      });
      const key = deliveryKey(source, result);
      const sent = await deliver({
        docket,
        source,
        signal,
        key,
        settings,
        capabilities,
        size: batchOf(source),
        forServer,
      });
      // All usage batches have gone through. A session child still requires
      // an uninterrupted durable reservation (DKT-585). Retry that reservation
      // on the next pass without launching it or advancing its cursor.
      if (attemptFailed && result?.afterUsageSave)
        throw Object.assign(new Error('state_unavailable'), { code: 'state_unavailable' });
      entry.state = result?.state ?? entry.state;
      entry.failures = 0;
      entry.last_error = null;
      entry.last_success_at = new Date(now()).toISOString();
      entry.records_sent += sent;
      entry.next_at =
        source.name === 'usage' && result.catchUp
          ? Date.parse(entry.last_attempt_at) + TICK_MS
          : now() + source.intervalMs;
      store.save();
      if (reservation) await deliver({ docket, source, signal, key, capabilities, confirm: true });
      if (source.name === 'usage') result?.afterUsageSave?.();
      log('source_ok', { source: source.name, records: sent });
      return 'ran';
    } catch (err) {
      if (signal?.aborted) return 'skipped';
      await fail(source, entry, err, signal, reservation);
      return 'failed';
    }
  };

  return {
    runSource,

    /** Every source once, ignoring its schedule. Resolves to `{ name: outcome }`. */
    async once({ signal } = {}) {
      const out = {};
      for (const source of sources) {
        if (signal?.aborted) break;
        out[source.name] = await runSource(source, { signal, force: true });
      }
      return out;
    },

    /** The bounded Orca audit has its own clock; other sources remain serial. */
    async run(signal, tickMs = TICK_MS) {
      const failure = new AbortController();
      const runSignal = AbortSignal.any([signal, failure.signal]);
      const independent = sources.filter((source) => source.independent === true);
      const serial = sources.filter((source) => !independent.includes(source));
      const serialLoop = async () => {
        while (!runSignal.aborted) {
          for (const source of serial) {
            if (runSignal.aborted) break;
            await runSource(source, { signal: runSignal });
          }
          const usage = serial.find((source) => source.name === 'usage');
          const due = usage ? store.source(usage.name).next_at - now() : tickMs;
          await wait(Math.max(1, Math.min(tickMs, due)), runSignal);
        }
      };
      const independentLoop = async (source) => {
        while (!runSignal.aborted) {
          await runSource(source, { signal: runSignal });
          if (runSignal.aborted) break;
          const dueIn = store.source(source.name).next_at - now();
          await wait(Math.max(1, dueIn), runSignal);
        }
      };
      const settle = (task) =>
        task.catch((error) => {
          failure.abort();
          throw error;
        });
      const results = await Promise.allSettled([
        ...independent.map((source) => settle(independentLoop(source))),
        settle(serialLoop()),
      ]);
      const rejected = results.find((result) => result.status === 'rejected');
      if (rejected) throw rejected.reason;
    },
  };
}
