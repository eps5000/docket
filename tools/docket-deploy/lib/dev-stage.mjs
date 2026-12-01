/**
 * The dev-copy stage (FR-006): restore the selected backup into the dev container
 * (its own volume and port, no code mounts, no helpers) on the candidate image,
 * then smoke it. Production is only read. Only the dev container and dev volume
 * are ever replaced; config refuses a dev name equal to production's.
 */
import { join } from 'node:path';
import { COUNTS_JS } from './census.mjs';
import { dbQuery, getJson, mcpTools, must, waitReady } from './proc.mjs';

async function names(sys, args) {
  return (await must(sys, 'docker', args, { timeout: 30_000 })).split(/\s+/).filter(Boolean);
}

/** Replace the dev container with the candidate over a copy of `archive`. */
async function rebuildDev(sys, cfg, ref, archive, archiveHostDir) {
  const tmp = archiveHostDir ?? sys.mkdtemp(cfg.stateDir, 'devdata-');
  try {
    if (!archiveHostDir)
      await must(
        sys,
        'docker',
        ['cp', `${cfg.container}:/data/backups/${archive}`, join(tmp, archive)],
        {
          timeout: 300_000,
        },
      );
    if ((await names(sys, ['ps', '-a', '--format', '{{.Names}}'])).includes(cfg.devContainer)) {
      await must(sys, 'docker', ['rm', '-f', cfg.devContainer]);
    }
    if ((await names(sys, ['volume', 'ls', '--format', '{{.Name}}'])).includes(cfg.devVolume)) {
      await must(sys, 'docker', ['volume', 'rm', cfg.devVolume]);
    }
    await must(sys, 'docker', ['volume', 'create', cfg.devVolume]);
    const restore =
      `chown -R 10001:10001 /data && su -s /bin/sh -c "docket restore /in/${archive}" ` +
      `$(getent passwd 10001 | cut -d: -f1) 2>&1 || docket restore /in/${archive}`;
    const r = await sys.run(
      'docker',
      [
        'run',
        '--rm',
        '--user',
        'root',
        '-v',
        `${cfg.devVolume}:/data`,
        '-v',
        `${tmp}:/in:ro`,
        '--entrypoint',
        'sh',
        ref,
        '-c',
        restore,
      ],
      { timeout: 600_000 },
    );
    if (r.code !== 0)
      throw new Error(
        `restore into ${cfg.devVolume} failed: ${(r.stdout + r.stderr).trim().slice(-300)}`,
      );
  } finally {
    if (!archiveHostDir) sys.rm(tmp);
  }
  const hosts = `127.0.0.1:${cfg.devPort},localhost:${cfg.devPort}`;
  const env = {
    DOCKET_DATA_VOLUME: cfg.devVolume,
    DOCKET_ALLOWED_HOSTS: hosts,
    ...cfg.devEnv,
  };
  await must(sys, 'docker', [
    'run',
    '-d',
    '--name',
    cfg.devContainer,
    '--restart',
    'unless-stopped',
    '-p',
    `127.0.0.1:${cfg.devPort}:7420`,
    '-v',
    `${cfg.devVolume}:/data`,
    ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
    ref,
  ]);
}

/**
 * Smoke the dev copy against the expected counts and production's items.
 * Returns facts; throws with the first failure.
 */
export async function smokeDev(sys, cfg, expected) {
  const base = `http://127.0.0.1:${cfg.devPort}`;
  const dev = await dbQuery(sys, cfg.devContainer, COUNTS_JS);
  const prod = await dbQuery(sys, cfg.container, COUNTS_JS);
  if (dev.migrations !== expected.migrations) {
    throw new Error(`dev migrations ${dev.migrations}, expected ${expected.migrations}`);
  }
  if (!dev.items || dev.items < prod.items - cfg.itemsTolerance) {
    throw new Error(`dev items ${dev.items}, production ${prod.items}`);
  }
  const tools = await mcpTools(sys, base);
  if (tools.length !== expected.tools)
    throw new Error(`dev tools ${tools.length}, expected ${expected.tools}`);
  const boot = await getJson(sys, base, '/api/bootstrap');
  const projects = (boot.body.projects ?? []).map((p) => p.key);
  if (boot.status !== 200 || !projects.length)
    throw new Error(`dev bootstrap ${boot.status}, projects [${projects}]`);
  for (const path of ['/', '/healthz']) {
    const res = await sys.http(base + path);
    if (res.status !== 200) throw new Error(`dev ${path} answered ${res.status}`);
  }
  const logs = await sys.run('docker', ['logs', '--since', '5m', cfg.devContainer], {
    timeout: 30_000,
  });
  const errors = (logs.stdout + '\n' + logs.stderr)
    .split('\n')
    .filter((l) => l.includes('"level":50') || l.includes('"level":60') || l.includes('Unhandled'));
  if (errors.length) throw new Error(`errors in the dev log: ${errors[0].slice(0, 200)}`);
  const restarts = (
    await must(sys, 'docker', ['inspect', cfg.devContainer, '--format', '{{.RestartCount}}'])
  ).trim();
  if (restarts !== '0') throw new Error(`dev restarted ${restarts} times`);
  return {
    migrations: dev.migrations,
    tools: tools.length,
    items: dev.items,
    prod_items: prod.items,
    projects,
  };
}

export async function devStage(sys, cfg, { ref, archive, archiveHostDir, expected }) {
  await rebuildDev(sys, cfg, ref, archive, archiveHostDir);
  if (!(await waitReady(sys, `http://127.0.0.1:${cfg.devPort}`, cfg.devReadyTimeoutS * 1000))) {
    const tail = await sys.run('docker', ['logs', '--tail', '20', cfg.devContainer]);
    throw new Error(`dev copy not ready: ${(tail.stdout + tail.stderr).trim().slice(-300)}`);
  }
  return smokeDev(sys, cfg, expected);
}
