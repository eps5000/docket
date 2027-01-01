// The docket-box subprocess. Never write SDK errors, request config or response bodies.
import { createHash } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { readBoxName } from '../boxes.mjs';
import {
  SandboxApi,
  SnapshotsApi,
  SnapshotService,
  Image,
  ObjectStorageApi,
  errorClassFromStatusCode,
  DaytonaAuthenticationError,
  DaytonaForbiddenError,
  DaytonaConflictError,
  DaytonaBadRequestError,
} from '../../../vendor/daytona-sdk.mjs';

const key = process.env.DOCKET_BOX_KEY;
delete process.env.DOCKET_BOX_KEY;
for (const name of Object.keys(process.env))
  if (/^DAYTONA_.*OTEL/i.test(name)) delete process.env[name];

function createRequest(name, args) {
  const id = readBoxName(name);
  if (!id?.dispatchId) throw Error();
  const options = Object.fromEntries(
    ['region', 'cpu', 'memory', 'disk', 'auto-stop', 'auto-archive', 'auto-delete', 'snapshot'].map(
      (k) => [k, { type: 'string' }],
    ),
  );
  const { values } = parseArgs({ args, options });
  const positive = (k) => {
    const n = Number(values[k]);
    if (!Number.isSafeInteger(n) || n <= 0) throw Error();
    return n;
  };
  return {
    name,
    target: values.region,
    snapshot: values.snapshot,
    labels: { docket: 'true', dispatch: id.dispatchId, instance: id.instance },
    cpu: positive('cpu'),
    memory: positive('memory'),
    disk: positive('disk'),
    autoStopInterval: positive('auto-stop'),
    autoArchiveInterval: positive('auto-archive'),
    autoDeleteInterval: values['auto-delete'] === 'never' ? -1 : positive('auto-delete'),
  };
}

async function list(api, used) {
  const names = [],
    seen = new Set();
  let cursor;
  do {
    const { data } = await api.listSandboxes(undefined, cursor, 100);
    if (!Array.isArray(data?.items)) throw Error();
    for (const item of data.items) {
      if (typeof item?.name !== 'string' || !item.name || item.name.includes(key)) throw Error();
      if (used && item.snapshot != null) {
        if (typeof item.snapshot !== 'string') throw Error();
        used.add(item.snapshot);
      }
      names.push(item.name);
    }
    cursor = data.nextCursor;
    if (cursor === null) return names;
    if (typeof cursor !== 'string' || !cursor || seen.has(cursor)) throw Error();
    seen.add(cursor);
  } while (cursor);
}

// Only a successful create response establishes ownership. A name lookup
// cannot distinguish our builds from a private snapshot named by a person.
function receipt(records, name, id) {
  return join(
    records,
    createHash('sha256')
      .update(JSON.stringify([name, id]))
      .digest('hex'),
  );
}

async function ensure(api, storage, name, args) {
  const options = Object.fromEntries(
    ['dockerfile', 'cpu', 'memory', 'disk', 'records'].map((k) => [k, { type: 'string' }]),
  );
  const { values } = parseArgs({ args, options });
  let item;
  try {
    item = (await api.getSnapshot(name)).data;
  } catch (error) {
    if (error.response?.status !== 404 || denied(error)) throw error;
    const image = Image.fromDockerfile(values.dockerfile, { strictContext: true });
    const contextHashes = await SnapshotService.processImageContext(storage, image);
    item = (
      await api.createSnapshot({
        name,
        cpu: Number(values.cpu),
        memory: Number(values.memory),
        disk: Number(values.disk),
        buildInfo: { dockerfileContent: image.dockerfile, contextHashes },
      })
    ).data;
    if (values.records && item.name === name && typeof item.id === 'string' && item.id) {
      await mkdir(values.records, { recursive: true, mode: 0o700 });
      await writeFile(receipt(values.records, name, item.id), item.id, { mode: 0o600 });
    }
  }
  if (item.state === 'inactive') item = (await api.activateSnapshot(item.id)).data;
  while (['pending', 'building', 'pulling', 'snapshotting'].includes(item.state)) {
    await pause(1000);
    item = (await api.getSnapshot(name)).data;
  }
  if (item.state !== 'active' || item.name !== name) throw Error();
}

async function prune(api, sandboxes, project, args) {
  const {
    values: { keep, records },
  } = parseArgs({ args, options: { keep: { type: 'string' }, records: { type: 'string' } } });
  if (!records) return;
  const prefix = 'docket-' + project + '-';
  const items = [];
  for (let page = 1; ; page++) {
    const { data } = await api.getAllSnapshots(undefined, page, 100);
    if (data.page !== page || !Number.isInteger(data.totalPages) || !Array.isArray(data.items))
      throw Error();
    items.push(...data.items);
    if (page >= data.totalPages) break;
  }
  const current = items.find((item) => item.name === keep);
  if (!current || current.state !== 'active' || !keep.startsWith(prefix)) throw Error();
  const used = new Set();
  await list(sandboxes, used);
  for (const item of items) {
    if (!item.name.startsWith(prefix) || !/^[a-f0-9]{12}$/.test(item.name.slice(prefix.length)))
      continue;
    if (item.general || !item.id || item.name === keep || used.has(item.name) || used.has(item.id))
      continue;
    if (!(Date.parse(item.createdAt) < Date.parse(current.createdAt))) continue;
    const record = receipt(records, item.name, item.id);
    if ((await readFile(record, 'utf8').catch(() => null)) !== item.id) continue;
    await api.removeSnapshot(item.id);
    await unlink(record).catch(() => {});
  }
}

function denied(error) {
  const data = error?.response?.data;
  return /^Access denied\b/i.test(typeof data === 'string' ? data : data?.message);
}

function refusal(error) {
  const { status, data } = error?.response ?? {};
  const Type = errorClassFromStatusCode(status);
  const failure = new Type('');
  if (failure instanceof DaytonaAuthenticationError || failure instanceof DaytonaForbiddenError)
    return 'key';
  if (failure instanceof DaytonaConflictError) return 'exists';
  const message = typeof data === 'string' ? data : data?.message;
  if (
    failure instanceof DaytonaBadRequestError &&
    typeof message === 'string' &&
    /^Total (memory|CPU|disk) limit exceeded\b/.test(message)
  )
    return 'capacity';
}

async function command([provider, verb, name, ...args]) {
  if (provider !== 'daytona') throw Error();
  if (!key) throw Error();
  // Only a loopback test server can replace the production endpoint.
  const test = process.env.DOCKET_DAYTONA_TEST_URL;
  if (test && !/^http:\/\/127\.0\.0\.1:\d+$/.test(test)) throw Error();
  const config = {
    basePath: test || 'https://app.daytona.io/api',
    accessToken: key,
    baseOptions: { maxRedirects: 0, proxy: false },
  };
  const api = new SandboxApi(config);
  switch (verb) {
    case 'snapshot-ensure':
      return ensure(new SnapshotsApi(config), new ObjectStorageApi(config), name, args);
    case 'snapshot-prune':
      return prune(new SnapshotsApi(config), api, name, args);
    case 'create':
      await api.createSandbox(createRequest(name, args));
      break;
    case 'stop':
      await api.stopSandbox(name);
      break;
    case 'reach': {
      const { data } = await api.createSshAccess(name, undefined, 60);
      if (typeof data?.token !== 'string' || !/^[a-zA-Z0-9._~-]{16,1024}$/.test(data.token))
        throw Error();
      // Private pipe to the parent. Never pass the token to ssh on its command line.
      process.stdout.write(data.token);
      break;
    }
    case 'delete':
      await api.revokeSshAccess(name);
      await api.deleteSandbox(name);
      break;
    case 'list':
      console.log(JSON.stringify(await list(api)));
      break;
    case 'check':
      await list(api);
      console.log('works');
      break;
    default:
      throw Error();
  }
}

const args = process.argv.slice(2);
if (args[0] === 'check' && args[1] === 'daytona') args.reverse();
try {
  await command(args);
} catch (error) {
  const why =
    args[1]?.startsWith('snapshot-') && denied(error) ? 'snapshot_rights' : refusal(error);
  if (args[1] === 'check')
    console.error(
      !key ? 'no key saved' : why === 'key' ? 'key not accepted' : 'could not list sandboxes',
    );
  else console.error(why ? 'refused: ' + why : 'unclear: failed');
  process.exitCode = 1;
}
