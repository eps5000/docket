/** Restore the pre-swap backup with the previous image and prove the old version. */
import { must } from './proc.mjs';
import { composeUp, writePin } from './swap.mjs';

const composeArgs = (cfg, pin) => [
  'compose',
  ...cfg.composeFiles.flatMap((f) => ['-f', f]),
  '-f',
  pin,
];

// Matches server/src/jobs/backup.ts. A hard stop can leave server.lock behind;
// restore refuses it until the last heartbeat is 60 seconds old.
const SERVER_LOCK_STALE_MS = 60_000;
const LOCK_WAIT_MARGIN_MS = 10_000;
const LOCK_POLL_MS = 5_000;
const LOCK_PROBE_JS = [
  "const fs=require('node:fs');",
  "try{const lock=JSON.parse(fs.readFileSync('/data/server.lock','utf8'));",
  'console.log(JSON.stringify({exists:true,heartbeat_at:lock.heartbeat_at}));}',
  "catch(err){if(err.code!=='ENOENT')throw err;console.log(JSON.stringify({exists:false}));}",
].join('');

async function assertVolumeStopped(sys, cfg) {
  const state = (
    await must(
      sys,
      'docker',
      ['inspect', cfg.container, '--format', '{{.State.Running}} {{.State.Status}}'],
      {
        timeout: 30_000,
      },
    )
  ).trim();
  if (!state.startsWith('false '))
    throw new Error(`${cfg.container} is still running; refusing offline restore`);
  const users = await must(
    sys,
    'docker',
    ['ps', '--filter', `volume=${cfg.volume}`, '--format', '{{.Names}}'],
    { timeout: 30_000 },
  );
  if (users.trim())
    throw new Error(`running container still mounts ${cfg.volume}; refusing offline restore`);
}

async function readServerLock(sys, cfg, previousRef) {
  const raw = await must(
    sys,
    'docker',
    [
      'run',
      '--rm',
      '--network',
      'none',
      '--read-only',
      '-v',
      `${cfg.volume}:/data:ro`,
      '--entrypoint',
      'node',
      previousRef,
      '-e',
      LOCK_PROBE_JS,
    ],
    { timeout: 30_000 },
  );
  const lock = JSON.parse(raw.trim());
  if (typeof lock.exists !== 'boolean') throw new Error('server.lock probe returned no state');
  return lock;
}

async function waitForSafeRestore(sys, cfg, previousRef) {
  const deadline = sys.now() + SERVER_LOCK_STALE_MS + LOCK_WAIT_MARGIN_MS;
  while (true) {
    await assertVolumeStopped(sys, cfg);
    const lock = await readServerLock(sys, cfg, previousRef);
    if (!lock.exists) break;
    const heartbeat = Date.parse(lock.heartbeat_at);
    if (!Number.isFinite(heartbeat)) throw new Error('server.lock has no valid heartbeat');
    const age = sys.now() - heartbeat;
    if (age >= SERVER_LOCK_STALE_MS) break;
    if (sys.now() >= deadline)
      throw new Error(
        `server.lock is still fresh after ${SERVER_LOCK_STALE_MS + LOCK_WAIT_MARGIN_MS} ms; refusing offline restore`,
      );
    await sys.sleep(Math.min(LOCK_POLL_MS, SERVER_LOCK_STALE_MS - age, deadline - sys.now()));
  }
  // A process could have appeared while the read-only probe was running.
  await assertVolumeStopped(sys, cfg);
}

export const recoverySteps = (cfg, previousRef, archive, pin) => {
  const files = [...cfg.composeFiles, pin || '<pin-to-previous-digest.yaml>']
    .flatMap((f) => ['-f', f])
    .join(' ');
  const compose = `docker compose ${files}`;
  return [
    `Keep every backup in ${cfg.volume}:/data/backups; previous image ${previousRef}.`,
    `In ${cfg.composeDir}, write the pin file for ${cfg.service} with image ${previousRef} and pull_policy: never if missing.`,
    `${compose} stop ${cfg.service}`,
    `Confirm no running container mounts ${cfg.volume}; wait for /data/server.lock to clear or its heartbeat to age past 60 seconds.`,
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
  await action('restore', async () => {
    await waitForSafeRestore(sys, cfg, previousRef);
    return must(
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
    );
  });
  await action('start', () => composeUp(sys, cfg, pin));
  await action('verify', verify);
  return { pin, previous_image: previousRef, backup: archive };
}
