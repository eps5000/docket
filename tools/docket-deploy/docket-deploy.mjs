#!/usr/bin/env node
/**
 * docket-deploy: the staged deploy of Docket on this host (DKT-100, US1).
 * README.md has the stages, the settings and what each hold means.
 *
 *   node docket-deploy.mjs deploy [--sha <commit>] [--own-run <run_id>] [--leave-boxes] [--config <file>]
 *   node docket-deploy.mjs stage  [--sha <commit>] [--own-run <run_id>] [--leave-boxes] [--config <file>]
 *   node docket-deploy.mjs check  [--sha <commit>] [--own-run <run_id>] [--config <file>]
 *   node docket-deploy.mjs config [--config <file>]
 *   node docket-deploy.mjs watch  [--seconds <n>] [--config <file>]
 */
import { pathToFileURL } from 'node:url';
import { describeConfig, loadConfig } from './lib/config.mjs';
import { runDeploy } from './lib/deploy.mjs';
import { reportReleaseCheck } from './lib/docket-api.mjs';
import { createSys } from './lib/proc.mjs';
import { checkReleases } from './lib/releases.mjs';
import { watch } from './lib/watch.mjs';
import { serve } from './lib/updater.mjs';
import { requestUpdaterStop } from './lib/state.mjs';

const HELP = `docket-deploy: deploy Docket on this host through the dev copy, gate by gate.

  deploy   Back up, prove the image on the dev copy, swap by digest, read it back.
           Exit 0 deployed, 10 nothing to do, 2 held, 3 rolled back,
           4 rollback failed (see README for recovery steps).
  stage    Back up and prove the candidate on docket-dev; stop before production swap.
           Skip open-run and recent-agent-write gates: production is not restarted or written.
           Exit 0 staged, 10 image or CI pending, 2 held.
  check    Every gate and the compose preflight, changing nothing. Exit 0 would
           deploy, 10 nothing to do, 2 held.
  config   Each effective setting and where it came from.
  watch    Sample /healthz for watchSeconds (default 180), then time a few pages.
           Exit 0 healthy, 1 not.
  releases Check published newer releases; --report sends the result to Docket.
           Exit 0 checked, 2 check or report failed.
  serve    Poll Docket for an owner-requested release, apply it and report progress.
           Stop cooperatively with Ctrl+C or 'stop'.
  stop     Ask a running serve process to stop after its current operation.
  help     Show this.

  --sha <commit>     Deploy or stage this commit instead of the branch head.
  --own-run <run_id> Your own open run: the census ignores it, and the readback
                     proves it survived the restart.
  --config <file>    Settings file (default %LOCALAPPDATA%\\docket-deploy\\config.json,
                     or ~/.config/docket-deploy/config.json; or DOCKET_DEPLOY_CONFIG).
  --leave-boxes      deploy and stage: replace the dev copy even while it has cloud
                     boxes that its runner hasn't reported deleted; they are left
                     with no owner and named in the report (DKT-750).
  --seconds <n>      watch only: how long to sample.
  --report           releases only: report offers or a timed check failure.
`;

export function parseArgs(argv) {
  const [command = 'help', ...rest] = argv;
  const opts = {};
  const names = {
    '--sha': 'sha',
    '--own-run': 'ownRun',
    '--config': 'config',
    '--seconds': 'seconds',
  };
  for (let i = 0; i < rest.length; i++) {
    const key = names[rest[i]];
    if (key && rest[i + 1] && !rest[i + 1].startsWith('--')) opts[key] = rest[++i];
    else if (rest[i] === '--json') opts.json = true;
    else if (rest[i] === '--leave-boxes' && ['deploy', 'stage'].includes(command))
      opts.leaveBoxes = true;
    else if (rest[i] === '--report' && command === 'releases') opts.report = true;
    else return { command, error: `unknown or incomplete option ${rest[i]}` };
  }
  if (opts.ownRun && !/^run_[0-9A-Z]{26}$/.test(opts.ownRun))
    return { command, error: 'bad --own-run' };
  if (opts.seconds && !(Number(opts.seconds) > 0)) return { command, error: 'bad --seconds' };
  return { command, opts };
}

export async function main(argv, sys = createSys()) {
  const { command, opts, error } = parseArgs(argv);
  if (error) {
    sys.out(`docket-deploy: ${error}\n\n${HELP}`);
    return 2;
  }
  if (command === 'help' || command === '--help') {
    sys.out(HELP);
    return 0;
  }
  const config = loadConfig(sys, { path: opts.config });
  if (command === 'config') {
    if (opts.json)
      sys.out(
        JSON.stringify({
          ...config,
          values: {
            ...config.values,
            updaterCredential: config.values.updaterCredential ? '<configured>' : '',
          },
        }),
      );
    else for (const l of describeConfig(config)) sys.out(l);
    return config.errors.length ? 2 : 0;
  }
  if (command === 'releases') {
    if (config.errors.length) {
      sys.out(
        JSON.stringify({ stage: 'releases', result: 'hold', detail: config.errors.join('; ') }),
      );
      return 2;
    }
    const result = await checkReleases(sys, config.values, {
      includePrereleases: config.values.includePrereleases,
    });
    if (opts.report) {
      try {
        await reportReleaseCheck(sys, config.values, result);
      } catch (err) {
        sys.out(JSON.stringify({ stage: 'releases', result: 'hold', detail: String(err.message) }));
        return 2;
      }
    }
    sys.out(
      JSON.stringify({ stage: 'releases', result: result.check.ok ? 'pass' : 'hold', ...result }),
    );
    return result.check.ok ? 0 : 2;
  }
  if (command === 'serve') {
    if (config.errors.length) {
      sys.out(JSON.stringify({ stage: 'serve', result: 'hold', detail: config.errors.join('; ') }));
      return 2;
    }
    return serve(sys, config.values);
  }
  if (command === 'stop') {
    if (config.errors.length) {
      sys.out(JSON.stringify({ stage: 'stop', result: 'hold', detail: config.errors.join('; ') }));
      return 2;
    }
    requestUpdaterStop(config.values);
    sys.out(JSON.stringify({ stage: 'stop', result: 'requested' }));
    return 0;
  }
  if (command === 'deploy' || command === 'check' || command === 'stage') {
    return runDeploy(sys, config.values, {
      ref: opts.sha,
      ownRun: opts.ownRun,
      checkOnly: command === 'check',
      stageOnly: command === 'stage',
      leaveBoxes: opts.leaveBoxes,
      configErrors: config.errors,
    });
  }
  if (command === 'watch') {
    if (config.errors.length) {
      sys.out(JSON.stringify({ stage: 'watch', result: 'hold', detail: config.errors.join('; ') }));
      return 2;
    }
    const seconds = opts.seconds ? Number(opts.seconds) : config.values.watchSeconds;
    const report = await watch(sys, config.values, { seconds });
    sys.out(
      JSON.stringify({ stage: 'watch', result: report.healthy ? 'pass' : 'fail', ...report }),
    );
    return report.healthy ? 0 : 1;
  }
  sys.out(`docket-deploy: unknown command ${command}\n\n${HELP}`);
  return 2;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      process.stderr.write(`docket-deploy: ${err?.stack ?? err}\n`);
      process.exit(2);
    },
  );
}
