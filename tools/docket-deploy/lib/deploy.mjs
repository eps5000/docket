/**
 * The staged deploy (FR-001 to FR-009), stage by stage. Every stage prints one
 * JSON line `{ stage, result, at, detail, data? }`; the last line is
 * `{ stage: "result", ... }` with the exit code.
 *
 *   target, ci, image, expect      what to deploy and what it must look like
 *   gate:start, preflight           deploy checks the compose pin; stage skips it
 *   gate:pull, pull                 the candidate image, verified by digest
 *   gate:backup, backup             deploy backs up; stage snapshots read-only to scratch
 *   gate:dev, dev                   the candidate on the dev copy of that backup
 *   gate:swap, swap, readback       production changes; then read it back
 *
 * Gates are re-read before every stage that acts. Exit 0 deployed, 10 nothing to
 * do, 2 held, 3 rolled back, or 4 rollback failed.
 */
import { stageBackup, takeBackup, verifyStageSource } from './backup.mjs';
import { baselineOf } from './census.mjs';
import { devStage } from './dev-stage.mjs';
import { ciState, expectedAt, imageDigest, resolveCommit } from './expect.mjs';
import { readGates } from './gates.mjs';
import { verifyCatalog, shortSha } from './proc.mjs';
import { readback } from './readback.mjs';
import { recoverySteps, rollback } from './rollback.mjs';
import {
  composeUp,
  imageRef,
  liveImageRef,
  preflight,
  previousImage,
  pullImage,
  readOverride,
  writePin,
} from './swap.mjs';

export const EXIT = { deployed: 0, nothing: 10, held: 2, rolledBack: 3, rollbackFailed: 4 };

class Stop extends Error {
  constructor(code, stage, result, detail, data) {
    super(detail);
    Object.assign(this, { code, stage, result, detail, data });
  }
}

const msg = (err) => String(err?.message ?? err);

/**
 * `opts`: `{ ref, ownRun, checkOnly, stageOnly, configErrors }`. Returns the exit code.
 * `check` runs everything up to and including preflight, and changes nothing.
 */
export async function runDeploy(sys, cfg, opts = {}) {
  const {
    ref,
    ownRun = '',
    checkOnly = false,
    stageOnly = false,
    configErrors = [],
    expectedDigest,
  } = opts;
  const progress = (stage, detail, data) => {
    if (opts.reportStages) line(stage, 'running', detail, data);
  };
  const line = (stage, result, detail, data) =>
    sys.out(
      JSON.stringify({
        stage,
        result,
        at: new Date(sys.now()).toISOString(),
        detail,
        ...(data ? { data } : {}),
      }),
    );
  const summary = { own_run: ownRun || null, runs_rule: cfg.runsRule, dev_stage: cfg.devStage };
  const stageGateDetail =
    'gates green; parked runs, open runs, part leases and recent agent writes skipped because stage does not restart or write production';
  const hold = (stage, detail, data) => new Stop(EXIT.held, stage, 'hold', detail, data);
  const step = async (stage, fn, onError = (e) => hold(stage, msg(e))) => {
    if (opts.shouldStop?.()) throw hold(stage, 'updater stop requested before the production swap');
    progress(stage, `${stage} started`);
    try {
      return await fn();
    } catch (err) {
      throw err instanceof Stop ? err : onError(err);
    }
  };

  let baseline;
  let stageTemp;
  const gate = async (stage) => {
    if (opts.shouldStop?.())
      throw hold(`gate:${stage}`, 'updater stop requested before the production swap');
    progress('gates', `checking ${stage} gates`);
    const g = await readGates(sys, cfg, {
      ownRun,
      baseline,
      stageOnly,
      allowEndedRuns: opts.allowEndedRuns,
      requireParked: opts.requireParked,
      skipParked: stageOnly,
      skipOpenRuns: stageOnly,
      skipLeases: stageOnly,
      skipAgentWrites: stageOnly,
    });
    if (g.holds.length) throw hold(`gate:${stage}`, g.holds.join('; '), g.facts);
    line(`gate:${stage}`, 'pass', stageOnly ? stageGateDetail : 'gates green', g.facts);
    return g;
  };

  try {
    if (configErrors.length) throw hold('config', configErrors.join('; '));
    if (!cfg.composeDir) throw hold('config', 'composeDir is not set');
    if (stageOnly && cfg.devStage === 'skip')
      throw hold('config', 'stage requires devStage=required');
    if (cfg.devStage === 'skip')
      line('config', 'pass', 'dev-copy stage is skipped by the host setting devStage=skip');

    const sha = await step('target', () => resolveCommit(sys, cfg, ref || cfg.branch));
    summary.sha = sha;
    line('target', 'pass', `${ref || cfg.branch} is ${shortSha(sha)}`);

    const ci = await step('ci', () => ciState(sys, cfg, sha));
    if (ci.state === 'failed') throw hold('ci', `CI failed for ${shortSha(sha)}: ${ci.summary}`);
    if (ci.state === 'pending')
      throw new Stop(EXIT.nothing, 'ci', 'nothing', `CI not finished: ${ci.summary}`);
    line('ci', 'pass', ci.summary);

    // A release version tag can have a different manifest digest than the
    // commit's sha tag. The updater verified the version tag against the
    // published release.json at action time; use that exact digest.
    const digest = expectedDigest ?? (await step('image', () => imageDigest(sys, cfg, sha)));
    if (!digest)
      throw new Stop(
        EXIT.nothing,
        'image',
        'nothing',
        `image sha-${shortSha(sha)} is not published yet`,
      );
    const ref_ = imageRef(cfg, digest);
    summary.digest = digest;
    const live = await step('image', () => liveImageRef(sys, cfg));
    if (!stageOnly && live.endsWith(digest))
      throw new Stop(EXIT.nothing, 'image', 'nothing', `live is already ${shortSha(sha)}`);
    line('image', 'pass', ref_);

    if (checkOnly) {
      const preview = await step('expect', () => expectedAt(sys, cfg, sha));
      line(
        'expect',
        'pass',
        `source preview: migrations ${preview.migrations}, tools ${preview.tools}`,
        preview,
      );
    }

    const first = await gate('start');
    baseline = baselineOf(first.census);
    const previousMigrations = first.census.migrations;

    let pin;
    let overrideBefore;
    if (!stageOnly) {
      pin = writePin(sys, cfg, ref_, sha);
      const mounts = await step('preflight', () => preflight(sys, cfg, ref_, pin));
      overrideBefore = cfg.overrideFile
        ? await step('preflight', () => readOverride(sys, cfg))
        : null;
      line('preflight', 'pass', `compose resolves only to the digest; mounts ${mounts.join(' ')}`, {
        pin,
      });
    }

    if (checkOnly) {
      line('result', 'ready', `would deploy ${shortSha(sha)}`, { ...summary, exit: 0 });
      return 0;
    }

    await gate('pull');
    await step('pull', () => pullImage(sys, ref_, digest));
    line('pull', 'pass', `pulled and verified ${digest.slice(0, 19)}`);

    const expected = await step('expect', () => expectedAt(sys, cfg, sha, { imageRef: ref_ }));
    line('expect', 'pass', `migrations ${expected.migrations}, tools ${expected.tools}`, {
      tools: expected.tools,
      migrations: expected.migrations,
    });

    await gate('backup');
    const backup = await step('backup', async () => {
      if (!stageOnly) return takeBackup(sys, cfg);
      const { mountpoint } = await verifyStageSource(sys, cfg);
      stageTemp = sys.mkdtemp(cfg.stateDir, 'stage-backup-');
      return stageBackup(sys, cfg, { ref: ref_, hostDir: stageTemp, mountpoint });
    });
    summary.backup = backup.archive;
    summary.backup_at = backup.at ?? new Date(sys.now()).toISOString();
    line(
      'backup',
      'pass',
      stageOnly
        ? `stage wrote backup ${backup.archive} (${backup.bytes} bytes) to host scratch from a read-only production mount; production untouched`
        : `created verified ${backup.archive} (${backup.bytes} bytes); ${backup.kept} earlier backup${backup.kept === 1 ? '' : 's'} kept; ${backup.pruned} retention-pruned`,
      backup,
    );

    if (cfg.devStage === 'skip') {
      summary.dev_stage = 'skipped (host setting devStage=skip)';
      line('dev', 'skip', 'skipped by the host setting devStage=skip');
    } else {
      await gate('dev');
      const dev = await step(
        'dev',
        () =>
          devStage(sys, cfg, {
            ref: ref_,
            archive: backup.archive,
            archiveHostDir: stageTemp,
            expected,
            // DKT-750: the boxes of the dev copy that staging replaces. Only `stage` refuses for
            // them; the owner's Update goes on as --leave-boxes would.
            leaveBoxes: !!opts.leaveBoxes || !stageOnly,
            onLeftBoxes: (boxes) =>
              line(
                'dev',
                'warn',
                `${cfg.devContainer}'s cloud boxes are left running with no owner, and no sweep can reach them: ${boxes.join(', ')}. Delete each in the provider's console`,
                { left_boxes: boxes },
              ),
          }),
        (e) => hold('dev', `${msg(e)}; production untouched`),
      );
      summary.dev_stage = 'passed';
      line('dev', 'pass', `dev copy on ${cfg.devPort} passed`, dev);
    }

    if (stageOnly) {
      line('result', 'staged', `staged ${shortSha(sha)} on ${cfg.devContainer}`, {
        ...summary,
        url: `http://127.0.0.1:${cfg.devPort}`,
        exit: 0,
      });
      return 0;
    }

    await gate('swap');
    const previous = await step('swap', () => previousImage(sys, cfg));
    const prior = await step('swap', async () => {
      const expectedPrevious = await expectedAt(sys, cfg, undefined, { imageRef: previous.ref });
      return verifyCatalog(sys, cfg.url, expectedPrevious, cfg.requiredTools);
    });
    summary.previous_image = previous.id;
    summary.previous_digest = previous.ref;
    let rb;
    let failedStage = 'swap';
    if (opts.reportStages)
      line('recovery', 'ready', 'pre-swap recovery point', {
        previous_ref: previous.ref,
        archive: backup.archive,
        backup_at: summary.backup_at,
        previous_migrations: previousMigrations,
        previous_tools: prior.tools,
        previous_ordinary_tools: prior.ordinary_tools,
        previous_relay_tools: prior.relay_tools,
        baseline,
        override_before: overrideBefore?.toString('base64') ?? null,
      });
    if (opts.shouldStop?.())
      throw hold('swap', 'updater stop requested before the production swap');
    try {
      progress('swap', 'swapping production');
      await composeUp(sys, cfg, pin);
      if (opts.shouldStop?.()) throw new Error('updater stop requested after the swap');
      line('swap', 'pass', `compose up with ${pin}`);
      failedStage = 'readback';
      progress('readback', 'reading back production');
      rb = await readback(sys, cfg, {
        ref: ref_,
        expected,
        baseline,
        ownRun,
        overrideBefore,
        readOverride: () => readOverride(sys, cfg),
        allowEndedRuns: opts.allowEndedRuns,
        requireParked: opts.requireParked,
      });
      if (rb.holds.length) throw new Error(rb.holds.join('; '));
    } catch (failure) {
      const reason = msg(failure);
      const restorePoint = { backup: backup.archive, at: summary.backup_at };
      line(failedStage, 'fail', reason, {
        previous_image: previous.id,
        restore_point: restorePoint,
      });
      const lostSeconds = Math.max(
        0,
        Math.ceil((sys.now() - Date.parse(summary.backup_at)) / 1000),
      );
      const data = {
        ...summary,
        failed_stage: failedStage,
        failing_check: reason,
        restore_point: restorePoint,
        writes_after_backup: `Writes after ${summary.backup_at} (up to ${lostSeconds} seconds) may be lost.`,
      };
      try {
        progress('rollback', 'restoring previous image and data');
        const receipt = await rollback(sys, cfg, {
          previousRef: previous.ref,
          archive: backup.archive,
          verify: async () => {
            const old = await readback(sys, cfg, {
              ref: previous.ref,
              expected: { migrations: previousMigrations, ...prior },
              baseline,
              ownRun,
              overrideBefore,
              readOverride: () => readOverride(sys, cfg),
              allowEndedRuns: opts.allowEndedRuns,
              requireParked: opts.requireParked,
            });
            if (old.holds.length) throw new Error(old.holds.join('; '));
            return old.facts;
          },
        });
        line('rollback', 'pass', `restored ${previous.ref} from ${backup.archive}`, receipt);
        throw new Stop(EXIT.rolledBack, 'result', 'rolled_back', reason, {
          ...data,
          ...receipt,
          exit: EXIT.rolledBack,
        });
      } catch (err) {
        if (err instanceof Stop) throw err;
        const detail = `rollback failed at ${err.stage ?? 'unknown'}: ${msg(err)}`;
        line('rollback', 'fail', detail, {
          ...data,
          recovery_steps: recoverySteps(cfg, previous.ref, backup.archive, err.pin),
        });
        throw new Stop(EXIT.rollbackFailed, 'result', 'rollback_failed', detail, {
          ...data,
          recovery_steps: recoverySteps(cfg, previous.ref, backup.archive, err.pin),
          exit: EXIT.rollbackFailed,
        });
      }
    }
    line('readback', 'pass', `running ${shortSha(sha)}`, rb.facts);
    line('result', 'deployed', `deployed ${shortSha(sha)} ${digest}`, {
      ...summary,
      exit: EXIT.deployed,
    });
    return EXIT.deployed;
  } catch (err) {
    if (!(err instanceof Stop)) throw err;
    line(err.stage, err.result, err.detail, err.data);
    if (err.stage !== 'result') {
      const result =
        err.code === EXIT.nothing ? 'nothing' : err.result === 'fail' ? 'failed' : 'held';
      line('result', result, err.detail, { ...summary, stage: err.stage, exit: err.code });
    }
    return err.code;
  } finally {
    if (stageTemp) sys.rm(stageTemp);
  }
}
