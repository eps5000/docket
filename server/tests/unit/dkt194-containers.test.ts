import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';

const source = await import(
  /* @vite-ignore */ pathToFileURL(
    join(process.cwd(), '..', 'tools', 'docket-sync', 'sources', 'resource-register.mjs'),
  ).href
);
const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function fixture() {
  const folder = mkdtempSync(join(tmpdir(), 'dkt194-'));
  folders.push(folder);
  const ledger = new source.RequestLedger(folder);
  const id = 'a'.repeat(64);
  const requestKey = 'request_container_12345678';
  const events: string[] = [];
  let container: Record<string, unknown> | null = null;
  let lostCreate = false;
  let failDown = false;
  let failStart = false;
  let failReceipt = false;
  let holdReceipt = false;
  const docker = async (args: string[], env?: Record<string, string>) => {
    if (args[0] === 'info') return 'docker-engine-1';
    if (args[0] === 'ps') {
      if (args.includes(`name=^/docket-e2e$`)) return container ? id : '';
      if (args.includes('label=com.docker.compose.project=docket-e2e')) return container ? id : '';
      if (args.includes(`label=${source.E2E_REQUEST_LABEL}=${requestKey}`))
        return container ? id : '';
      return '';
    }
    if (args[0] === 'inspect') return JSON.stringify(container ? [container] : []);
    if (args[0] === 'start') {
      events.push('start');
      if (failStart) throw new Error('start failed');
      if (container) container.State = { Status: 'running' };
      return id;
    }
    if (args[0] === 'compose' && args.includes('create')) {
      events.push('create');
      container = {
        Id: id,
        Name: '/docket-e2e',
        Created: '2026-12-02T10:00:00Z',
        Config: {
          Image: 'docket:e2e',
          Env: ['DOCKET_SEED=sample'],
          Labels: {
            [source.E2E_REQUEST_LABEL]: env?.DOCKET_E2E_REQUEST_KEY,
            'com.docker.compose.project': 'docket-e2e',
            'com.docker.compose.service': 'docket',
          },
        },
        Mounts: [{ Name: 'docket-e2e-data', Destination: '/data' }],
        State: { Status: 'created' },
      };
      if (lostCreate) throw new Error('lost receipt');
      return '';
    }
    if (args[0] === 'compose' && args.includes('down')) {
      events.push('down');
      if (failDown) throw new Error('down failed');
      container = null;
      return '';
    }
    throw new Error('unexpected fake Docker command');
  };
  const host = source.createDockerHost({ docker, composeFiles: ['base', 'e2e'] });
  const intent = {
    request_key: requestKey,
    item_id: 'DKT-194',
    run_id: 'run_12345678',
    kind: 'container',
    host_id: 'local',
    lease_seconds: 3600,
  };
  const row: Record<string, unknown> = {
    id: 'rrg_194_container',
    ...intent,
    state: 'pending',
    custody: 'declared',
  };
  const docket = {
    async intent() {
      events.push('intent');
      return { resource: row, created: true };
    },
    async hostReceipt(_id: string, body: { identity: unknown }) {
      events.push('receipt');
      if (failReceipt) throw new Error('receipt failed');
      if (holdReceipt) {
        Object.assign(row, { state: 'unknown', custody: 'held' });
        return row;
      }
      Object.assign(row, { state: 'active', custody: 'exact', identity: body.identity });
      return row;
    },
    async hostOutcome() {
      events.push('outcome');
      Object.assign(row, { state: 'unknown', custody: 'held' });
      return row;
    },
    async hostRelease() {
      events.push('release');
      Object.assign(row, { state: 'released' });
      return row;
    },
    async hostCoverage() {
      events.push('coverage_hold');
    },
  };
  return {
    ledger,
    host,
    intent,
    row,
    docket,
    requestKey,
    events,
    id,
    loseCreate: () => {
      lostCreate = true;
    },
    failDown: () => {
      failDown = true;
    },
    failStart: () => {
      failStart = true;
    },
    failReceipt: () => {
      failReceipt = true;
    },
    holdReceipt: () => {
      holdReceipt = true;
    },
    observation: () => container,
  };
}

it('records an exact host receipt before starting, then releases after Compose down', async () => {
  const f = fixture();
  const started = await source.startDockerE2e({
    docket: f.docket,
    ledger: f.ledger,
    host: f.host,
    intent: f.intent,
    requestKey: f.requestKey,
  });
  expect(started).toMatchObject({
    container_id: f.id,
    resource_id: 'rrg_194_container',
    coverage_hold: false,
  });
  expect(f.events).toEqual(['intent', 'create', 'receipt', 'start']);
  expect(f.row.identity).toMatchObject({ kind: 'container', container_id: f.id });
  await source.stopDockerE2e({ docket: f.docket, host: f.host, started });
  expect(f.events).toEqual(['intent', 'create', 'receipt', 'start', 'down', 'release']);
});

it.each(['failed', 'held'] as const)(
  'finishes verified down without release when the staged receipt is %s',
  async (receiptResult) => {
    const f = fixture();
    if (receiptResult === 'failed') f.failReceipt();
    else f.holdReceipt();
    const started = await source.startDockerE2e({
      docket: f.docket,
      ledger: f.ledger,
      host: f.host,
      intent: f.intent,
      requestKey: f.requestKey,
    });
    expect(started).toMatchObject({
      resource_id: 'rrg_194_container',
      exact: false,
      coverage_hold: true,
    });
    await source.stopDockerE2e({ docket: f.docket, host: f.host, started });
    expect(f.events).toEqual([
      'intent',
      'create',
      'receipt',
      'coverage_hold',
      'start',
      'down',
      'outcome',
    ]);
    expect(f.events).not.toContain('release');
    expect(f.row).toMatchObject({ state: 'unknown', custody: 'held' });
    expect(f.observation()).toBeNull();
  },
);

it('reconciles a lost create response by the request label without creating twice', async () => {
  const f = fixture();
  f.loseCreate();
  const started = await source.startDockerE2e({
    docket: f.docket,
    ledger: f.ledger,
    host: f.host,
    intent: f.intent,
    requestKey: f.requestKey,
  });
  expect(started.coverage_hold).toBe(false);
  expect(f.events).toEqual(['intent', 'create', 'receipt', 'start']);
});

it('shows a failed build and allows a new request after proving no container was created', async () => {
  const f = fixture();
  const firstKey = f.requestKey;
  const secondKey = 'request_container_second_12345678';
  const rows = new Map<string, Record<string, unknown>>();
  const events: string[] = [];
  let builds = 0;
  const docker = async (args: string[], env: Record<string, string> = {}) => {
    if (args[0] === 'info') return 'docker-engine-1';
    if (args[0] === 'ps') {
      const filter = args[args.indexOf('--filter') + 1] ?? '';
      if (filter.startsWith('name=') || filter === 'label=com.docker.compose.project=docket-e2e')
        return [...rows.values()].map((row) => row.Id).join('\n');
      return rows.get(filter.slice(`label=${source.E2E_REQUEST_LABEL}=`.length))?.Id ?? '';
    }
    if (args[0] === 'inspect')
      return JSON.stringify([...rows.values()].filter((row) => row.Id === args.at(-1)));
    if (args[0] === 'compose' && args.includes('create')) {
      builds++;
      if (builds === 1)
        throw Object.assign(new Error('docker_unavailable'), {
          diagnostic: 'build_failed',
          outputTail: 'failed to solve: missing build input',
        });
      const key = env.DOCKET_E2E_REQUEST_KEY;
      if (!key) throw new Error('missing request key');
      rows.set(key, {
        Id: f.id,
        Name: '/docket-e2e',
        Created: '2026-12-09T18:00:00Z',
        Config: {
          Image: 'docket:e2e',
          Env: ['DOCKET_SEED=sample'],
          Labels: {
            [source.E2E_REQUEST_LABEL]: key,
            'com.docker.compose.project': 'docket-e2e',
            'com.docker.compose.service': 'docket',
          },
        },
        Mounts: [{ Name: 'docket-e2e-data', Destination: '/data' }],
        State: { Status: 'created' },
      });
      return '';
    }
    if (args[0] === 'start') return '';
    throw new Error(`unexpected fake Docker command: ${args[0]}`);
  };
  const host = source.createDockerHost({ docker, composeFiles: ['base', 'e2e'] });
  const docket = {
    async intent(intent: { request_key: string }) {
      events.push('intent');
      return {
        resource: {
          ...f.row,
          id: `rrg_${intent.request_key}`,
          request_key: intent.request_key,
          state: 'pending',
        },
        created: true,
      };
    },
    async hostOutcome(_id: string, body: { outcome: string }) {
      events.push(`outcome:${body.outcome}`);
      return { state: body.outcome };
    },
    async hostReceipt(_id: string, body: { identity: unknown }) {
      events.push('receipt');
      return { id: _id, state: 'active', custody: 'exact', identity: body.identity };
    },
  };
  const warned: string[] = [];
  const oldWarn = console.warn;
  console.warn = (...parts: unknown[]) => warned.push(parts.join(' '));
  try {
    await expect(
      source.startDockerE2e({
        docket,
        ledger: f.ledger,
        host,
        intent: f.intent,
        requestKey: firstKey,
      }),
    ).rejects.toMatchObject({ diagnostic: 'build_failed' });
    expect(warned.join('\n')).toContain('failed to solve: missing build input');
    expect((await f.ledger.read(firstKey))?.phase).toBe('no_container');
    expect(events).toContain('outcome:failed');
    const started = await source.startDockerE2e({
      docket,
      ledger: f.ledger,
      host,
      intent: { ...f.intent, request_key: secondKey },
      requestKey: secondKey,
    });
    expect(started.exact).toBe(true);
    expect(builds).toBe(2);
  } finally {
    console.warn = oldWarn;
  }
});

it('retains only a bounded redacted tail of both Docker build streams', async () => {
  const secret = 'super-private-value';
  const request = 'req_veryprivate12345678';
  const stdout = `${Array.from({ length: 80 }, (_, i) => `build line ${i}`).join('\n')}\nstdout marker ${secret}`;
  const stderr = `failed to solve: missing input\nAPI_TOKEN=unlistedsecret\nAuthorization: Bearer abc.def.123\nCookie: session=private123; path=/\nregistry https://user:password@example.test/image\nrequest ${request}`;
  const execute = (
    _file: string,
    _args: string[],
    _options: unknown,
    callback: (error: Error, stdout: string, stderr: string) => void,
  ) => callback(new Error('Docker failed'), stdout, stderr);
  const failure = await source
    .dockerCall(
      ['compose', 'create', '--build'],
      { BUILD_SECRET: secret, DOCKET_E2E_REQUEST_KEY: request },
      30_000,
      execute,
    )
    .then(
      () => null,
      (error: unknown) => error,
    );
  expect(failure).toMatchObject({ diagnostic: 'build_failed' });
  const tail = (failure as { outputTail: string }).outputTail;
  expect(tail).toContain('failed to solve: missing input');
  expect(tail).toContain('stdout marker [REDACTED]');
  expect(tail).not.toContain(secret);
  expect(tail).not.toContain(request);
  expect(tail).not.toContain('unlistedsecret');
  expect(tail).not.toContain('abc.def.123');
  expect(tail).not.toContain('private123');
  expect(tail).not.toContain('user:password');
  expect(tail.length).toBeLessThanOrEqual(4096);
  expect(tail.split('\n').length).toBeLessThanOrEqual(40);
});

it('keeps a failed build held when label inspection cannot prove absence', async () => {
  const f = fixture();
  let creates = 0;
  let inspections = 0;
  const host = {
    ...f.host,
    async createContainer() {
      creates++;
      throw Object.assign(new Error('docker_unavailable'), { diagnostic: 'build_failed' });
    },
    async inspectContainer() {
      if (++inspections === 1) throw new Error('Docker inspection failed');
      return null;
    },
  };
  await expect(
    source.startDockerE2e({
      docket: f.docket,
      ledger: f.ledger,
      host,
      intent: f.intent,
      requestKey: f.requestKey,
    }),
  ).rejects.toMatchObject({ code: 'container_outcome_unknown' });
  expect((await f.ledger.read(f.requestKey))?.phase).toBe('action_started');
  expect(f.row.state).toBe('unknown');
  expect(creates).toBe(1);
});

it('runs with a named coverage hold when Docket is unreachable', async () => {
  const f = fixture();
  const started = await source.startDockerE2e({
    docket: {
      ...f.docket,
      intent: async () => {
        throw new Error('unreachable');
      },
    },
    ledger: f.ledger,
    host: f.host,
    intent: f.intent,
    requestKey: f.requestKey,
  });
  expect(started).toMatchObject({
    resource_id: null,
    coverage_hold: true,
    hold_reason: 'register_unavailable',
  });
  expect(f.events).toEqual(['create', 'coverage_hold', 'start']);
  await source.stopDockerE2e({ docket: f.docket, host: f.host, started });
  expect(f.events.at(-1)).toBe('down');
});

it('reads the fallback request label after a lost Compose response', async () => {
  const f = fixture();
  f.loseCreate();
  const started = await source.startDockerE2e({
    docket: {
      ...f.docket,
      intent: async () => {
        throw new Error('unreachable');
      },
    },
    ledger: f.ledger,
    host: f.host,
    intent: f.intent,
    requestKey: f.requestKey,
  });
  expect(started.coverage_hold).toBe(true);
  expect(f.events).toEqual(['create', 'coverage_hold', 'start']);
});

it('removes its exact container if start fails', async () => {
  const f = fixture();
  f.failStart();
  await expect(
    source.startDockerE2e({
      docket: f.docket,
      ledger: f.ledger,
      host: f.host,
      intent: f.intent,
      requestKey: f.requestKey,
    }),
  ).rejects.toMatchObject({ code: 'container_start_failed' });
  expect(f.events).toEqual(['intent', 'create', 'receipt', 'start', 'down', 'release']);
});

it('never starts a protected, collided or unknown container', async () => {
  const f = fixture();
  await expect(
    source.startDockerE2e({
      docket: f.docket,
      ledger: f.ledger,
      host: { ...f.host, protectedContainer: () => true },
      intent: f.intent,
      requestKey: f.requestKey,
    }),
  ).rejects.toMatchObject({ code: 'protected_identity' });
  expect(f.events).toEqual([]);
  const started = await source.startDockerE2e({
    docket: f.docket,
    ledger: f.ledger,
    host: f.host,
    intent: f.intent,
    requestKey: f.requestKey,
  });
  const unknown = { ...started, container_id: 'b'.repeat(64) };
  await expect(
    source.stopDockerE2e({ docket: f.docket, host: f.host, started: unknown }),
  ).rejects.toMatchObject({ code: 'container_identity_unknown' });
  expect(f.events).not.toContain('down');
  expect(
    await source.verifyDockerContainer(
      {
        ...f.observation(),
        Name: '/docket',
      },
      { intent: f.intent, host: f.host, requireCreated: false },
    ),
  ).toBeNull();
  expect(
    await source.verifyDockerContainer(
      {
        ...f.observation(),
        Mounts: [{ Name: 'docket-data', Destination: '/data' }],
      },
      { intent: f.intent, host: f.host, requireCreated: false },
    ),
  ).toBeNull();
});

it('holds the resource row and coverage if teardown fails', async () => {
  const f = fixture();
  const started = await source.startDockerE2e({
    docket: f.docket,
    ledger: f.ledger,
    host: f.host,
    intent: f.intent,
    requestKey: f.requestKey,
  });
  f.failDown();
  await expect(
    source.stopDockerE2e({ docket: f.docket, host: f.host, started }),
  ).rejects.toMatchObject({ code: 'container_teardown_held' });
  expect(f.row).toMatchObject({ state: 'unknown', custody: 'held' });
  expect(f.events.at(-1)).toBe('coverage_hold');
  expect(f.events).not.toContain('release');
});

it('holds the exact row if Docker inspection fails before teardown', async () => {
  const f = fixture();
  const started = await source.startDockerE2e({
    docket: f.docket,
    ledger: f.ledger,
    host: f.host,
    intent: f.intent,
    requestKey: f.requestKey,
  });
  await expect(
    source.stopDockerE2e({
      docket: f.docket,
      host: {
        ...f.host,
        inspectContainer: async () => {
          throw new Error('Docker unavailable');
        },
      },
      started,
    }),
  ).rejects.toMatchObject({ code: 'container_teardown_held' });
  expect(f.row).toMatchObject({ state: 'unknown', custody: 'held' });
  expect(f.events).not.toContain('down');
});

it('counts unregistered Docker incarnations while excluding protected service names', async () => {
  const ownedId = 'a'.repeat(64);
  const unknownId = 'b'.repeat(64);
  const docket = {
    hostList: async () => ({
      rows: [
        {
          kind: 'container',
          state: 'active',
          custody: 'exact',
          identity: {
            host: 'local',
            engine: `eng_${createHash('sha256').update('docker-engine-1').digest('hex').slice(0, 32)}`,
            container_id: ownedId,
          },
        },
      ],
      next_cursor: null,
    }),
  };
  const docker = async (args: string[]) =>
    args[0] === 'info'
      ? 'docker-engine-1'
      : `${ownedId}|docket-e2e\n${unknownId}|other\n${'c'.repeat(64)}|docket\n${'d'.repeat(64)}|docket-dev`;
  expect(await source.inventoryContainers({ docket }, { docker })).toEqual({
    complete: false,
    unmatched_count: 1,
  });
});
