/**
 * The dev-copy stage (FR-006): restore the selected backup into the dev container
 * (its own volume and port, no code mounts, no helpers) on the candidate image,
 * then smoke it. Production is only read. Only the dev container and dev volume
 * are ever replaced; config refuses a dev name equal to production's.
 */
import { join } from 'node:path';
import { COUNTS_JS } from './census.mjs';
import { dbQuery, getJson, verifyCatalog, must, waitReady } from './proc.mjs';

async function names(sys, args) {
  return (await must(sys, 'docker', args, { timeout: 30_000 })).split(/\s+/).filter(Boolean);
}

/** Docket's runtime user and group in the image (docker/Dockerfile, `USER docket`). */
export const RUNTIME_UID = 10001;
const NOT_OWNED = '@@not-owned-by-runtime-user';

/**
 * Restore `archive` (in host folder `tmp`) into the dev volume so every file is
 * owned by the runtime user (DKT-150). The archive in host scratch is written by
 * root with mode 0640, which uid 10001 can't read, so a root one-off only copies
 * it into the dev volume owned by 10001; the restore itself runs as 10001, with no
 * root fallback. Then every path under /data must be 10001:10001, or this throws.
 * Production's volume is never mounted here.
 */
async function restoreAsRuntimeUser(sys, cfg, ref, archive, tmp) {
  const id = `${RUNTIME_UID}:${RUNTIME_UID}`;
  const inbox = `/data/.stage-in`;
  const oneOff = (user, mounts, script) =>
    sys.run(
      'docker',
      [
        'run',
        '--rm',
        '--pull',
        'never',
        '--network',
        'none',
        '--user',
        user,
        ...mounts.flatMap((m) => ['-v', m]),
        '--entrypoint',
        'sh',
        ref,
        '-c',
        script,
      ],
      { timeout: 600_000 },
    );
  const failed = (what, r) =>
    new Error(`${what} ${cfg.devVolume} failed: ${(r.stdout + r.stderr).trim().slice(-300)}`);

  const copy = await oneOff(
    'root',
    [`${cfg.devVolume}:/data`, `${tmp}:/in:ro`],
    `set -e; chown ${id} /data; install -d -o ${RUNTIME_UID} -g ${RUNTIME_UID} -m 0700 ${inbox}; ` +
      `install -o ${RUNTIME_UID} -g ${RUNTIME_UID} -m 0600 /in/${archive} ${inbox}/${archive}`,
  );
  if (copy.code !== 0) throw failed('copying the backup into', copy);

  const r = await oneOff(
    id,
    [`${cfg.devVolume}:/data`],
    `set -e; docket restore ${inbox}/${archive}; rm -rf ${inbox}; echo ${NOT_OWNED}; ` +
      `find /data \\( ! -uid ${RUNTIME_UID} -o ! -gid ${RUNTIME_UID} \\) -print`,
  );
  if (r.code !== 0 || !r.stdout.includes(NOT_OWNED)) throw failed('restore into', r);
  const notOwned = r.stdout.split(NOT_OWNED)[1].split('\n').filter(Boolean);
  if (notOwned.length)
    throw new Error(
      `restored files in ${cfg.devVolume} not owned by ${id}: ${notOwned.slice(0, 5).join(', ')}`,
    );
}

/**
 * DKT-750: dev's instance id and the boxes of that instance that its runner hasn't reported
 * deleted (an earlier provider's box of a dispatch counts too). Production's boxes, restored into
 * dev with production's instance in their names, are not dev's. A dev copy from before DKT-750
 * has no instance id and so never made a box: none. `node -e` with the data folder.
 */
export const OPEN_DEV_BOXES_JS = `
const fs=require('fs');const path=require('path');const dir=process.argv[1];let instance=null;
try{instance=fs.readFileSync(path.join(dir,'secrets','instance-id'),'utf8').trim();}
catch(error){if(error.code!=='ENOENT')throw error;}
if(instance===null){console.log(JSON.stringify({instance,boxes:[]}));}else{
const D=require('better-sqlite3');const d=new D(path.join(dir,'docket.db'),{readonly:true});
const boxes=d.prepare("SELECT x.box_name AS name FROM dispatches x WHERE substr(x.box_name,1,16)=? "+
"AND (COALESCE(x.box_state,'')<>'deleted' OR EXISTS (SELECT 1 FROM worker_boxes w "+
"WHERE w.dispatch_id=x.id AND w.ended_at IS NULL)) ORDER BY x.box_name").all('docket-'+instance+'-');
console.log(JSON.stringify({instance,boxes:boxes.map((one)=>one.name)}));}`;

/**
 * DKT-750: each staging gives dev a new instance id, so a box that the current dev copy still has
 * would belong to no Docket and never be deleted. `stage` refuses, saying what to do, unless told
 * to leave them; the owner's Update (`deploy`) always leaves them, since owner actions are never
 * limited without the owner's say. Returns the boxes left. No dev container: none.
 */
async function devBoxesLeft(sys, cfg, leaveBoxes) {
  if (!(await names(sys, ['ps', '-a', '--format', '{{.Names}}'])).includes(cfg.devContainer))
    return [];
  const dev = cfg.devContainer;
  let boxes;
  try {
    ({ boxes } = await dbQuery(sys, dev, OPEN_DEV_BOXES_JS, ['/data']));
  } catch (error) {
    if (leaveBoxes) return [`any box (${dev}'s boxes could not be read)`];
    throw new Error(
      `can't read ${dev}'s cloud boxes (${error.message.trim().slice(-200)}). Start ${dev} so they can be read and stage again, or stage with --leave-boxes to leave any of them with no owner`,
    );
  }
  if (!boxes.length || leaveBoxes) return boxes;
  const count = boxes.length === 1 ? '1 cloud box' : `${boxes.length} cloud boxes`;
  throw new Error(
    `${dev} still has ${count} that its runner hasn't reported deleted: ${boxes.join(', ')}. ` +
      `Staging gives ${dev} a new instance id, so they would be left with no owner. ` +
      `To stage, let ${dev}'s runner delete them (its sweep), or delete them at the provider, ` +
      `then stage again; or stage with --leave-boxes to leave them with no owner`,
  );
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
    await restoreAsRuntimeUser(sys, cfg, ref, archive, tmp);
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
  let catalog;
  try {
    catalog = await verifyCatalog(sys, base, expected, cfg.requiredTools);
  } catch (err) {
    throw new Error('dev ' + err.message, { cause: err });
  }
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
    tools: catalog.tools,
    ordinary_tools: catalog.ordinary_tools.length,
    items: dev.items,
    prod_items: prod.items,
    projects,
  };
}

export async function devStage(
  sys,
  cfg,
  { ref, archive, archiveHostDir, expected, leaveBoxes = false, onLeftBoxes = () => {} },
) {
  const left = await devBoxesLeft(sys, cfg, leaveBoxes);
  if (left.length) onLeftBoxes(left);
  await rebuildDev(sys, cfg, ref, archive, archiveHostDir);
  if (!(await waitReady(sys, `http://127.0.0.1:${cfg.devPort}`, cfg.devReadyTimeoutS * 1000))) {
    const tail = await sys.run('docker', ['logs', '--tail', '20', cfg.devContainer]);
    throw new Error(`dev copy not ready: ${(tail.stdout + tail.stderr).trim().slice(-300)}`);
  }
  return smokeDev(sys, cfg, expected);
}
