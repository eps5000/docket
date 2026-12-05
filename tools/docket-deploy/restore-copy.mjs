/** DKT-265: evaluate a backup on a new, disposable Docker volume. */
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';

const PROTECTED = new Set(['docket', 'docket-dev', 'docket-data', 'docket-dev-data']);
const REPORT = fileURLToPath(new URL('./report-workflow-copy.mjs', import.meta.url));
const PROBE = fileURLToPath(new URL('./probe-cutover-events.mjs', import.meta.url));

function canonicalOutputPath(output) {
  let ancestor = resolve(output);
  const missing = [];
  while (!existsSync(ancestor)) {
    // A dangling symlink may write into a different directory when opened.
    try {
      if (lstatSync(ancestor).isSymbolicLink())
        throw new Error('Output path cannot contain a dangling symlink.');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const parent = dirname(ancestor);
    if (parent === ancestor) throw new Error('Output path has no existing parent.');
    missing.unshift(basename(ancestor));
    ancestor = parent;
  }
  return join(realpathSync(ancestor), ...missing);
}

function samePath(left, right) {
  const normalize = (path) => (process.platform === 'win32' ? path.toLowerCase() : path);
  return normalize(left) === normalize(right);
}

function withinPath(candidate, directory) {
  const normalize = (path) => (process.platform === 'win32' ? path.toLowerCase() : path);
  const path = normalize(candidate);
  const parent = normalize(directory);
  return path === parent || path.startsWith(`${parent}${sep}`);
}

function docker(args, timeout = 600_000) {
  return execFileSync('docker', args, {
    encoding: 'utf8',
    timeout,
    maxBuffer: 16 * 1024 * 1024,
  }).trim();
}

function parseArgs(args) {
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    if (
      !['--backup', '--image', '--port', '--output', '--probe'].includes(key) ||
      !args[i + 1] ||
      options[key]
    )
      throw new Error(
        'Usage: node restore-copy.mjs --backup <absolute .tar.gz> --image <built image> --port <7430+> [--output <json file>] [--probe true]',
      );
    options[key] = args[i + 1];
  }
  if (!options['--backup'] || !options['--image'] || !options['--port'])
    throw new Error('Backup file, image and loopback port are required.');
  const backup = options['--backup'];
  if (
    !isAbsolute(backup) ||
    !existsSync(backup) ||
    !statSync(backup).isFile() ||
    !backup.endsWith('.tar.gz')
  )
    throw new Error('Backup must be an existing absolute .tar.gz file.');
  const realBackup = realpathSync(backup);
  if (realBackup.split(/[\\/]/).some((part) => PROTECTED.has(part.toLowerCase())))
    throw new Error('Protected Docket source path refused.');
  const port = Number(options['--port']);
  if (!Number.isInteger(port) || port < 7430 || port > 65535)
    throw new Error('Port must be an integer from 7430 to 65535.');
  const image = options['--image'];
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_./:@-]*$/.test(image)) throw new Error('Invalid image reference.');
  const output = options['--output'];
  if (output && !isAbsolute(output)) throw new Error('Output path must be absolute.');
  const realOutput = output && canonicalOutputPath(output);
  if (
    output &&
    [resolve(output), realOutput].some((path) =>
      path.split(/[\\/]/).some((part) => PROTECTED.has(part.toLowerCase())),
    )
  )
    throw new Error('Protected Docket output path refused.');
  if (
    realOutput &&
    (samePath(realOutput, realBackup) || withinPath(realOutput, dirname(realBackup)))
  )
    throw new Error('Output path aliases or is inside the backup source directory.');
  if (realOutput && existsSync(realOutput)) {
    const outputStat = statSync(realOutput);
    const backupStat = statSync(realBackup);
    if (outputStat.dev === backupStat.dev && outputStat.ino === backupStat.ino)
      throw new Error('Output path aliases the backup archive.');
  }
  if (options['--probe'] && options['--probe'] !== 'true')
    throw new Error('--probe accepts only true.');
  return {
    backup: realBackup,
    image,
    port,
    output: realOutput,
    probe: options['--probe'] === 'true',
  };
}

async function portFree(port) {
  const server = createServer();
  await new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(port, '127.0.0.1', ok);
  });
  await new Promise((ok) => server.close(ok));
}

function verifyIdentity(name, volume) {
  const matches = JSON.parse(docker(['inspect', name, '--format', '{{json .Mounts}}']))
    .filter((mount) => mount.Type === 'volume')
    .map((mount) => mount.Name);
  if (matches.length !== 1 || matches[0] !== volume)
    throw new Error(`Refusing cleanup: ${name} does not exclusively mount ${volume}.`);
}

async function main() {
  const { backup, image, port, output, probe } = parseArgs(process.argv.slice(2));
  await portFree(port);
  docker(['image', 'inspect', image, '--format', '{{.Id}}']);
  const suffix = `${process.pid}-${randomBytes(4).toString('hex')}`;
  const volume = `dkt-copy-${suffix}`;
  const app = `dkt-copy-app-${suffix}`;
  const copy = `dkt-copy-in-${suffix}`;
  const restore = `dkt-copy-restore-${suffix}`;
  for (const name of [volume, app, copy, restore]) {
    if (!name.startsWith('dkt-') || PROTECTED.has(name))
      throw new Error('Protected target refused.');
  }
  if (
    docker(['ps', '-a', '--format', '{{.Names}}'])
      .split(/\s+/)
      .some((name) => [app, copy, restore].includes(name)) ||
    docker(['volume', 'ls', '--format', '{{.Name}}']).split(/\s+/).includes(volume)
  )
    throw new Error('Disposable Docker identity already exists.');
  let madeVolume = false;
  try {
    docker(['volume', 'create', volume]);
    madeVolume = true;
    const mount = `${resolve(backup, '..')}:/in:ro`;
    const archive = backup.split(/[\\/]/).at(-1);
    if (!/^[a-zA-Z0-9_.-]+\.tar\.gz$/.test(archive)) throw new Error('Invalid archive filename.');
    docker([
      'run',
      '--rm',
      '--pull',
      'never',
      '--network',
      'none',
      '--name',
      copy,
      '--user',
      'root',
      '-v',
      `${volume}:/data`,
      '-v',
      mount,
      '--entrypoint',
      'sh',
      image,
      '-c',
      `set -e; chown 10001:10001 /data; install -d -o 10001 -g 10001 -m 0700 /data/.copy-in; install -o 10001 -g 10001 -m 0600 /in/${archive} /data/.copy-in/${archive}`,
    ]);
    docker([
      'run',
      '--rm',
      '--pull',
      'never',
      '--network',
      'none',
      '--name',
      restore,
      '--user',
      '10001:10001',
      '-v',
      `${volume}:/data`,
      '--entrypoint',
      'sh',
      image,
      '-c',
      `set -e; docket restore /data/.copy-in/${archive}; rm -rf /data/.copy-in`,
    ]);
    docker([
      'run',
      '-d',
      '--pull',
      'never',
      '--name',
      app,
      '--restart',
      'no',
      '-p',
      `127.0.0.1:${port}:7420`,
      '-v',
      `${volume}:/data`,
      '-e',
      `DOCKET_ALLOWED_HOSTS=127.0.0.1:${port},localhost:${port}`,
      image,
    ]);
    verifyIdentity(app, volume);
    let ready = false;
    for (let i = 0; i < 60; i++) {
      if (docker(['inspect', app, '--format', '{{.State.Health.Status}}']) === 'healthy') {
        ready = true;
        break;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
    }
    if (!ready) throw new Error('Disposable Docket did not become ready.');
    docker(['cp', REPORT, `${app}:/tmp/dkt-copy-report.mjs`]);
    const report = JSON.parse(docker(['exec', app, 'node', '/tmp/dkt-copy-report.mjs']));
    let nextEventProbes;
    if (probe) {
      docker(['cp', PROBE, `${app}:/tmp/dkt-copy-probe.mjs`]);
      nextEventProbes = JSON.parse(docker(['exec', app, 'node', '/tmp/dkt-copy-probe.mjs']));
    }
    const result = {
      ...report,
      ...(nextEventProbes ? { next_event_probes: nextEventProbes } : {}),
      backup_sha256: createHash('sha256').update(readFileSync(backup)).digest('hex'),
      image,
      port,
      disposable_volume: volume,
    };
    if (output) writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`);
    else console.log(JSON.stringify(result, null, 2));
  } finally {
    const names = docker(['ps', '-a', '--format', '{{.Names}}']).split(/\s+/);
    if (names.includes(app)) {
      verifyIdentity(app, volume);
      docker(['rm', '-f', app]);
    }
    for (const name of [copy, restore])
      if (names.includes(name)) {
        verifyIdentity(name, volume);
        docker(['rm', '-f', name]);
      }
    if (madeVolume) docker(['volume', 'rm', volume]);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
