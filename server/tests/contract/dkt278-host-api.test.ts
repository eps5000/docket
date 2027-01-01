// DKT-757: the runner's machine list for idle checks, and a machine report's reason on its row.
// DKT-787: the runner's box presets, in a heartbeat header, kept as the local machine's fact.
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import {
  BOX_PRESET_HEADER,
  BOX_PRESET_KEYS,
  BOX_PRESET_LIMITS,
  boxPresetSchema,
} from '@docket/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { insertProject } from '../helpers.js';
import { createTestServer, type TestServer } from '../integration/harness.js';

const capability = 'host_test_capability_1234567890123456';
let server: TestServer;
let sequence = 0;

function setUp(env: Record<string, string> = {}) {
  server = createTestServer({ env: { DOCKET_HOST_RECEIPT_KEY: capability, ...env } });
  const db = server.runtime.db.sqlite;
  for (const key of ['RCP', 'OPS', 'OLD']) insertProject(server.runtime.db, key);
  const settings = db.prepare(
    'UPDATE worker_settings SET started_by = ?, role_agents_json = ? WHERE project_key = ?',
  );
  settings.run('docket', JSON.stringify({ implementer: 'codex', reviewer: 'claude' }), 'RCP');
  settings.run('docket', JSON.stringify({ implementer: 'codex', verifier: 'qwen' }), 'OPS');
  // Orca starts this project's workers: Docket never checks its agents.
  settings.run('orca', JSON.stringify({ implementer: 'gemini' }), 'OLD');
  const machine = db.prepare(
    'INSERT INTO worker_machines (id,project_key,name,kind,config_json,slots,sort) VALUES (?,?,?,?,?,?,?)',
  );
  const cloud = ['create', 'reach', 'list', 'delete'].map((kind) => [
    kind,
    ['fakecloud', kind, ...(kind === 'list' ? [] : ['{name}'])],
  ]);
  const rows: [string, string | null, string, string, object, number | null][] = [
    ['wm_local', null, 'This PC', 'local', {}, null],
    ['wm_home', null, 'Home', 'ssh', { target: 'homebox', work_dir: '/srv/workers' }, 2],
    ['wm_rcp', 'RCP', 'RCP box', 'box', { provider: 'fakecloud', ...Object.fromEntries(cloud) }, 1],
    ['wm_old', 'OLD', 'Old', 'ssh', { target: 'oldbox', work_dir: '/w' }, 1],
  ];
  rows.forEach(([id, project, name, kind, config, slots], sort) =>
    machine.run(id, project, name, kind, JSON.stringify(config), slots, sort),
  );
}
afterEach(async () => server.cleanup());

const host = { 'x-docket-host-capability': capability };
async function heartbeat(machines: unknown[], headers: Record<string, string> = {}) {
  const response = await server.request('/agent/workers/heartbeat', {
    method: 'POST',
    headers: { ...host, 'content-type': 'application/json', ...headers },
    body: JSON.stringify({
      idempotency_key: `hb-${++sequence}`,
      runner_id: 'runner-757',
      machines,
      workers: [],
    }),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}
async function stored(id: string) {
  const response = await server.request('/api/worker-machines');
  const { machines } = (await response.json()) as {
    machines: { id: string; state: string; facts: Record<string, unknown> }[];
  };
  return machines.find((machine) => machine.id === id)!;
}

describe('GET /agent/workers/machines', () => {
  beforeEach(() => setUp());

  it('lists every machine with its config and the role agents to check, and nothing else', async () => {
    const response = await server.request('/agent/workers/machines', { headers: host });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { machines: Record<string, unknown>[] };
    expect(Object.keys(body)).toEqual(['machines']);
    expect(body.machines.map((machine) => Object.keys(machine).sort())).toEqual(
      body.machines.map(() => ['agents', 'config', 'id', 'kind', 'name', 'project_key']),
    );
    expect(body.machines).toEqual([
      { id: 'wm_local', name: 'This PC', kind: 'local', project_key: null, config: {}, agents: [] },
      {
        id: 'wm_home',
        name: 'Home',
        kind: 'ssh',
        project_key: null,
        config: { target: 'homebox', work_dir: '/srv/workers' },
        // A shared machine checks the role agents of every project that Docket starts workers for.
        agents: ['claude', 'codex', 'qwen'],
      },
      {
        id: 'wm_rcp',
        // Its name, as Settings shows it, goes into a box provider's reason.
        name: 'RCP box',
        kind: 'box',
        project_key: 'RCP',
        config: expect.objectContaining({ provider: 'fakecloud', list: ['fakecloud', 'list'] }),
        agents: ['claude', 'codex'],
      },
      // Its project's workers are Orca's: nothing to check there.
      {
        id: 'wm_old',
        name: 'Old',
        kind: 'ssh',
        project_key: 'OLD',
        config: expect.any(Object),
        agents: [],
      },
    ]);
  });

  it('is refused without host authentication', async () => {
    expect((await server.request('/agent/workers/machines')).status).toBe(403);
    expect(
      (
        await server.request('/agent/workers/machines', {
          headers: { 'x-docket-host-capability': 'wrong_capability_123456789012345678' },
        })
      ).status,
    ).toBe(403);
  });
});

describe('GET /agent/workers/machines in protected mode', () => {
  beforeEach(() => setUp({ DOCKET_PROTECTED_MODE: 'on' }));

  it('answers the runner with host authentication, and nobody without it', async () => {
    const response = await server.request('/agent/workers/machines', { headers: host });
    expect(response.status).toBe(200);
    expect(((await response.json()) as { machines: unknown[] }).machines).toHaveLength(4);
    expect((await server.request('/agent/workers/machines')).status).not.toBe(200);
  });
});

describe("a machine report's reason", () => {
  beforeEach(() => setUp());

  it('is stored on the machine row, cleared by a report without one, and never in provider health', async () => {
    const health = () =>
      server.runtime.db.sqlite
        .prepare('SELECT COUNT(*) AS n FROM worker_provider_health')
        .get() as {
        n: number;
      };
    const before = health().n;
    const sent = await heartbeat([
      {
        id: 'wm_home',
        state: 'unavailable',
        reason: "Can't reach homebox over SSH.",
        facts: {},
      },
      {
        id: 'wm_rcp',
        state: 'unavailable',
        reason: "The box provider fakecloud's list command didn't print a list of boxes.",
        facts: {},
      },
    ]);
    expect(sent.status).toBe(200);
    expect(await stored('wm_home')).toMatchObject({
      state: 'unavailable',
      facts: { reason: "Can't reach homebox over SSH." },
    });
    expect((await stored('wm_rcp')).facts.reason).toMatch(/list command/);
    expect(health().n).toBe(before);

    await heartbeat([{ id: 'wm_home', state: 'ready', facts: { free_memory_mb: 3072 } }]);
    const home = await stored('wm_home');
    expect(home.state).toBe('ready');
    expect(home.facts).toEqual({ free_memory_mb: 3072 });
  });

  it('is stored masked', async () => {
    // A made-up token in the shape of a GitHub one, as an agent might print it.
    const token = `ghp_${'Fake0123456789'.repeat(2)}`;
    const sent = await heartbeat([
      {
        id: 'wm_home',
        state: 'unavailable',
        reason: `codex didn't start on homebox: bad token ${token}`,
        facts: {},
      },
    ]);
    expect(sent.status).toBe(200);
    const reason = (await stored('wm_home')).facts.reason as string;
    expect(reason).toContain('[masked secret]');
    expect(reason).not.toContain(token);
  });

  it('is refused beside a machine that works', async () => {
    expect(
      (await heartbeat([{ id: 'wm_home', state: 'ready', reason: 'Fine.', facts: {} }])).status,
    ).toBe(400);
  });

  it('is bounded like any runner text', async () => {
    expect(
      (
        await heartbeat([
          { id: 'wm_home', state: 'unavailable', reason: 'x'.repeat(301), facts: {} },
        ])
      ).status,
    ).toBe(400);
    expect(
      (await heartbeat([{ id: 'wm_home', state: 'unavailable', reason: '', facts: {} }])).status,
    ).toBe(400);
  });
});

describe('the runner’s box presets (DKT-787)', () => {
  beforeEach(() => setUp());
  const SECRET = `ghp_${'Made0Up1Token2'.repeat(3)}`;
  const namespace = {
    name: 'namespace',
    provider: 'namespace',
    create: ['devbox', 'create', '--name', '{name}'],
    reach: ['devbox', 'configure-ssh', '{name}'],
    list: ['devbox', 'list', '--output', 'json'],
    delete: ['devbox', 'delete', '{name}', '--force'],
    stop: ['devbox', 'stop', '{name}', '--force'],
    stop_keeps_files: true,
    target: '{name}.devbox.namespace',
    work_dir: '/workspaces/workers',
    slots: 3,
    hourly_price_usd: 0.24,
    weekly_cap_usd: 20,
  };
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const presetsHeader = (value: unknown) => ({ [BOX_PRESET_HEADER]: encode(value) });
  async function listed() {
    const response = await server.request('/api/workers?project=RCP');
    expect(response.status).toBe(200);
    const text = await response.text();
    const { machines } = JSON.parse(text) as {
      machines: { id: string; facts: Record<string, unknown> }[];
    };
    return { text, local: machines.find((machine) => machine.id === 'wm_local')! };
  }

  it('reach GET /api/workers as the local machine’s box_presets fact', async () => {
    expect(BOX_PRESET_HEADER).toBe('x-docket-runner-box-presets');
    const sent = await heartbeat([], presetsHeader([namespace]));
    expect(sent.status).toBe(200);
    expect((await listed()).local.facts.box_presets).toEqual([namespace]);
    // Only the runner's own PC: no other machine gets them.
    for (const id of ['wm_home', 'wm_rcp'])
      expect((await stored(id)).facts.box_presets).toBe(undefined);
  });

  it('keeps only allow-listed keys, stores a secret-shaped value masked, and never shows it', async () => {
    const leaky = {
      ...namespace,
      name: 'leaky',
      create: ['devbox', 'create', '{name}', '--token', SECRET],
      api_key: 'an-unknown-key-made-up-value',
      name_prefix: 'not-on-the-list',
    };
    expect((await heartbeat([], presetsHeader([leaky]))).status).toBe(200);
    const { text, local } = await listed();
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain('an-unknown-key-made-up-value');
    const [kept] = local.facts.box_presets as Record<string, unknown>[];
    expect(
      Object.keys(kept!).every((key) => (BOX_PRESET_KEYS as readonly string[]).includes(key)),
    ).toBe(true);
    expect(kept!.create).toEqual(['devbox', 'create', '{name}', '--token', '[masked secret]']);
    const row = server.runtime.db.sqlite
      .prepare("SELECT facts_json FROM worker_machines WHERE id = 'wm_local'")
      .get() as { facts_json: string };
    expect(row.facts_json).not.toContain(SECRET);
    expect(row.facts_json).not.toContain('api_key');
  });

  it('drops a preset outside its bounds, and keeps at most ten', async () => {
    // Small presets, so that all of them fit in one header.
    const small = { provider: 'c', create: ['c'], reach: ['c'], list: ['c'], delete: ['c'] };
    const many = Array.from({ length: 12 }, (_, i) => ({ ...small, name: `p${i}` }));
    const wrong = [
      { ...small, name: 'long', create: ['c', 'x'.repeat(501)] },
      { ...small, name: 'slots', slots: 0 },
      { ...small, name: 'keeps', stop_keeps_files: 'yes' },
      { ...small, name: 'nolist', list: [] },
    ];
    const sent = presetsHeader([...wrong, ...many]);
    expect(sent[BOX_PRESET_HEADER]!.length).toBeLessThan(8192);
    await heartbeat([], sent);
    const names = ((await listed()).local.facts.box_presets as { name: string }[]).map(
      (preset) => preset.name,
    );
    expect(names).toEqual(many.slice(0, 10).map((preset) => preset.name));
  });

  it('an older runner sends none: nothing is stored, and what was stored stays', async () => {
    await heartbeat([]);
    expect((await listed()).local.facts).not.toHaveProperty('box_presets');
    await heartbeat([], presetsHeader([namespace]));
    await heartbeat([]);
    expect((await listed()).local.facts.box_presets).toEqual([namespace]);
    // An empty list is said, and stored.
    await heartbeat([], presetsHeader([]));
    expect((await listed()).local.facts.box_presets).toEqual([]);
  });

  it('a report of This PC keeps them, as it keeps the GitHub token projects', async () => {
    await heartbeat([], presetsHeader([namespace]));
    await heartbeat([{ id: 'wm_local', state: 'ready', facts: { free_memory_mb: 2048 } }]);
    expect((await listed()).local.facts).toMatchObject({
      free_memory_mb: 2048,
      box_presets: [namespace],
    });
  });

  it('a header that is too long or not JSON is ignored, and the heartbeat accepted', async () => {
    await heartbeat([], presetsHeader([namespace]));
    const tooLong = encode([
      { ...namespace, setup: ['s'.repeat(400), ...Array(29).fill('x'.repeat(200))] },
    ]);
    expect(tooLong.length).toBeGreaterThan(8192);
    // Plain base64 (+, / or = padding) is not base64url: ignored, though Node would decode it.
    let plain = '';
    for (let i = 0; !/[+/=]/.test(plain); i++)
      plain = Buffer.from(JSON.stringify([{ ...namespace, name: `p${i}` }])).toString('base64');
    expect(Buffer.from(plain, 'base64url').toString('utf8')).toContain('"name":"p');
    for (const value of ['not base64 json!', encode({ not: 'a list' }), tooLong, plain]) {
      const sent = await heartbeat([], { [BOX_PRESET_HEADER]: value });
      expect(sent.status).toBe(200);
      expect((await listed()).local.facts.box_presets).toEqual([namespace]);
    }
  });

  it('has the same allow-list as the runner', async () => {
    const runner = (await import(
      pathToFileURL(
        `${process.cwd().replace(/[\\/]server$/, '')}/tools/docket-chats/lib/workers/boxes.mjs`,
      ).href
    )) as {
      BOX_PRESET_KEYS: string[];
      BOX_PRESET_HEADER: string;
      BOX_PRESET_LIMITS: object;
      presetValueOk: (key: string, value: unknown) => boolean;
    };
    expect([...runner.BOX_PRESET_KEYS]).toEqual([...BOX_PRESET_KEYS]);
    expect(runner.BOX_PRESET_HEADER).toBe(BOX_PRESET_HEADER);
    expect(runner.BOX_PRESET_LIMITS).toEqual(BOX_PRESET_LIMITS);
    // Each key's bounds: the runner keeps a value exactly when Docket's schema takes it.
    const text = (n: number) => 'a'.repeat(n);
    const probes: unknown[] = [
      ...[0, 1, 60, 61, 100, 101, 200, 201, 1000, 1001].map(text),
      ...[[], [''], ['a'], Array(30).fill('a'), Array(31).fill('a'), [text(500)], [text(501)]],
      ...[true, false, 'yes', null, -1, 0, 0.24, 1, 1.5, 100, 101, 100000, 100001, Infinity],
    ];
    const shape = boxPresetSchema.shape as Record<
      string,
      { safeParse(v: unknown): { success: boolean } }
    >;
    for (const key of BOX_PRESET_KEYS)
      for (const value of probes)
        expect(
          runner.presetValueOk(key, value),
          `${key} ${JSON.stringify(value)?.slice(0, 40)}`,
        ).toBe(shape[key]!.safeParse(value).success);
  });
});

it('DKT-765 only saved times on the local machine survive the heartbeat', async () => {
  setUp();
  const header = 'x-docket-runner-provider-keys';
  const report = (value: unknown) =>
    heartbeat([], { [header]: Buffer.from(JSON.stringify(value)).toString('base64url') });
  const runner = (await import(
    pathToFileURL(
      `${process.cwd().replace(/[\\/]server$/, '')}/tools/docket-chats/lib/workers/credentials.mjs`,
    ).href
  )) as {
    saveProviderKey(home: string, provider: string, key: string): Promise<void>;
    createCredentials(options: { home: string }): {
      providerKeyStatus(): Promise<{ daytona: { saved_at: string } }>;
    };
  };
  const key = randomUUID();
  const home = server.dataDir + '-runner';
  await runner.saveProviderKey(home, 'daytona', key);
  const status = await runner.createCredentials({ home }).providerKeyStatus();
  expect(JSON.stringify(status).includes(key)).toBe(false);
  await report(status);
  const response = await server.request('/api/workers');
  const { machines } = (await response.json()) as {
    machines: { id: string; facts: Record<string, unknown> }[];
  };
  expect(machines.find((m) => m.id === 'wm_local')?.facts.provider_keys).toEqual(status);
  expect((await stored('wm_home')).facts.provider_keys).toBeUndefined();
  await heartbeat([{ id: 'wm_local', state: 'ready', facts: { load: 1 } }]);
  expect((await stored('wm_local')).facts.provider_keys).toEqual(status);
  for (const bad of [
    { daytona: { ...status.daytona, key } },
    { daytona: { ...status.daytona, accepted: 'false' } },
    { daytona: { saved_at: 'yesterday' } },
    { '../x': status.daytona },
    { dtn_fake: status.daytona },
  ]) {
    await report(bad);
    expect((await stored('wm_local')).facts.provider_keys).toEqual(status);
  }
  expect(server.runtime.db.sqlite.serialize().includes(Buffer.from(key))).toBe(false);
  expect((await (await server.request('/api/workers')).text()).includes(key)).toBe(false);
  for (const accepted of [false, true]) {
    const observed = { daytona: { ...status.daytona, accepted } };
    await report(observed);
    expect((await stored('wm_local')).facts.provider_keys).toEqual(observed);
  }
  await report({});
  expect((await stored('wm_local')).facts.provider_keys).toEqual({});
});
