/** Host poller and durable attempt journal for Settings → Updates. */
import { readCensus } from './census.mjs';
import { runDeploy, EXIT } from './deploy.mjs';
import { expectedAt } from './expect.mjs';
import { DISCARD, validateNames, verifyNames } from './proc.mjs';
import { readback } from './readback.mjs';
import { compareVersions } from './version.mjs';
import { verifyRequestedRelease, checkReleases } from './releases.mjs';
import { reportReleaseCheck, UPDATER_VERSION } from './docket-api.mjs';
import { rollback, recoverySteps } from './rollback.mjs';
import { readOverride } from './swap.mjs';
import {
  acquireUpdaterLock,
  clearUpdaterStop,
  readState,
  saveState,
  updaterStopRequested,
} from './state.mjs';

export { UPDATER_VERSION };
const POLL_MS = 15_000;
const RELEASE_MS = 60 * 60_000;
const STAGE = {
  target: 'verify',
  ci: 'verify',
  image: 'verify',
  expect: 'verify',
  gates: 'gates',
  preflight: 'gates',
  backup: 'backup',
  dev: 'dev_copy',
  pull: 'pull',
  swap: 'swap',
  readback: 'readback',
  rollback: 'rollback',
};
const STATE = { running: 'running', pass: 'passed', fail: 'failed', hold: 'held', skip: 'skipped' };
const message = (err) => String(err?.message ?? err).slice(0, 500);
const host = (sys) =>
  sys.platform === 'win32' ? 'windows' : sys.platform === 'linux' ? 'linux' : 'other';

function apiUrl(cfg, path) {
  const url = new URL(path, cfg.url);
  if (url.protocol !== 'https:' && !['127.0.0.1', '::1', 'localhost'].includes(url.hostname))
    throw new Error('remote updater URL must use HTTPS');
  return url.href;
}

export async function updaterApi(sys, cfg, path, body) {
  const response = await sys.http(apiUrl(cfg, path), {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(cfg.updaterCredential ? { authorization: `Bearer ${cfg.updaterCredential}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (response.status < 200 || response.status >= 300)
    throw new Error(`Docket ${path} returned HTTP ${response.status}`);
  return JSON.parse(response.text);
}

function journal(
  cfg,
  sys,
  state,
  send = (body) => updaterApi(sys, cfg, '/api/updater/report', body),
) {
  const updater = { version: UPDATER_VERSION, host: host(sys) };
  let cursor = 0;
  let pending = Promise.resolve();
  const report = (stage, status, detail, extra = {}) => {
    const body = {
      updater,
      attempt_id: state.id,
      version: state.version,
      ...(state.from_version ? { from_version: state.from_version } : {}),
      ...(state.requested_by ? { requested_by: state.requested_by } : {}),
      ...(state.requested_at ? { requested_at: state.requested_at } : {}),
      when: state.when,
      seq: state.reports.length + 1,
      reported_at: new Date(sys.now()).toISOString(),
      stage,
      state: status,
      ...(detail ? { detail: String(detail).slice(0, 500) } : {}),
      ...extra,
    };
    state.reports.push(body);
    if (extra.outcome) state.outcome = extra.outcome;
    saveState(cfg, state);
    // Progress is sent during the deploy. The journal is authoritative if Docket
    // restarts or a rollback restores an older database.
    void flush().catch(() => {});
    return body;
  };
  const flush = (replay = false) => {
    if (replay) cursor = 0;
    pending = pending
      .catch(() => {})
      .then(async () => {
        while (cursor < state.reports.length) {
          await send(state.reports[cursor]);
          cursor++;
        }
      });
    return pending;
  };
  return { report, flush, state };
}

const finalFor = (code) =>
  code === EXIT.deployed
    ? 'updated'
    : code === EXIT.rolledBack
      ? 'rolled_back'
      : code === EXIT.rollbackFailed
        ? 'rollback_failed'
        : 'held';

function previousAttempts(state) {
  if (!state) return [];
  const { history = [], ...current } = state;
  return [...history, current];
}

function finish(cfg, j, outcome, detail, extra = {}) {
  if (j.state.outcome) return;
  const stage =
    outcome === 'updated'
      ? 'readback'
      : outcome === 'rolled_back' || outcome === 'rollback_failed'
        ? 'rollback'
        : (j.state.lastStage ?? 'verify');
  j.report(
    stage,
    outcome === 'updated' || outcome === 'rolled_back'
      ? 'passed'
      : outcome === 'held'
        ? 'held'
        : 'failed',
    detail,
    { outcome, ...extra },
  );
}

async function outcomeRuns(sys, cfg, state, deps) {
  if (!state.recovery?.baseline) return { runs_ended: [], parked_kept: true };
  try {
    const census = await (deps.readCensus ?? readCensus)(sys, cfg.container);
    const baseline = state.recovery.baseline;
    return {
      runs_ended: census.restarted
        .filter((r) => !baseline.restarted.includes(r.id))
        .slice(0, 50)
        .map((r) => r.id),
      parked_kept: baseline.parkedIds.every((id) => census.parked.some((r) => r.id === id)),
    };
  } catch {
    return { runs_ended: [], parked_kept: false };
  }
}

// A count-only checkpoint predates the two views. Recover its authority from
// the immutable previous image, never from what the restored server happens to list.
async function recoveryCatalog(sys, cfg, point) {
  const {
    previous_tools: tools,
    previous_ordinary_tools: ordinary_tools,
    previous_relay_tools: relay_tools,
  } = point;
  if (ordinary_tools === undefined && relay_tools === undefined) {
    const previous = await expectedAt(sys, cfg, undefined, { imageRef: point.previous_ref });
    if (previous.tools !== tools) throw new Error('Previous tool count disagrees with image');
    return previous;
  }
  validateNames(relay_tools, 'saved relay');
  validateNames(ordinary_tools, 'saved ordinary');
  if (relay_tools.length !== tools) throw new Error('Invalid previous tool count');
  verifyNames(
    ordinary_tools,
    ordinary_tools.length === tools ? relay_tools : relay_tools.filter((n) => n !== DISCARD),
    'saved ordinary',
  );
  return { tools, ordinary_tools, relay_tools };
}

async function recover(sys, cfg, j, deps) {
  if (!j.state.recovery || !j.state.swap_started) {
    finish(
      cfg,
      j,
      'held',
      'Updater stopped before the production swap; no production change was made.',
    );
    return;
  }
  const point = j.state.recovery;
  j.report('rollback', 'running', 'Recovering an interrupted production swap.');
  try {
    const catalog = await recoveryCatalog(sys, cfg, point);
    const receipt = await (deps.rollback ?? rollback)(sys, cfg, {
      previousRef: point.previous_ref,
      archive: point.archive,
      verify: async () => {
        const old = await (deps.readback ?? readback)(sys, cfg, {
          ref: point.previous_ref,
          expected: { ...catalog, migrations: point.previous_migrations },
          baseline: point.baseline,
          overrideBefore: point.override_before
            ? Buffer.from(point.override_before, 'base64')
            : null,
          readOverride: () => readOverride(sys, cfg),
          allowEndedRuns: true,
          requireParked: true,
        });
        if (old.holds.length) throw new Error(old.holds.join('; '));
        return old.facts;
      },
    });
    j.report('rollback', 'passed', 'Previous image and data restored.');
    finish(
      cfg,
      j,
      'rolled_back',
      'Interrupted production swap recovered; writes after the backup may have been lost.',
      {
        restore_point: { backup: point.archive, at: point.backup_at },
        ...(await outcomeRuns(sys, cfg, j.state, deps)),
      },
    );
    return receipt;
  } catch (err) {
    const steps = recoverySteps(cfg, point.previous_ref, point.archive).join(' ');
    j.report('rollback', 'failed', message(err));
    finish(cfg, j, 'rollback_failed', `Recovery failed: ${message(err)}. ${steps}`.slice(0, 500), {
      restore_point: { backup: point.archive, at: point.backup_at },
      ...(await outcomeRuns(sys, cfg, j.state, deps)),
    });
  }
}

/** One poll and, if requested, one complete attempt. Dependency hooks keep proofs DB-free. */
export async function serveOnce(sys, cfg, opts = {}) {
  const deps = opts.deps ?? {};
  let state = readState(cfg);
  if (state) {
    const j = journal(cfg, sys, state, deps.report);
    if (!state.outcome && state.lastResult) {
      finish(cfg, j, finalFor(state.lastResult.data?.exit), state.lastResult.detail, {
        ...(state.recovery
          ? { restore_point: { backup: state.recovery.archive, at: state.recovery.backup_at } }
          : {}),
        ...(await outcomeRuns(sys, cfg, state, deps)),
      });
    } else if (!state.outcome) await recover(sys, cfg, j, deps);
    const status = await (deps.status ?? ((s, c) => updaterApi(s, c, '/api/updater')))(sys, cfg);
    for (const previous of state.history ?? []) {
      const known = status.history?.find((a) => a.id === previous.id);
      if (
        !known ||
        known.outcome !== previous.outcome ||
        known.stages?.length < previous.reports.length
      )
        await journal(cfg, sys, previous, deps.report).flush(true);
    }
    const known = status.history?.find((a) => a.id === state.id) ?? status.attempt;
    if (
      known?.id !== state.id ||
      known.outcome !== state.outcome ||
      known.stages?.length < state.reports.length
    )
      await j.flush(true);
  }
  const next = await (deps.next ?? ((s, c) => updaterApi(s, c, '/api/updater/next')))(sys, cfg);
  const request = next.request;
  if (!request || request.state !== 'pending') return false;
  if (state?.id === request.id) return false;
  state = {
    id: request.id,
    version: request.version,
    from_version: request.from_version ?? next.running?.version,
    requested_by: request.requested_by,
    when: request.when,
    requested_at: request.requested_at,
    reports: [],
    history: previousAttempts(state),
    outcome: null,
    open_before: next.census.open.map((r) => r.run_id),
    parked_before: next.census.parked.map((r) => r.run_id),
  };
  saveState(cfg, state);
  const j = journal(cfg, sys, state, deps.report);
  let detail = '';
  try {
    if (request.when === 'quiet') {
      j.report('wait_quiet', 'running', 'Waiting for no open runs.');
      const deadline = sys.now() + cfg.quietWaitMinutes * 60_000;
      let census = next.census;
      while (census.open_total > 0 && sys.now() < deadline && !opts.shouldStop?.()) {
        await sys.sleep(Math.min(POLL_MS, Math.max(1, deadline - sys.now())));
        census = (await (deps.next ?? ((s, c) => updaterApi(s, c, '/api/updater/next')))(sys, cfg))
          .census;
      }
      if (opts.shouldStop?.()) return true;
      if (census.open_total > 0) {
        finish(
          cfg,
          j,
          'held',
          `Still busy after ${cfg.quietWaitMinutes} minutes; no production change.`,
        );
        await j.flush(true);
        return true;
      }
      j.report('wait_quiet', 'passed', 'No open runs.');
    }
    j.report('verify', 'running', 'Checking the published release and image digest.');
    const verified = await (deps.verify ?? verifyRequestedRelease)(sys, cfg, request.version, {
      includePrereleases: cfg.includePrereleases,
    });
    if (compareVersions(UPDATER_VERSION, verified.manifest.min_updater) < 0)
      throw new Error(
        `Updater ${UPDATER_VERSION} is below release minimum ${verified.manifest.min_updater}`,
      );
    j.report('verify', 'passed', 'Published release, ancestry and digest verified.');
    const deploySys = {
      ...sys,
      out: (raw) => {
        sys.out(raw);
        let line;
        try {
          line = JSON.parse(raw);
        } catch {
          return;
        }
        if (line.stage === 'recovery') {
          state.recovery = line.data;
          saveState(cfg, state);
        }
        if (line.stage === 'swap' && line.detail === 'swapping production') {
          state.swap_started = true;
          saveState(cfg, state);
        }
        if (line.stage === 'result') {
          detail = line.detail ?? '';
          state.lastResult = line;
          saveState(cfg, state);
          return;
        }
        const stage = line.stage.startsWith('gate:') ? 'gates' : STAGE[line.stage];
        const status = STATE[line.result];
        if (!stage || !status) return;
        state.lastStage = stage;
        j.report(stage, status, line.detail);
      },
    };
    const deployCfg = request.when === 'now' ? { ...cfg, runsRule: 'live' } : cfg;
    const code = await (deps.deploy ?? runDeploy)(deploySys, deployCfg, {
      ref: verified.manifest.commit,
      expectedDigest: verified.manifest.digest,
      configErrors: opts.configErrors ?? [],
      allowEndedRuns: request.when === 'now',
      requireParked: true,
      reportStages: true,
      shouldStop: opts.shouldStop,
    });
    const outcome = finalFor(code);
    finish(cfg, j, outcome, detail || `Deploy ended with exit ${code}.`, {
      ...(state.recovery
        ? { restore_point: { backup: state.recovery.archive, at: state.recovery.backup_at } }
        : {}),
      ...(await outcomeRuns(sys, cfg, state, deps)),
    });
  } catch (err) {
    detail = message(err);
    if (state.recovery) await recover(sys, cfg, j, deps);
    else finish(cfg, j, 'held', detail);
  }
  await j.flush(true);
  return true;
}

/** Long-lived process. SIGINT/SIGTERM stop after the current safe operation. */
export async function serve(sys, cfg, opts = {}) {
  // A failing dependency may echo request headers in its error. Keep the host
  // service log and systemd journal free of the configured bearer credential.
  const safeSys = cfg.updaterCredential
    ? {
        ...sys,
        out: (line) => sys.out(String(line).replaceAll(cfg.updaterCredential, '<redacted>')),
      }
    : sys;
  const unlock = acquireUpdaterLock(cfg);
  clearUpdaterStop(cfg);
  let stopping = false;
  const stop = () => {
    stopping = true;
  };
  const shouldStop = () => stopping || updaterStopRequested(cfg);
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  let checked = 0;
  let presenceAt = 0;
  try {
    while (!shouldStop()) {
      if (safeSys.now() - checked >= RELEASE_MS || !checked) {
        try {
          const result = await checkReleases(safeSys, cfg, {
            includePrereleases: cfg.includePrereleases,
          });
          await reportReleaseCheck(safeSys, cfg, result);
          checked = safeSys.now();
        } catch (err) {
          safeSys.out(JSON.stringify({ stage: 'releases', result: 'hold', detail: message(err) }));
        }
      }
      if (!presenceAt || safeSys.now() - presenceAt >= 60_000) {
        try {
          await updaterApi(safeSys, cfg, '/api/updater/report', {
            updater: { version: UPDATER_VERSION, host: host(safeSys) },
          });
          presenceAt = safeSys.now();
        } catch (err) {
          safeSys.out(JSON.stringify({ stage: 'presence', result: 'hold', detail: message(err) }));
        }
      }
      try {
        await serveOnce(safeSys, cfg, { ...opts, shouldStop });
      } catch (err) {
        safeSys.out(JSON.stringify({ stage: 'serve', result: 'hold', detail: message(err) }));
      }
      if (!shouldStop()) await safeSys.sleep(POLL_MS);
    }
    return 0;
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    clearUpdaterStop(cfg);
    unlock();
  }
}
