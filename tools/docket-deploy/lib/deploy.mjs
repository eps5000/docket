/**
 * The staged deploy (FR-001 to FR-009), stage by stage. Every stage prints one
 * JSON line `{ stage, result, at, detail, data? }`; the last line is
 * `{ stage: "result", ... }` with the exit code.
 *
 *   target, ci, image, expect      what to deploy and what it must look like
 *   gate:start, preflight           nothing changes before here
 *   gate:pull, pull                 the candidate image, verified by digest
 *   gate:backup, backup             a verified backup of production
 *   gate:dev, dev                   the candidate on the dev copy of that backup
 *   gate:swap, swap, readback       production changes; then read it back
 *
 * Gates are re-read before every stage that acts. Exit 0 deployed, 10 nothing to
 * do, 2 held. Until rollback lands (DKT-105) a failed swap or readback also exits
 * 2, with the previous image ID in the result line for a manual return.
 */
import { takeBackup } from './backup.mjs';
import { baselineOf } from './census.mjs';
import { devStage } from './dev-stage.mjs';
import { ciState, expectedAt, imageDigest, resolveCommit } from './expect.mjs';
import { readGates } from './gates.mjs';
import { shortSha } from './proc.mjs';
import { readback } from './readback.mjs';
import {
  composeUp,
  currentImage,
  imageRef,
  liveImageRef,
  preflight,
  pullImage,
  readOverride,
  writePin,
} from './swap.mjs';

export const EXIT = { deployed: 0, nothing: 10, held: 2 };

class Stop extends Error {
  constructor(code, stage, result, detail, data) {
    super(detail);
    Object.assign(this, { code, stage, result, detail, data });
  }
}

const msg = (err) => String(err?.message ?? err);

/**
 * `opts`: `{ ref, ownRun, checkOnly, configErrors }`. Returns the exit code.
 * `check` runs everything up to and including preflight, and changes nothing.
 */
export async function runDeploy(sys, cfg, opts = {}) {
  const { ref, ownRun = '', checkOnly = false, configErrors = [] } = opts;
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
  const hold = (stage, detail, data) => new Stop(EXIT.held, stage, 'hold', detail, data);
  const step = async (stage, fn, onError = (e) => hold(stage, msg(e))) => {
    try {
      return await fn();
    } catch (err) {
      throw err instanceof Stop ? err : onError(err);
    }
  };

  let baseline;
  const gate = async (stage) => {
    const g = await readGates(sys, cfg, { ownRun, baseline });
    if (g.holds.length) throw hold(`gate:${stage}`, g.holds.join('; '), g.facts);
    line(`gate:${stage}`, 'pass', 'gates green', g.facts);
    return g;
  };

  try {
    if (configErrors.length) throw hold('config', configErrors.join('; '));
    if (!cfg.composeDir) throw hold('config', 'composeDir is not set');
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

    const digest = await step('image', () => imageDigest(sys, cfg, sha));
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
    if (live.endsWith(digest))
      throw new Stop(EXIT.nothing, 'image', 'nothing', `live is already ${shortSha(sha)}`);
    line('image', 'pass', ref_);

    const expected = await step('expect', () => expectedAt(sys, cfg, sha));
    line('expect', 'pass', `migrations ${expected.migrations}, tools ${expected.tools}`, expected);

    const first = await gate('start');
    baseline = baselineOf(first.census);

    const pin = writePin(sys, cfg, ref_, sha);
    const mounts = await step('preflight', () => preflight(sys, cfg, ref_, pin));
    const overrideBefore = cfg.overrideFile
      ? await step('preflight', () => readOverride(sys, cfg))
      : null;
    line('preflight', 'pass', `compose resolves only to the digest; mounts ${mounts.join(' ')}`, {
      pin,
    });

    if (checkOnly) {
      line('result', 'ready', `would deploy ${shortSha(sha)}`, { ...summary, exit: 0 });
      return 0;
    }

    await gate('pull');
    await step('pull', () => pullImage(sys, ref_, digest));
    line('pull', 'pass', `pulled and verified ${digest.slice(0, 19)}`);

    await gate('backup');
    const backup = await step('backup', () => takeBackup(sys, cfg));
    summary.backup = backup.archive;
    line(
      'backup',
      'pass',
      `${backup.archive} (${backup.bytes} bytes); ${backup.prior} earlier backups kept`,
      backup,
    );

    if (cfg.devStage === 'skip') {
      summary.dev_stage = 'skipped (host setting devStage=skip)';
      line('dev', 'skip', 'skipped by the host setting devStage=skip');
    } else {
      await gate('dev');
      const dev = await step(
        'dev',
        () => devStage(sys, cfg, { ref: ref_, archive: backup.archive, expected }),
        (e) => hold('dev', `${msg(e)}; production untouched`),
      );
      summary.dev_stage = 'passed';
      line('dev', 'pass', `dev copy on ${cfg.devPort} passed`, dev);
    }

    await gate('swap');
    const previous = await step('swap', () => currentImage(sys, cfg));
    summary.previous_image = previous;
    await step(
      'swap',
      () => composeUp(sys, cfg, pin),
      (e) => new Stop(EXIT.held, 'swap', 'fail', msg(e), { previous_image: previous }),
    );
    line('swap', 'pass', `compose up with ${pin}`);

    const rb = await readback(sys, cfg, {
      ref: ref_,
      expected,
      baseline,
      ownRun,
      overrideBefore,
      readOverride: () => readOverride(sys, cfg),
    });
    if (rb.holds.length) {
      throw new Stop(EXIT.held, 'readback', 'fail', rb.holds.join('; '), {
        ...rb.facts,
        previous_image: previous,
      });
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
    const result =
      err.code === EXIT.nothing ? 'nothing' : err.result === 'fail' ? 'failed' : 'held';
    line('result', result, err.detail, { ...summary, stage: err.stage, exit: err.code });
    return err.code;
  }
}
