/** Restore the pre-swap backup with the previous image and prove the old version. */
import { must } from './proc.mjs';
import { composeUp, writePin } from './swap.mjs';

const composeArgs = (cfg, pin) => [
  'compose',
  ...cfg.composeFiles.flatMap((f) => ['-f', f]),
  '-f',
  pin,
];

export const recoverySteps = (cfg, previousRef, archive, pin) => {
  const files = [...cfg.composeFiles, pin || '<pin-to-previous-digest.yaml>']
    .flatMap((f) => ['-f', f])
    .join(' ');
  const compose = `docker compose ${files}`;
  return [
    `Keep every backup in ${cfg.volume}:/data/backups; previous image ${previousRef}.`,
    `In ${cfg.composeDir}, write the pin file for ${cfg.service} with image ${previousRef} and pull_policy: never if missing.`,
    `${compose} stop ${cfg.service}`,
    `${compose} run --rm --no-deps --entrypoint docket ${cfg.service} restore /data/backups/${archive}`,
    `${compose} up -d --no-build`,
    `Check ${cfg.url}/readyz, previous migrations and tools, and restart count 0.`,
  ];
};

/** Returns a rollback receipt; throws with `stage` at the first failed action. */
export async function rollback(sys, cfg, { previousRef, archive, verify }) {
  const opts = { cwd: cfg.composeDir, timeout: 600_000 };
  let pin;
  const action = async (stage, fn) => {
    try {
      return await fn();
    } catch (err) {
      const failure = new Error(String(err?.message ?? err));
      failure.stage = stage;
      failure.pin = pin;
      throw failure;
    }
  };
  pin = await action('pin', () => writePin(sys, cfg, previousRef, String(sys.now()).slice(-7)));
  await action('stop', () =>
    must(sys, 'docker', [...composeArgs(cfg, pin), 'stop', cfg.service], opts),
  );
  await action('restore', () =>
    must(
      sys,
      'docker',
      [
        ...composeArgs(cfg, pin),
        'run',
        '--rm',
        '--no-deps',
        '--entrypoint',
        'docket',
        cfg.service,
        'restore',
        `/data/backups/${archive}`,
      ],
      opts,
    ),
  );
  await action('start', () => composeUp(sys, cfg, pin));
  await action('verify', verify);
  return { pin, previous_image: previousRef, backup: archive };
}
