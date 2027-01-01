// The docket-box subprocess. Never write SDK errors, request config or response bodies.
import { parseArgs } from 'node:util';
import { readBoxName } from '../boxes.mjs';
import {
  SandboxApi,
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

async function list(api) {
  const names = [],
    seen = new Set();
  let cursor;
  do {
    const { data } = await api.listSandboxes(undefined, cursor, 100);
    if (!Array.isArray(data?.items)) throw Error();
    for (const item of data.items) {
      if (typeof item?.name !== 'string' || !item.name || item.name.includes(key)) throw Error();
      names.push(item.name);
    }
    cursor = data.nextCursor;
    if (cursor === null) return names;
    if (typeof cursor !== 'string' || !cursor || seen.has(cursor)) throw Error();
    seen.add(cursor);
  } while (cursor);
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
  const api = new SandboxApi({
    basePath: test || 'https://app.daytona.io/api',
    accessToken: key,
    baseOptions: { maxRedirects: 0, proxy: false },
  });
  switch (verb) {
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
  const why = refusal(error);
  if (args[1] === 'check')
    console.error(
      !key ? 'no key saved' : why === 'key' ? 'key not accepted' : 'could not list sandboxes',
    );
  else console.error(why ? 'refused: ' + why : 'unclear: failed');
  process.exitCode = 1;
}
