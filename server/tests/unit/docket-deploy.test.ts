import { readFileSync } from 'node:fs';
/**
 * docket-deploy (DKT-103, DKT-100 US1): the staged deploy, against a fake host.
 * Every command, HTTP request, file and clock read goes through a fake `sys`, so
 * no test can reach Docker, GitHub or a running Docket. Each gate the scratchpad
 * scripts applied is turned red here and must hold before production changes.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const TOOL = join(ROOT, 'tools', 'docket-deploy');
const load = (p: string) => import(/* @vite-ignore */ pathToFileURL(join(TOOL, p)).href);

const { runDeploy } = await load('lib/deploy.mjs');
const { loadConfig, describeConfig } = await load('lib/config.mjs');
const { toolsFrom, migrationsFrom } = await load('lib/expect.mjs');
const { main, parseArgs } = await load('docket-deploy.mjs');
const { RETENTION_CHECK } = await load('lib/backup.mjs');
const { OPEN_DEV_BOXES_JS } = await load('lib/dev-stage.mjs');

const SHA = '9418ac5'.padEnd(40, 'e');
const DIGEST = 'sha256:' + 'b'.repeat(64);
const OLD_DIGEST = 'sha256:' + 'c'.repeat(64);
const REF = `ghcr.io/eps5000/docket@${DIGEST}`;
const OWN = 'run_01M8N2H5D2EP6R9XX76S4B2VET';
const START = Date.parse('2026-11-30T03:00:00.000Z');
const COMPOSE_DIR = 'C:/Docket/docker';
const CONFIG = 'C:/cfg/config.json';
const PROD_CONTAINER_ID = 'prod-container-1';

type Census = {
  open: { item_id: string; id: string; is_lead: number; state: string }[];
  parked: { item_id: string; id: string; is_lead: number; version: number }[];
  leases: { part_key: string; item_id: string; run_id: string | null; expires_at: string }[];
  writes: { at: string; type: string; item_id: string; run_id: string | null }[];
  restarted: { item_id: string; id: string }[];
  own: { id: string; item_id: string; state: string; end_reason: string | null } | null;
  migrations: number;
  items: number;
};

const baseCensus = (): Census => ({
  open: [],
  parked: [
    { item_id: 'GF-1', id: 'run_P1', is_lead: 1, version: 3 },
    { item_id: 'GF-2', id: 'run_P2', is_lead: 1, version: 7 },
  ],
  leases: [],
  writes: [],
  restarted: [],
  own: null,
  migrations: 30,
  items: 120,
});

/** The host of the test running now, so hooks can change it mid-run. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const hostRef: { h?: any } = {};

const TOOLS = Array.from({ length: 58 }, (_, i) => `tool_${i}`);
TOOLS[0] = 'get_digest';
TOOLS[1] = 'propose_resolution';

/** A fake host. `h` holds every knob; tests change it, including mid-run through hooks. */
function fakeHost(over: Record<string, unknown> = {}) {
  const h = {
    platform: 'win32',
    clock: START,
    out: [] as string[],
    calls: [] as string[],
    files: {
      [CONFIG]: JSON.stringify({ composeDir: COMPOSE_DIR, stateDir: 'C:/state' }),
      [`${COMPOSE_DIR}/compose.override.yaml`]: 'services: {}\n',
    } as Record<string, string>,
    written: {} as Record<string, string>,
    head: SHA,
    previousManifest: { commit: SHA, tools: 58, migrations: 31 },
    previousTools: TOOLS,
    previousRelay: TOOLS,
    restoredRelay: null as string[] | null,
    sessions: new Map<string, string>(),
    relay: null as string[] | null,
    failRelay: false,
    sameSession: false,
    catalog: TOOLS,
    ci: [
      { name: 'ci', status: 'completed', conclusion: 'success' },
      { name: 'image', status: 'completed', conclusion: 'success' },
    ] as { name: string; status: string; conclusion: string }[],
    ghFails: false,
    digest: DIGEST as string | null,
    live: `ghcr.io/eps5000/docket@${OLD_DIGEST}`,
    containerId: PROD_CONTAINER_ID,
    journal: JSON.stringify({ entries: Array.from({ length: 31 }, (_, i) => ({ idx: i })) }) as
      string | null,
    snapshot:
      "  it('lists exactly 58 tools, in MCP_SPEC §5 order', () => {\n    expect(tools).toHaveLength(58);\n",
    imageManifest: {
      version: '0.1.0',
      commit: SHA,
      migrations: 31,
      tools: 58,
      min_updater: '0.1.0',
    } as object | null,
    freeKb: (4 * 1024 * 1024) as number | null,
    procs: [{ Name: 'node.exe', CommandLine: 'node x.js' }] as {
      Name: string;
      CommandLine: string;
    }[],
    containers: ['docket', 'docket-dev'],
    census: baseCensus(),
    /** Called on each census read with the read number; may replace `h.census`. */
    onCensus: (_n: number) => {},
    censusReads: 0,
    ready: true,
    readyThrows: false,
    composeImages: REF,
    composeVolumes: [
      { source: 'docket-data', target: '/data' },
      { source: 'C:/code', target: '/host-code' },
    ],
    pullOk: true,
    repoDigests: `["${REF}"]`,
    backups: ['docket-2026-11-29.tar.gz'],
    pruneBackups: [] as string[],
    backupKeepDays: 14,
    backupOk: true,
    stageArchiveBytes: 4096,
    removed: [] as string[],
    volumeInfo: {
      Name: 'docket-data',
      Driver: 'local',
      Mountpoint: 'C:/docker/volumes/docket-data/_data',
      Options: null,
    },
    containerMounts: [{ Type: 'volume', Name: 'docket-data', Destination: '/data' }],
    receipt:
      '{"volume":{"last_error":null,"last_archive":"docket-20261130-0300.tar.gz","last_success_at":"2026-11-30T03:00:00.000Z"}}',
    loseBackup: false,
    devMigrations: 31,
    devItems: 120,
    devTools: TOOLS,
    devProjects: [{ key: 'DKT' }],
    devLog: '{"level":30,"msg":"ok"}',
    devRestarts: '0',
    devReady: true,
    /** Paths the dev restore's ownership check reports as not owned by 10001 (DKT-150). */
    devNotOwned: [] as string[],
    devCopyOk: true,
    /** DKT-750: dev's instance and its boxes that its runner hasn't reported deleted. */
    devBoxes: { instance: 'bbbbbbbb', boxes: [] as string[] } as object | null,
    upOk: true,
    swapped: false,
    rollingBack: false,
    afterImage: REF,
    afterRestarts: '0',
    afterTools: TOOLS,
    afterMigrations: 31,
    onSwap: () => {},
    health: (_n: number) => 200 as number | 'throw',
    healthReads: 0,
    ...over,
  };
  hostRef.h = h;
  const preSwapCensus = structuredClone(h.census);

  const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
  const fail = (stderr = 'boom') => ({ code: 1, stdout: '', stderr });

  async function run(cmd: string, args: string[]) {
    const line = `${cmd} ${args.join(' ')}`;
    h.calls.push(line);
    if (cmd === 'gh') {
      if (h.ghFails) return fail('gh: not logged in');
      if (args[0] === 'api' && args[1]!.includes('/commits/')) return ok(h.head + '\n');
      if (args[0] === 'run') return ok(JSON.stringify(h.ci));
      if (line.includes('_journal.json')) return h.journal === null ? fail('404') : ok(h.journal);
      if (line.includes('tools-list.json'))
        return ok(JSON.stringify(h.catalog.map((name) => ({ name }))));
      if (line.includes('snapshot.test.ts')) return ok(h.snapshot);
    }
    if (cmd === 'powershell.exe') {
      const c = args[args.length - 1] ?? '';
      if (c.includes('FreePhysicalMemory'))
        return h.freeKb === null ? fail('CIM') : ok(`${h.freeKb}\n`);
      if (c.includes('Win32_Process')) return ok(JSON.stringify(h.procs));
    }
    if (cmd === 'ps') return ok(h.procs.map((p) => `${p.Name} ${p.CommandLine}`).join('\n'));
    if (cmd === 'docker') {
      const [a0, a1] = args;
      if (a0 === 'buildx') return h.digest ? ok(`"${h.digest}"\n`) : fail('not found');
      if (a0 === 'ps' && a1 === '--filter') return ok();
      if (a0 === 'ps' && a1 === '--format') return ok(h.containers.join('\n'));
      if (a0 === 'ps' && a1 === '-a') return ok(h.containers.join('\n'));
      if (a0 === 'volume' && a1 === 'inspect') return ok(JSON.stringify(h.volumeInfo));
      if (a0 === 'volume' && a1 === 'ls') return ok('docket-data\ndocket-dev-data\n');
      if (a0 === 'volume' || a0 === 'rm' || a0 === 'cp') return ok();
      if (a0 === 'inspect') {
        const [, name, , fmt] = args;
        if (name === 'docket-dev') return ok(h.devRestarts + '\n');
        if (fmt === '{{.State.Running}} {{.State.Status}}') return ok('false exited\n');
        if (fmt === '{{.Config.Image}}') return ok((h.swapped ? h.afterImage : h.live) + '\n');
        if (fmt === '{{json .Mounts}}') return ok(JSON.stringify(h.containerMounts));
        if (fmt === '{{.Id}}') return ok(h.containerId + '\n');
        if (fmt === '{{.Image}}') return ok('sha256:oldimageid\n');
        return ok(
          `${h.swapped ? h.afterImage : h.live}|sha256:${h.swapped ? 'newimageid' : 'oldimageid'}|running|${h.swapped ? h.afterRestarts : '0'}\n`,
        );
      }
      if (a0 === 'image' && a1 === 'inspect') {
        return ok(
          args[args.length - 1] === '{{.Id}}'
            ? `sha256:${args[2] === h.live ? 'oldimageid' : 'newimageid'}\n`
            : h.repoDigests,
        );
      }
      if (a0 === 'pull') return h.pullOk ? ok() : fail('network');
      if (a0 === 'logs') return ok(h.devLog);
      if (a0 === 'run') {
        if (args.includes('--stage'))
          return h.backupOk
            ? ok('Stage backup written and verified: /out/docket-2026-11-30.tar.gz\n')
            : fail('backup failed');
        if (args.includes('--entrypoint') && args.includes('node')) return ok('{"exists":false}\n');
        if (args.includes('--entrypoint') && args.includes('/app/release.json'))
          return args.includes(h.live)
            ? ok(JSON.stringify(h.previousManifest))
            : h.imageManifest
              ? ok(JSON.stringify(h.imageManifest))
              : fail('cat: /app/release.json: No such file or directory');
        const script = args[args.length - 1] ?? '';
        if (script.includes('/data/.stage-in/') && script.includes('install -o'))
          return h.devCopyOk ? ok() : fail('install: cannot stat');
        if (script.includes('docket restore /data/.stage-in/'))
          return ok(
            ['Verifying...', '@@not-owned-by-runtime-user', ...h.devNotOwned, ''].join('\n'),
          );
        if (args.includes('-d')) h.containers = [...new Set([...h.containers, 'docket-dev'])];
        return ok();
      }
      if (a0 === 'compose') {
        if (args.includes('stop')) {
          h.rollingBack = true;
          return ok();
        }
        if (args.includes('restore')) {
          h.census = structuredClone(preSwapCensus);
          h.ready = true;
          return ok();
        }
        if (args.includes('--images')) return ok(h.composeImages + '\n');
        if (args.includes('json')) {
          return ok(JSON.stringify({ services: { docket: { volumes: h.composeVolumes } } }));
        }
        if (args.includes('up')) {
          if (!h.upOk && !h.rollingBack) return fail('compose up failed');
          h.swapped = !h.rollingBack;
          if (!h.rollingBack) h.onSwap();
          return ok();
        }
      }
      if (a0 === 'exec') {
        const container = args.includes('-w') ? args[3] : args[1];
        const js = args.includes('-e') ? (args[args.indexOf('-e') + 1] ?? '') : '';
        if (js === OPEN_DEV_BOXES_JS)
          return h.devBoxes ? ok(JSON.stringify(h.devBoxes)) : fail('Error: SQLITE_CANTOPEN');
        if (args[2] === 'node' && args[3] === '-e' && js.includes('const cutoff')) {
          const input = args.slice(args.indexOf('--') + 1);
          const cutoff = Date.parse(input[1]!) - Number(input[0]) * 86_400_000;
          return ok(
            JSON.stringify(
              input.slice(2).filter((name) => {
                const match = /^(?:docket|tasklite)-(\d{8})-(\d{4}|\d{6})(?:-\d+)?\.tar\.gz$/.exec(
                  name,
                );
                if (!match) return false;
                const stamp = match[1]! + match[2]!;
                const taken = Date.UTC(
                  Number(stamp.slice(0, 4)),
                  Number(stamp.slice(4, 6)) - 1,
                  Number(stamp.slice(6, 8)),
                  Number(stamp.slice(8, 10)),
                  Number(stamp.slice(10, 12)),
                  Number(stamp.slice(12, 14) || 0),
                );
                return taken < cutoff;
              }),
            ),
          );
        }
        if (js.includes('part_leases')) {
          h.onCensus(++h.censusReads);
          const c = { ...h.census };
          if (h.swapped) c.migrations = h.afterMigrations;
          return ok(JSON.stringify(c));
        }
        if (js.includes('__drizzle_migrations')) {
          return ok(
            JSON.stringify(
              container === 'docket-dev'
                ? { migrations: h.devMigrations, items: h.devItems }
                : { migrations: 30, items: h.census.items },
            ),
          );
        }
        if (args.includes('backup')) {
          if (!h.backupOk) return fail('disk full');
          if (h.loseBackup) h.backups = [];
          h.backups = h.backups.filter((name: string) => !h.pruneBackups.includes(name));
          h.backups = [...h.backups, 'docket-20261130-0300.tar.gz'];
          return ok(
            `${args.includes('--stage') ? 'Stage backup' : 'Backup'} written and verified: /data/backups/docket-20261130-0300.tar.gz\nKept ${h.backupKeepDays} days in /data/backups.\n`,
          );
        }
        const sh = args[args.length - 1] ?? '';
        if (sh.startsWith('ls')) return ok(h.backups.join('\n'));
        if (sh === 'cat /data/backups/status.json') return ok(h.receipt);
        if (sh.startsWith('stat -c %s /data/backups/')) return ok('4096\n');
        if (sh.startsWith('cat')) return ok(`${h.receipt}\n4096\n`);
      }
    }
    return fail(`unexpected command: ${line}`);
  }

  const res = (status: number, body: unknown, headers: Record<string, string> = {}) => ({
    status,
    headers: new Headers(headers),
    text: typeof body === 'string' ? body : JSON.stringify(body),
  });

  async function http(url: string, init: { body?: string; headers?: Record<string, string> } = {}) {
    h.calls.push(`http ${url}`);
    const u = new URL(url);
    const dev = u.port === '7421';
    if (u.pathname === '/readyz') {
      if (h.readyThrows) throw new Error('ECONNREFUSED');
      const ready = dev ? h.devReady : h.ready;
      return res(200, {
        status: ready ? 'ready' : 'starting',
        checks: { db: ready ? 'ok' : 'wait' },
      });
    }
    if (u.pathname === '/mcp') {
      const msg = JSON.parse(init.body ?? '{}');
      if (msg.method === 'initialize') {
        const sid = h.sameSession ? 'same' : String(h.sessions.size + 1);
        h.sessions.set(sid, msg.params.clientInfo.name);
        return res(200, '', { 'mcp-session-id': sid });
      }
      if (msg.method === 'tools/list') {
        const relay = h.sessions.get(init.headers?.['mcp-session-id'] ?? '') === 'docket-relay';
        if (relay && h.failRelay) return res(500, 'no list');
        const ordinary = dev ? h.devTools : h.swapped ? h.afterTools : h.previousTools;
        const tools = relay
          ? dev || h.swapped
            ? (h.relay ?? ordinary)
            : h.rollingBack
              ? (h.restoredRelay ?? h.previousRelay)
              : h.previousRelay
          : ordinary;
        return res(
          200,
          `event: message\ndata: ${JSON.stringify({ result: { tools: tools.map((name) => ({ name })) } })}\n`,
        );
      }
      return res(202, '');
    }
    if (u.pathname === '/api/bootstrap') return res(200, { projects: h.devProjects });
    if (u.pathname === '/healthz' && !dev) {
      const s = h.health(++h.healthReads);
      if (s === 'throw') throw new Error('ECONNRESET');
      h.clock += 4;
      return res(s, 'ok');
    }
    return res(200, 'ok');
  }

  const sys = {
    get platform() {
      return h.platform;
    },
    env: { LOCALAPPDATA: 'C:/local', DOCKET_DEPLOY_CONFIG: CONFIG },
    run,
    http,
    now: () => h.clock,
    sleep: async (ms: number) => {
      h.clock += ms;
    },
    readFile: (p: string) => {
      const key = p.replace(/\\/g, '/');
      if (!(key in h.files)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return Buffer.from(h.files[key]!);
    },
    realpath: (p: string) => p,
    statFile: (_p: string) => ({ size: h.stageArchiveBytes }),
    writeFile: (p: string, d: string) => {
      h.written[p.replace(/\\/g, '/')] = d;
    },
    mkdirp: () => {},
    mkdtemp: (dir: string, prefix: string) => `${dir}/${prefix}x`,
    rm: (p: string) => {
      h.removed.push(p);
    },
    out: (l: string) => h.out.push(l),
  };
  return { h, sys };
}

type Line = { stage: string; result: string; detail: string; data?: Record<string, unknown> };
const lines = (h: { out: string[] }): Line[] => h.out.map((l) => JSON.parse(l));
const last = (h: { out: string[] }) => lines(h).at(-1)!;
const changedProduction = (h: { calls: string[] }) =>
  h.calls.some((c) => c.includes(' up -d') || c.includes('docket backup now'));
const swapped = (h: { calls: string[] }) => h.calls.some((c) => c.includes(' up -d'));

async function deploy(over: Record<string, unknown> = {}, opts: Record<string, unknown> = {}) {
  const { h, sys } = fakeHost(over);
  const config = loadConfig(sys, {});
  const code = await runDeploy(sys, config.values, { configErrors: config.errors, ...opts });
  return { code, h };
}

describe('deploy: the happy path', () => {
  it('uses a release.json-verified digest even when the commit tag has a different digest', async () => {
    const { code, h } = await deploy({ digest: OLD_DIGEST }, { expectedDigest: DIGEST });
    expect(code).toBe(0);
    expect(h.calls.some((c: string) => c.includes('buildx imagetools inspect'))).toBe(false);
    expect(last(h).data?.digest).toBe(DIGEST);
  });

  it('rolls back after a cooperative stop requested during the production swap', async () => {
    let stop = false;
    const { code, h } = await deploy(
      {
        onSwap: () => {
          stop = true;
        },
      },
      { shouldStop: () => stop },
    );
    expect(code).toBe(3);
    expect(lines(h).map((line) => `${line.stage}:${line.result}`)).toContain('rollback:pass');
    expect(last(h).result).toBe('rolled_back');
  });

  it('backs up, proves the dev copy, swaps by digest and reads back, one line per stage', async () => {
    const { code, h } = await deploy();
    expect(code).toBe(0);
    expect(lines(h).map((l) => `${l.stage}:${l.result}`)).toEqual([
      'target:pass',
      'ci:pass',
      'image:pass',
      'gate:start:pass',
      'preflight:pass',
      'gate:pull:pass',
      'pull:pass',
      'expect:pass',
      'gate:backup:pass',
      'backup:pass',
      'gate:dev:pass',
      'dev:pass',
      'gate:swap:pass',
      'swap:pass',
      'readback:pass',
      'result:deployed',
    ]);
    expect(last(h).data).toMatchObject({ sha: SHA, digest: DIGEST, dev_stage: 'passed', exit: 0 });
    // Dev and production use the same digest.
    expect(
      h.calls
        .filter((c) => c.includes(REF))
        .some((c) => c.startsWith('docker run -d --name docket-dev')),
    ).toBe(true);
    expect(Object.values(h.written)[0]).toBe(
      `services:\n  docket:\n    image: ${REF}\n    pull_policy: never\n`,
    );
    // The backup precedes the dev stage, which precedes the swap.
    const at = (s: string) => h.calls.findIndex((c) => c.includes(s));
    expect(at('docker pull')).toBeLessThan(at('backup now'));
    expect(at('backup now')).toBeLessThan(at('--name docket-dev'));
    expect(at('--name docket-dev')).toBeLessThan(at(' up -d'));
  });

  it('reads expected migrations and tools from the pulled image, never a constant', async () => {
    const { h } = await deploy({
      imageManifest: {
        version: '0.2.0',
        commit: SHA,
        migrations: 40,
        tools: 61,
        min_updater: '0.1.0',
      },
      catalog: Array.from({ length: 61 }, (_, i) => `t${i}`),
      devMigrations: 40,
      devTools: Array.from({ length: 61 }, (_, i) => `t${i}`),
    });
    expect(lines(h).find((l) => l.stage === 'expect')!.data).toEqual({ migrations: 40, tools: 61 });
    expect(
      h.calls.some((c) =>
        c.includes('docker run --rm --pull never --network none --read-only --entrypoint cat'),
      ),
    ).toBe(true);
  });

  it('uses source counts only when an older image lacks release.json', async () => {
    const { h } = await deploy({ imageManifest: null });
    expect(lines(h).find((l) => l.stage === 'expect')!.data).toEqual({ migrations: 31, tools: 58 });
    expect(
      h.calls.some((c) => c.includes(`contents/server/tests/contract/snapshot.test.ts?ref=${SHA}`)),
    ).toBe(true);
  });

  it('check runs every gate and the preflight but changes nothing', async () => {
    const { code, h } = await deploy({}, { checkOnly: true });
    expect(code).toBe(0);
    expect(last(h)).toMatchObject({ stage: 'result', result: 'ready' });
    expect(changedProduction(h)).toBe(false);
    expect(h.calls.some((c) => c.startsWith('docker pull'))).toBe(false);
  });
});

describe('stage: review candidate on the dev copy only', () => {
  it('stages despite an orphaned parked child and an open production run', async () => {
    const census = {
      ...baseCensus(),
      open: [{ item_id: 'GF-9', id: 'run_O', is_lead: 1, state: 'open' }],
      leases: [
        {
          part_key: 'file:x',
          item_id: 'GF-9',
          run_id: 'run_O',
          expires_at: '2026-11-30T04:00:00Z',
        },
      ],
      parked: [
        { item_id: 'GF-1', id: 'run_P1', is_lead: 1, version: 3 },
        { item_id: 'GF-1', id: 'run_child', is_lead: 0, version: 1 },
      ],
    };
    const { code, h } = await deploy({ census }, { stageOnly: true });
    expect(code).toBe(0);
    expect(lines(h).filter((line) => line.stage.startsWith('gate:'))).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ stage: 'gate:start', result: 'pass' }),
        expect.objectContaining({ stage: 'gate:dev', result: 'pass' }),
      ]),
    );
    expect(last(h).result).toBe('staged');
    expect(swapped(h)).toBe(false);
    expect(h.live).toBe(`ghcr.io/eps5000/docket@${OLD_DIGEST}`);
  });

  it('stages with open runs and recent agent writes while retaining the other gates', async () => {
    const census = {
      ...baseCensus(),
      open: [{ item_id: 'GF-9', id: 'run_O', is_lead: 1, state: 'open' }],
      writes: [
        { at: '2026-11-30T02:59:50Z', type: 'item.updated', item_id: 'GF-9', run_id: 'run_O' },
      ],
    };
    const { code, h } = await deploy({ census }, { stageOnly: true });
    expect(code).toBe(0);
    expect(lines(h).filter((l) => l.stage.startsWith('gate:'))).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ stage: 'gate:start', result: 'pass' }),
        expect.objectContaining({ stage: 'gate:dev', result: 'pass' }),
      ]),
    );
    expect(lines(h).find((l) => l.stage === 'gate:start')?.detail).toContain(
      'parked runs, open runs, part leases and recent agent writes skipped because stage does not restart or write production',
    );
    expect(last(h).result).toBe('staged');
    expect(h.census).toEqual(census);
    expect(Object.keys(h.written)).toHaveLength(0);
    expect(h.live).toBe(`ghcr.io/eps5000/docket@${OLD_DIGEST}`);
    expect(h.containerId).toBe(PROD_CONTAINER_ID);
    expect(swapped(h)).toBe(false);
  });

  it.each([
    [{ freeKb: 1.2 * 1024 * 1024 }, 'free RAM'],
    [{ procs: [{ Name: 'MSBuild.exe', CommandLine: 'msbuild' }] }, 'heavy processes'],
  ])('retains the %s gate with open runs present', async (over, detail) => {
    const { code, h } = await deploy(
      {
        census: {
          ...baseCensus(),
          open: [{ item_id: 'GF-9', id: 'run_O', is_lead: 1, state: 'open' }],
        },
        ...over,
      },
      { stageOnly: true },
    );
    expect(code).toBe(2);
    expect(lines(h).find((l) => l.result === 'hold')).toMatchObject({ stage: 'gate:start' });
    expect(last(h).detail).toContain(detail);
    expect(swapped(h)).toBe(false);
  });

  it('keeps the heavy-process gate for stage even when the host uses runsRule live', async () => {
    const { code, h } = await deploy(
      {
        files: {
          [CONFIG]: JSON.stringify({
            composeDir: COMPOSE_DIR,
            stateDir: 'C:/state',
            runsRule: 'live',
          }),
        },
        census: {
          ...baseCensus(),
          open: [{ item_id: 'GF-9', id: 'run_O', is_lead: 1, state: 'open' }],
        },
        procs: [{ Name: 'MSBuild.exe', CommandLine: 'msbuild' }],
      },
      { stageOnly: true },
    );
    expect(code).toBe(2);
    expect(last(h).detail).toContain('heavy processes running: MSBuild x1');
    expect(swapped(h)).toBe(false);
  });

  it('checks the docket-dev copy even with an open run', async () => {
    const { code, h } = await deploy(
      {
        census: {
          ...baseCensus(),
          open: [{ item_id: 'GF-9', id: 'run_O', is_lead: 1, state: 'open' }],
        },
        devReady: false,
      },
      { stageOnly: true },
    );
    expect(code).toBe(2);
    expect(lines(h).find((l) => l.result === 'hold')).toMatchObject({ stage: 'dev' });
    expect(last(h).detail).toContain('dev copy not ready');
    expect(swapped(h)).toBe(false);
  });

  it('uses the candidate CLI over a read-only old production volume and leaves production unchanged', async () => {
    const oldImage = 'ghcr.io/eps5000/docket:0.2.0';
    const { code, h } = await deploy({ live: oldImage }, { stageOnly: true });
    expect(code).toBe(0);
    expect(last(h)).toMatchObject({
      stage: 'result',
      result: 'staged',
      data: {
        sha: SHA,
        digest: DIGEST,
        url: 'http://127.0.0.1:7421',
        exit: 0,
      },
    });
    expect(lines(h).find((l) => l.stage === 'backup')).toMatchObject({
      result: 'pass',
      data: { archive: 'docket-2026-11-30.tar.gz', source: expect.stringContaining('read-only') },
    });
    expect(lines(h).find((l) => l.stage === 'backup')?.detail).toContain('production untouched');
    expect(h.backups).toEqual(['docket-2026-11-29.tar.gz']);
    const backupRun = h.calls.find((c: string) =>
      c.includes(`--entrypoint docket ${REF} backup now --stage`),
    );
    expect(backupRun).toContain('docker run --rm --pull never --network none --read-only');
    expect(backupRun).toContain('-v docket-data:/data:ro');
    expect(h.calls).toContain('docker volume inspect docket-data --format {{json .}}');
    expect(backupRun).toContain(`--entrypoint docket ${REF} backup now --stage --out /out`);
    const productionExecs = h.calls.filter((c: string) =>
      /^docker exec (?:-w \/app\/server )?docket /.test(c),
    );
    expect(productionExecs.length).toBeGreaterThan(0);
    expect(
      productionExecs.every((c: string) =>
        c.includes('node -e')
          ? c.includes('readonly:true')
          : /docker exec docket sh -c (ls|stat) /.test(c),
      ),
    ).toBe(true);
    expect(h.calls.some((c: string) => c.startsWith('docker cp docket:/data/backups/'))).toBe(
      false,
    );
    expect(Object.keys(h.written)).toHaveLength(0);
    expect(
      h.calls.some(
        (c: string) => c.includes('docket-data:/data') && !c.includes('docket-data:/data:ro'),
      ),
    ).toBe(false);
    expect(h.live).toBe(oldImage);
    expect(h.containerId).toBe(PROD_CONTAINER_ID);
    expect(h.census).toEqual(baseCensus());
    expect(h.removed).toContain('C:/state/stage-backup-x');
    expect(h.calls.some((c: string) => c.includes('docker run -d --name docket-dev'))).toBe(true);
    expect(h.calls.some((c: string) => c.includes(' up -d'))).toBe(false);
    expect(
      h.calls.some((c: string) => /docker (rm -f docket|volume rm docket-data)(\s|$)/.test(c)),
    ).toBe(false);
    expect(h.swapped).toBe(false);
  });

  it('restores docket-dev as the runtime user 10001 and checks every restored file is owned by it', async () => {
    const { code, h } = await deploy({}, { stageOnly: true });
    expect(code).toBe(0);
    const runs = h.calls.filter((c: string) => c.startsWith('docker run'));
    const copy = runs.findIndex((c: string) => c.includes('install -o 10001 -g 10001'));
    const restore = runs.findIndex((c: string) => c.includes('docket restore /data/.stage-in/'));
    const start = runs.findIndex((c: string) => c.includes('docker run -d --name docket-dev'));
    expect(copy).toBeGreaterThanOrEqual(0);
    expect(restore).toBeGreaterThan(copy);
    expect(start).toBeGreaterThan(restore);
    // Root only copies the root-owned 0640 scratch archive into the dev volume as 10001's.
    expect(runs[copy]).toContain(
      `docker run --rm --pull never --network none --user root -v docket-dev-data:/data -v C:/state/stage-backup-x:/in:ro --entrypoint sh ${REF} -c`,
    );
    // The restore runs as 10001 with the dev volume only, no root fallback, then checks ownership.
    expect(runs[restore]).toContain(
      `docker run --rm --pull never --network none --user 10001:10001 -v docket-dev-data:/data --entrypoint sh ${REF} -c`,
    );
    expect(runs[restore]).not.toContain('||');
    expect(runs[restore]).not.toContain('/in');
    expect(runs[restore]).toContain('find /data \\( ! -uid 10001 -o ! -gid 10001 \\) -print');
    for (const c of [runs[copy], runs[restore]]) {
      expect(c).not.toContain('docket-data:/data');
      expect(c).not.toContain('docker.sock');
    }
    expect(last(h).result).toBe('staged');
    expect(h.containerId).toBe(PROD_CONTAINER_ID);
  });

  it.each([
    [
      { devNotOwned: ['/data/docket.db', '/data/docs'] },
      'not owned by 10001:10001: /data/docket.db, /data/docs',
    ],
    [{ devCopyOk: false }, 'copying the backup into docket-dev-data failed'],
  ])('holds at dev before starting docket-dev when %j', async (over, detail) => {
    const { code, h } = await deploy(over, { stageOnly: true });
    expect(code).toBe(2);
    expect(lines(h).find((l) => l.result === 'hold')).toMatchObject({ stage: 'dev' });
    expect(last(h).detail).toContain(detail);
    expect(last(h).detail).toContain('production untouched');
    expect(h.calls.some((c: string) => c.includes('docker run -d --name docket-dev'))).toBe(false);
    expect(h.containerId).toBe(PROD_CONTAINER_ID);
    expect(Object.keys(h.written)).toHaveLength(0);
    expect(h.removed).toContain('C:/state/stage-backup-x');
  });

  it('holds if the host setting would skip the dev copy', async () => {
    const { code, h } = await deploy(
      {
        files: {
          [CONFIG]: JSON.stringify({
            composeDir: COMPOSE_DIR,
            stateDir: 'C:/state',
            devStage: 'skip',
          }),
        },
      },
      { stageOnly: true },
    );
    expect(code).toBe(2);
    expect(last(h).detail).toContain('stage requires devStage=required');
    expect(h.calls.some((c: string) => c.includes(' up -d'))).toBe(false);
  });

  it('refreshes docket-dev even when production already runs the candidate digest', async () => {
    const { code, h } = await deploy({ live: REF }, { stageOnly: true });
    expect(code).toBe(0);
    expect(last(h).result).toBe('staged');
    expect(
      h.calls.some((c: string) => c.includes(`--entrypoint docket ${REF} backup now --stage`)),
    ).toBe(true);
    expect(h.calls.some((c: string) => c.includes(' up -d'))).toBe(false);
  });

  it('holds when the fresh backup fails, without touching the dev or live containers', async () => {
    const { code, h } = await deploy({ backupOk: false }, { stageOnly: true });
    expect(code).toBe(2);
    expect(last(h).data?.stage).toBe('backup');
    expect(
      h.calls.some((c: string) => c.includes(`--entrypoint docket ${REF} backup now --stage`)),
    ).toBe(true);
    expect(h.calls.some((c: string) => c.includes('docker cp'))).toBe(false);
    expect(h.removed).toContain('C:/state/stage-backup-x');
    expect(Object.keys(h.written)).toHaveLength(0);
    expect(h.calls.some((c: string) => c.includes(' up -d'))).toBe(false);
  });

  it.each(['/var/run/docker.sock', '\\\\.\\pipe\\docker_engine'])(
    'rejects a production source that is a socket or pipe path: %s',
    async (volume) => {
      const { code, h } = await deploy(
        {
          files: {
            [CONFIG]: JSON.stringify({
              composeDir: COMPOSE_DIR,
              stateDir: 'C:/state',
              volume,
            }),
          },
        },
        { stageOnly: true },
      );
      expect(code).toBe(2);
      expect(last(h).detail).toMatch(/volume.*Docker volume|socket|pipe/i);
      expect(h.calls.some((c: string) => c.startsWith('docker run'))).toBe(false);
    },
  );

  it('rejects scratch that overlaps the inspected production volume mountpoint', async () => {
    const { code, h } = await deploy(
      {
        files: {
          [CONFIG]: JSON.stringify({
            composeDir: COMPOSE_DIR,
            stateDir: 'C:/docker/volumes/docket-data/_data/scratch',
          }),
        },
      },
      { stageOnly: true },
    );
    expect(code).toBe(2);
    expect(last(h).detail).toContain('scratch overlaps');
    expect(h.calls).toContain('docker volume inspect docket-data --format {{json .}}');
    expect(
      h.calls.some(
        (c: string) => c.includes('--entrypoint docket') || c.includes('--name docket-dev'),
      ),
    ).toBe(false);
    expect(h.removed).toHaveLength(0);
  });

  it('rejects a named volume backed by a socket path', async () => {
    const { code, h } = await deploy(
      {
        volumeInfo: {
          Name: 'docket-data',
          Driver: 'local',
          Mountpoint: 'C:/docker/volumes/docket-data/_data',
          Options: { device: '/var/run/docker.sock', o: 'bind', type: 'none' },
        },
      },
      { stageOnly: true },
    );
    expect(code).toBe(2);
    expect(last(h).detail).toContain('ordinary named Docker volume');
    expect(h.calls.some((c: string) => c.includes('--entrypoint docket'))).toBe(false);
  });

  it('rejects a volume name that is not mounted as production data', async () => {
    const { code, h } = await deploy(
      {
        containerMounts: [
          {
            Type: 'bind',
            Name: 'docket-data',
            Destination: '/data',
          },
        ],
      },
      { stageOnly: true },
    );
    expect(code).toBe(2);
    expect(last(h).detail).toContain('does not use the verified named data volume');
    expect(h.calls.some((c: string) => c.includes('--entrypoint docket'))).toBe(false);
  });
});

describe('deploy: nothing to do (exit 10)', () => {
  it('waits while CI is running', async () => {
    const { code, h } = await deploy({
      ci: [
        { name: 'ci', status: 'in_progress', conclusion: '' },
        { name: 'image', status: 'queued', conclusion: '' },
      ],
    });
    expect(code).toBe(10);
    expect(last(h)).toMatchObject({ result: 'nothing' });
  });

  it('waits while the image is not published', async () => {
    const { code } = await deploy({ digest: null });
    expect(code).toBe(10);
  });

  it('does nothing when live already runs the digest', async () => {
    const { code, h } = await deploy({ live: REF });
    expect(code).toBe(10);
    expect(last(h).detail).toContain('live is already');
  });
});

describe('deploy: each gate turned red holds before production changes (exit 2)', () => {
  const holds = async (over: Record<string, unknown>, stage: string, text: string, opts = {}) => {
    const { code, h } = await deploy(over, opts);
    expect(code).toBe(2);
    const hold = lines(h).find((l) => l.result === 'hold')!;
    expect(hold.stage).toBe(stage);
    expect(hold.detail).toContain(text);
    expect(last(h)).toMatchObject({ stage: 'result', result: 'held' });
    expect(changedProduction(h)).toBe(false);
    return h;
  };

  it('CI failed', () =>
    holds({ ci: [{ name: 'ci', status: 'completed', conclusion: 'failure' }] }, 'ci', 'CI failed'));
  it('the newest CI run counts, not an older failure', async () => {
    const { code } = await deploy({
      ci: [
        { name: 'ci', status: 'completed', conclusion: 'success' },
        { name: 'image', status: 'completed', conclusion: 'success' },
        { name: 'ci', status: 'completed', conclusion: 'failure' },
      ],
    });
    expect(code).toBe(0);
  });
  it('GitHub unreadable', () => holds({ ghFails: true }, 'target', 'not logged in'));
  it('legacy image migration journal unreadable', () =>
    holds({ imageManifest: null, journal: null }, 'expect', '404'));
  it('tool count unparseable', () =>
    holds(
      {
        imageManifest: null,
        snapshot: "it('lists exactly 57 tools', () => {\n expect(tools).toHaveLength(58);",
      },
      'expect',
      'could not read the tool count',
    ));
  it('free RAM below the setting (1.5 GiB)', () =>
    holds({ freeKb: 1.2 * 1024 * 1024 }, 'gate:start', 'free RAM 1.2 GiB is below 1.5 GiB'));
  it('free RAM unreadable', () => holds({ freeKb: null }, 'gate:start', 'gate could not be read'));
  it('a heavy process runs', () =>
    holds(
      { procs: [{ Name: 'MSBuild.exe', CommandLine: 'msbuild' }] },
      'gate:start',
      'MSBuild x1',
    ));
  it('headless Chrome runs', () =>
    holds(
      { procs: [{ Name: 'chrome.exe', CommandLine: 'chrome.exe --headless=new' }] },
      'gate:start',
      'chrome --headless x1',
    ));
  it('expected containers missing', () =>
    holds({ containers: ['docket-dev'] }, 'gate:start', 'containers missing: docket'));
  it('readyz not ready', () => holds({ ready: false }, 'gate:start', 'readyz is not ready'));
  it('readyz unreachable', () =>
    holds({ readyThrows: true }, 'gate:start', 'gate could not be read'));
  it('an open run', () =>
    holds(
      {
        census: {
          ...baseCensus(),
          open: [{ item_id: 'GF-9', id: 'run_O', is_lead: 1, state: 'open' }],
        },
      },
      'gate:start',
      'open runs GF-9',
    ));
  it('a needs_input run', () =>
    holds(
      {
        census: {
          ...baseCensus(),
          open: [{ item_id: 'GF-8', id: 'run_N', is_lead: 1, state: 'needs_input' }],
        },
      },
      'gate:start',
      'open runs GF-8',
    ));
  it('parked set not one lead per item', () =>
    holds(
      {
        census: {
          ...baseCensus(),
          parked: [
            { item_id: 'GF-1', id: 'run_P1', is_lead: 1, version: 3 },
            { item_id: 'GF-1', id: 'run_P3', is_lead: 0, version: 1 },
          ],
        },
      },
      'gate:start',
      'one lead per item',
    ));
  it('a live part lease', () =>
    holds(
      {
        census: {
          ...baseCensus(),
          leases: [
            {
              part_key: 'file:x',
              item_id: 'GF-3',
              run_id: 'run_L',
              expires_at: '2026-11-30T04:00:00Z',
            },
          ],
        },
      },
      'gate:start',
      'live part leases file:x@GF-3',
    ));
  it('an agent write in the last 30 s', () =>
    holds(
      {
        census: {
          ...baseCensus(),
          writes: [
            { at: '2026-11-30T02:59:50Z', type: 'item.updated', item_id: 'GF-1', run_id: 'run_W' },
          ],
        },
      },
      'gate:start',
      'agent writes',
    ));
  it('the parked set changes between stages', () =>
    holds(
      {
        onCensus(n: number) {
          if (n === 2)
            hostRef.h!.census = { ...baseCensus(), parked: baseCensus().parked.slice(0, 1) };
        },
      },
      'gate:pull',
      'parked set changed',
    ));
  it('a parked run version moves before the swap', () =>
    holds(
      {
        onCensus(n: number) {
          if (n === 3) {
            const c = baseCensus();
            c.parked[0]!.version = 4;
            hostRef.h!.census = c;
          }
        },
      },
      'gate:backup',
      'parked run versions changed',
    ));
  it('free RAM drops just before the swap: re-read gate holds', async () => {
    const { code, h } = await deploy({
      onCensus(n: number) {
        if (n === 4) hostRef.h!.freeKb = 512 * 1024;
      },
    });
    expect(code).toBe(2);
    expect(lines(h).find((l) => l.result === 'hold')!.stage).toBe('gate:swap');
    expect(swapped(h)).toBe(false);
  });
  it('compose resolves to something other than the digest', () =>
    holds(
      { composeImages: 'ghcr.io/eps5000/docket:main' },
      'preflight',
      'does not resolve only to the digest',
    ));
  it('compose does not mount the data volume', () =>
    holds(
      {
        composeVolumes: [
          { source: 'other', target: '/data' },
          { source: 'c', target: '/host-code' },
        ],
      },
      'preflight',
      'does not mount docket-data',
    ));
  it('compose is missing a required mount', () =>
    holds(
      { composeVolumes: [{ source: 'docket-data', target: '/data' }] },
      'preflight',
      'missing mounts /host-code',
    ));
  it('the override file is missing', async () => {
    const { code, h } = await deploy({
      files: { [CONFIG]: JSON.stringify({ composeDir: COMPOSE_DIR }) },
    });
    expect(code).toBe(2);
    expect(lines(h).find((l) => l.result === 'hold')!.stage).toBe('preflight');
  });
  it('pull fails: holds before the backup', () => holds({ pullOk: false }, 'pull', 'pull failed'));
  it('pulled digest mismatch', () =>
    holds({ repoDigests: '["ghcr.io/x@sha256:0"]' }, 'pull', 'digest mismatch'));
  it('backup fails', async () => {
    const { code, h } = await deploy({ backupOk: false });
    expect(code).toBe(2);
    expect(lines(h).find((l) => l.result === 'hold')!.stage).toBe('backup');
    expect(swapped(h)).toBe(false);
  });
  it('backup receipt not clean', async () => {
    const { code, h } = await deploy({ receipt: '{"last_error": "disk"}' });
    expect(code).toBe(2);
    expect(lines(h).find((l) => l.result === 'hold')!.detail).toContain('receipt not clean');
    expect(swapped(h)).toBe(false);
  });
  it('an earlier backup disappears', async () => {
    const { code, h } = await deploy({ loseBackup: true });
    expect(code).toBe(2);
    expect(lines(h).find((l) => l.result === 'hold')!.detail).toContain(
      'earlier backups no longer present',
    );
  });
  it('retention-pruned prior backups pass and other loss holds', async () => {
    const expired = 'docket-20261115-0300.tar.gz';
    const retained = 'docket-20261129-0300.tar.gz';
    const pruned = await deploy({
      backups: [expired, retained],
      pruneBackups: [expired],
    });
    expect(pruned.code, JSON.stringify(lines(pruned.h))).toBe(0);
    expect(swapped(pruned.h)).toBe(true);
    expect(lines(pruned.h).find((line) => line.stage === 'backup')?.detail).toContain(
      '1 earlier backup kept; 1 retention-pruned',
    );

    const mixed = await deploy({
      backups: [expired, retained],
      pruneBackups: [expired, retained],
    });
    expect(mixed.code).toBe(2);
    expect(lines(mixed.h).find((line) => line.result === 'hold')?.detail).toContain(retained);
    expect(swapped(mixed.h)).toBe(false);

    const malformed = await deploy({
      backups: ['unrecognized-20261115-0300.tar.gz'],
      pruneBackups: ['unrecognized-20261115-0300.tar.gz'],
    });
    expect(malformed.code).toBe(2);
    expect(swapped(malformed.h)).toBe(false);

    const unknownPolicy = await deploy({ backupKeepDays: 0 });
    expect(unknownPolicy.code).toBe(2);
    expect(lines(unknownPolicy.h).find((line) => line.result === 'hold')?.detail).toContain(
      'backup retention policy is not confirmed',
    );

    const invalidTimestamp = await deploy({
      receipt:
        '{"volume":{"last_error":null,"last_archive":"docket-20261130-0300.tar.gz","last_success_at":"not-a-time"}}',
    });
    expect(invalidTimestamp.code).toBe(2);
    expect(swapped(invalidTimestamp.h)).toBe(false);
  });
  it('retention cutoff uses the container local timezone', () => {
    const run = (timezone: string, names: string[], now = '2026-11-30T03:00:00.000Z') =>
      spawnSync(process.execPath, ['-e', RETENTION_CHECK, '--', '14', now, ...names], {
        encoding: 'utf8',
        env: { ...process.env, TZ: timezone },
      });
    const chicago = run('America/Chicago', [
      'docket-20261115-2059.tar.gz',
      'docket-20261115-2100.tar.gz',
    ]);
    expect(chicago.status, chicago.stderr).toBe(0);
    expect(JSON.parse(chicago.stdout)).toEqual(['docket-20261115-2059.tar.gz']);
    const utc = run('UTC', ['docket-20261116-0259.tar.gz', 'docket-20261116-0300.tar.gz']);
    expect(utc.status, utc.stderr).toBe(0);
    expect(JSON.parse(utc.stdout)).toEqual(['docket-20261116-0259.tar.gz']);
    const spring = run(
      'America/Chicago',
      ['docket-20260308-0059.tar.gz', 'docket-20260308-0100.tar.gz'],
      '2026-03-22T07:00:00.000Z',
    );
    expect(spring.status, spring.stderr).toBe(0);
    expect(JSON.parse(spring.stdout)).toEqual(['docket-20260308-0059.tar.gz']);
    const legacy = run('America/Chicago', [
      'tasklite-20261115-2059-2.tar.gz',
      'tasklite-20261115-2059-N.tar.gz',
      'tasklite-.tar.gz',
    ]);
    expect(legacy.status, legacy.stderr).toBe(0);
    expect(JSON.parse(legacy.stdout)).toEqual(['tasklite-20261115-2059-2.tar.gz']);
  });
});

describe('deploy: the dev-copy stage', () => {
  const devHolds = async (over: Record<string, unknown>, text: string) => {
    const { code, h } = await deploy(over);
    expect(code).toBe(2);
    const hold = lines(h).find((l) => l.result === 'hold')!;
    expect(hold.stage).toBe('dev');
    expect(hold.detail).toContain(text);
    expect(hold.detail).toContain('production untouched');
    expect(swapped(h)).toBe(false);
  };
  it('wrong migrations', () => devHolds({ devMigrations: 30 }, 'dev migrations 30, expected 31'));
  it('items more than 5 below production', () =>
    devHolds({ devItems: 114 }, 'dev items 114, production 120'));
  it('wrong tool count', () => devHolds({ devTools: TOOLS.slice(1) }, 'dev tools 57, expected 58'));
  it('bootstrap lists no projects', () => devHolds({ devProjects: [] }, 'dev bootstrap'));
  it('an error-level log line', () =>
    devHolds({ devLog: '{"level":50,"msg":"bad"}' }, 'errors in the dev log'));
  it('a restart', () => devHolds({ devRestarts: '1' }, 'dev restarted 1 times'));
  it('not ready', () => devHolds({ devReady: false }, 'dev copy not ready'));
  it('a restored file not owned by the runtime user', () =>
    devHolds({ devNotOwned: ['/data/docket.db'] }, 'not owned by 10001:10001: /data/docket.db'));
  it('only the dev container and volume are replaced', async () => {
    const { h } = await deploy();
    const removals = h.calls.filter(
      (c) => c.startsWith('docker rm') || c.startsWith('docker volume rm'),
    );
    expect(removals).toEqual(['docker rm -f docket-dev', 'docker volume rm docket-dev-data']);
  });
  // DKT-750: each staging gives dev a new instance id, so a box of the earlier dev copy would
  // belong to nobody. Staging refuses, and says what to do, unless told to leave them.
  const OPEN = ['docket-bbbbbbbb-01kcv2x9p4t7gq0m5n8r3s6w1y', 'docket-bbbbbbbb--b-o-x'];
  it("refuses while dev has boxes of its own that aren't reported deleted, naming each", async () => {
    const { h, sys } = fakeHost({ devBoxes: { instance: 'bbbbbbbb', boxes: OPEN } });
    expect(await main(['stage', '--sha', SHA], sys)).toBe(2);
    const hold = lines(h).find((l) => l.result === 'hold')!;
    expect(hold.stage).toBe('dev');
    for (const text of [
      ...OPEN,
      "docket-dev still has 2 cloud boxes that its runner hasn't reported deleted",
      "let docket-dev's runner delete them (its sweep), or delete them at the provider",
      '--leave-boxes',
    ])
      expect(hold.detail).toContain(text);
    expect(h.calls.some((c: string) => c.startsWith('docker volume rm'))).toBe(false);
    expect(h.calls.some((c: string) => c.startsWith('docker rm'))).toBe(false);
  });
  it('--leave-boxes stages anyway and records the boxes as left with no owner', async () => {
    const { h, sys } = fakeHost({ devBoxes: { instance: 'bbbbbbbb', boxes: OPEN } });
    expect(await main(['stage', '--sha', SHA, '--leave-boxes'], sys)).toBe(0);
    const left = lines(h).find((l) => l.stage === 'dev' && l.result === 'warn')!;
    expect(left.detail).toContain('left running with no owner');
    expect(left.detail).toContain("Delete each in the provider's console");
    for (const name of OPEN) expect(left.detail).toContain(name);
    expect(left.data).toEqual({ left_boxes: OPEN });
    expect(last(h).result).toBe('staged');
  });
  it("the owner's Update never holds for dev's boxes: it leaves them and names each", async () => {
    const { code, h } = await deploy({ devBoxes: { instance: 'bbbbbbbb', boxes: OPEN } });
    expect(code).toBe(0);
    expect(swapped(h)).toBe(true);
    const left = lines(h).filter((l) => l.stage === 'dev' && l.result === 'warn');
    expect(left).toHaveLength(1);
    for (const name of OPEN) expect(left[0]!.detail).toContain(name);
    expect(left[0]!.detail).toContain("Delete each in the provider's console");
    const unread = await deploy({ devBoxes: null });
    expect(unread.code).toBe(0);
    expect(lines(unread.h).find((l) => l.result === 'warn')!.detail).toContain(
      "docket-dev's boxes could not be read",
    );
  });
  it("refuses, and says so, when dev's boxes can't be read", async () => {
    const { h, sys } = fakeHost({ devBoxes: null });
    expect(await main(['stage', '--sha', SHA], sys)).toBe(2);
    const hold = lines(h).find((l) => l.result === 'hold')!;
    expect(hold.detail).toContain("can't read docket-dev's cloud boxes");
    expect(hold.detail).toContain('--leave-boxes');
    expect(h.calls.some((c: string) => c.startsWith('docker volume rm'))).toBe(false);
  });
  it('stages as before with no dev container or no open box of its own', async () => {
    const none = fakeHost({ containers: ['docket'], devBoxes: null });
    expect(await main(['stage', '--sha', SHA], none.sys)).toBe(0);
    const empty = fakeHost();
    expect(await main(['stage', '--sha', SHA], empty.sys)).toBe(0);
    expect(lines(empty.h).some((l) => l.result === 'warn')).toBe(false);
  });
  it('the query counts only boxes of dev’s own instance that are not deleted', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dkt750-dev-'));
    try {
      mkdirSync(join(dir, 'secrets'));
      writeFileSync(join(dir, 'secrets', 'instance-id'), 'bbbbbbbb\n');
      const db = new Database(join(dir, 'docket.db'));
      db.exec('CREATE TABLE dispatches (id TEXT, box_name TEXT, box_state TEXT)');
      db.exec('CREATE TABLE worker_boxes (dispatch_id TEXT, ended_at TEXT)');
      const add = db.prepare('INSERT INTO dispatches VALUES (?,?,?)');
      add.run('dp_a', 'docket-bbbbbbbb-a', 'created'); // dev's, open
      add.run('dp_b', 'docket-bbbbbbbb-b', 'deleted'); // dev's, deleted
      add.run('dp_c', 'docket-bbbbbbbb-c', 'deleted'); // dev's, an earlier provider still open
      db.prepare('INSERT INTO worker_boxes VALUES (?,?)').run('dp_c', null);
      add.run('dp_d', 'docket-aaaaaaaa-d', 'created'); // production's, restored into dev
      add.run('dp_e', 'docket-dp--e', 'created'); // before DKT-750
      add.run('dp_f', null, null);
      db.close();
      const out = spawnSync(process.execPath, ['-e', OPEN_DEV_BOXES_JS, dir], {
        cwd: join(ROOT, 'server'),
        encoding: 'utf8',
      });
      expect(out.stderr).toBe('');
      expect(JSON.parse(out.stdout)).toEqual({
        instance: 'bbbbbbbb',
        boxes: ['docket-bbbbbbbb-a', 'docket-bbbbbbbb-c'],
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  // Review 1: a dev copy from before DKT-750 has no instance id, so it never made a box.
  it('a dev copy with no instance id has no box of its own: the query answers none', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dkt750-dev-'));
    try {
      const db = new Database(join(dir, 'docket.db'));
      db.exec('CREATE TABLE dispatches (id TEXT, box_name TEXT, box_state TEXT)');
      db.prepare('INSERT INTO dispatches VALUES (?,?,?)').run('dp_a', 'docket-dp--a', 'created');
      db.close();
      const out = spawnSync(process.execPath, ['-e', OPEN_DEV_BOXES_JS, dir], {
        cwd: join(ROOT, 'server'),
        encoding: 'utf8',
      });
      expect(out.stderr).toBe('');
      expect(JSON.parse(out.stdout)).toEqual({ instance: null, boxes: [] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('stage and the owner’s Update go on, with no warning, over a dev copy with no instance id', async () => {
    const before = { instance: null, boxes: [] };
    const stage = fakeHost({ devBoxes: before });
    expect(await main(['stage', '--sha', SHA], stage.sys)).toBe(0);
    expect(lines(stage.h).some((l) => l.result === 'warn' || l.result === 'hold')).toBe(false);
    const update = await deploy({ devBoxes: before });
    expect(update.code).toBe(0);
    expect(swapped(update.h)).toBe(true);
    expect(lines(update.h).some((l) => l.stage === 'dev' && l.result === 'warn')).toBe(false);
  });
  it('skipping is a host setting only, and the report records it', async () => {
    const { code, h } = await deploy({
      files: {
        [CONFIG]: JSON.stringify({ composeDir: COMPOSE_DIR, devStage: 'skip' }),
        [`${COMPOSE_DIR}/compose.override.yaml`]: 'x',
      },
    });
    expect(code).toBe(0);
    expect(lines(h).find((l) => l.stage === 'dev')).toMatchObject({ result: 'skip' });
    expect(last(h).data).toMatchObject({ dev_stage: 'skipped (host setting devStage=skip)' });
    expect(h.calls.some((c) => c.includes('--name docket-dev'))).toBe(false);
  });
});

describe('deploy: readback after the swap', () => {
  const fails = async (over: Record<string, unknown>, text: string, opts = {}) => {
    const { code, h } = await deploy(over, opts);
    expect(code).toBe(3);
    const f = lines(h).find((l) => l.result === 'fail')!;
    expect(f.stage).toBe('readback');
    expect(f.detail).toContain(text);
    expect(f.data).toMatchObject({ previous_image: 'sha256:oldimageid' });
    expect(last(h)).toMatchObject({ result: 'rolled_back' });
  };
  it('wrong tool count', () => fails({ afterTools: TOOLS.slice(2) }, 'tools 56, expected 58'));
  it('required tool missing', () =>
    fails({ afterTools: ['x', ...TOOLS.slice(1)] }, 'required tools missing: get_digest'));
  it('wrong migrations', () => fails({ afterMigrations: 29 }, 'migrations 29, expected 31'));
  it('a restart', () => fails({ afterRestarts: '2' }, 'with 2 restarts'));
  it('not the digest', () =>
    fails({ afterImage: 'ghcr.io/eps5000/docket:main' }, 'running image is not the digest'));
  it('not ready within the timeout', () =>
    fails({ onSwap: () => (hostRef.h!.ready = false) }, 'not ready within 90 s'));
  it('a run ended by the restart', () =>
    fails(
      {
        onSwap: () => {
          hostRef.h!.census = { ...baseCensus(), restarted: [{ item_id: 'GF-5', id: 'run_R' }] };
        },
      },
      'runs ended by the restart: GF-5',
    ));
  it('the override file changed and rollback cannot verify it', async () => {
    const { code, h } = await deploy({
      onSwap: () => (hostRef.h!.files[`${COMPOSE_DIR}/compose.override.yaml`] = 'changed'),
    });
    expect(code).toBe(4);
    expect(last(h).data?.recovery_steps).toBeDefined();
  });
  it('parked run versions may move after the restart', async () => {
    const { code } = await deploy({
      onSwap: () => {
        const c = baseCensus();
        c.parked[1]!.version = 8;
        hostRef.h!.census = c;
      },
    });
    expect(code).toBe(0);
  });
  it('compose up fails: reports the previous image', async () => {
    const { code, h } = await deploy({ upOk: false });
    expect(code).toBe(3);
    expect(lines(h).find((l) => l.result === 'fail')).toMatchObject({
      stage: 'swap',
      data: { previous_image: 'sha256:oldimageid' },
    });
  });
});

describe('deploy: --own-run and the runs rule', () => {
  const own = (state = 'open', end_reason: string | null = null) => ({
    ...baseCensus(),
    open: state === 'open' ? [{ item_id: 'DKT-103', id: OWN, is_lead: 1, state: 'open' }] : [],
    own: { id: OWN, item_id: 'DKT-103', state, end_reason },
    leases: [
      { part_key: 'file:a', item_id: 'DKT-103', run_id: OWN, expires_at: '2026-11-30T04:00:00Z' },
    ],
    writes: [
      { at: '2026-11-30T02:59:55Z', type: 'run.heartbeat', item_id: 'DKT-103', run_id: OWN },
    ],
  });

  it('the caller’s own run, lease and writes are excluded, and it is proved to survive', async () => {
    const { code, h } = await deploy({ census: own() }, { ownRun: OWN });
    expect(code).toBe(0);
    expect(lines(h).find((l) => l.stage === 'readback')!.data).toMatchObject({ own_run: 'open' });
    expect(
      h.calls.filter((c) => c.includes('part_leases')).every((c) => c.endsWith(` 30 ${OWN}`)),
    ).toBe(true);
  });

  it('excludes only the caller’s run: another open run still holds', async () => {
    const c = own();
    c.open.push({ item_id: 'GF-9', id: 'run_X', is_lead: 1, state: 'open' });
    const { code, h } = await deploy({ census: c }, { ownRun: OWN });
    expect(code).toBe(2);
    expect(lines(h).find((l) => l.result === 'hold')!.detail).toBe('open runs GF-9');
  });

  it('holds when the own run is not found', async () => {
    const { code, h } = await deploy({}, { ownRun: OWN });
    expect(code).toBe(2);
    expect(lines(h).find((l) => l.result === 'hold')!.detail).toContain(`own run ${OWN} not found`);
  });

  it('fails the readback when the own run did not survive', async () => {
    const { code, h } = await deploy(
      { census: own(), onSwap: () => (hostRef.h!.census = own('ended', 'service_restart')) },
      { ownRun: OWN },
    );
    expect(code).toBe(3);
    expect(lines(h).find((l) => l.result === 'fail')!.detail).toContain(
      'is ended (service_restart)',
    );
  });

  it('rule live allows open runs, leases, writes and heavy processes, but not a restart-ended run', async () => {
    const files = {
      [CONFIG]: JSON.stringify({ composeDir: COMPOSE_DIR, runsRule: 'live' }),
      [`${COMPOSE_DIR}/compose.override.yaml`]: 'x',
    };
    const busy = {
      ...own(),
      open: [{ item_id: 'GF-9', id: 'run_X', is_lead: 1, state: 'open' }],
      own: null,
      leases: [
        {
          part_key: 'file:a',
          item_id: 'GF-9',
          run_id: 'run_X',
          expires_at: '2026-11-30T04:00:00Z',
        },
      ],
      writes: [
        { at: '2026-11-30T02:59:55Z', type: 'item.updated', item_id: 'GF-9', run_id: 'run_X' },
      ],
    };
    const procs = [{ Name: 'dotnet.exe', CommandLine: 'dotnet build' }];
    expect((await deploy({ files, census: busy, procs })).code).toBe(0);
    const ended = await deploy({
      files,
      census: busy,
      onSwap: () =>
        (hostRef.h!.census = { ...busy, restarted: [{ item_id: 'GF-9', id: 'run_X' }] }),
    });
    expect(ended.code).toBe(3);
  });
});

describe('config', () => {
  it('prints each effective value with its source', () => {
    const { sys } = fakeHost({
      files: { [CONFIG]: JSON.stringify({ composeDir: 'D:/d', minFreeRamGiB: 2 }) },
    });
    const text = describeConfig(loadConfig(sys, {})).join('\n');
    expect(text).toContain(`composeDir = "D:/d"  (file ${CONFIG})`);
    expect(text).toContain(`minFreeRamGiB = 2  (file ${CONFIG})`);
    expect(text).toContain('readyTimeoutS = 90  (default)');
    expect(text).toContain('devStage = "required"  (default)');
    expect(text).toContain(
      'heavyProcesses = ["dotnet","MSBuild","VBCSCompiler","chrome-headless-shell","chrome --headless"]  (default)',
    );
  });

  it('defaults: 1.5 GiB, quiet, dev stage required; Linux has no heavy-process list', () => {
    const { sys, h } = fakeHost({ files: {} });
    h.platform = 'linux';
    const { values, errors } = loadConfig(sys, {});
    expect(errors).toEqual([]);
    expect(values).toMatchObject({
      minFreeRamGiB: 1.5,
      runsRule: 'quiet',
      devStage: 'required',
      heavyProcesses: [],
    });
  });

  it('an unknown key, a bad value or a dev copy named like production is an error, and deploy holds', async () => {
    const { sys } = fakeHost({
      files: {
        [CONFIG]: JSON.stringify({
          composeDir: 'D:/d',
          minFreeRAM: 1,
          devStage: 'maybe',
          devVolume: 'docket-data',
        }),
      },
    });
    const config = loadConfig(sys, {});
    expect(config.errors).toEqual([
      'unknown setting "minFreeRAM"',
      'setting "devStage" must be one of required, skip',
      'devVolume must differ from volume',
    ]);
    const code = await runDeploy(sys, config.values, { configErrors: config.errors });
    expect(code).toBe(2);
  });

  it('holds when composeDir is not set', async () => {
    const { code, h } = await deploy({ files: {} });
    expect(code).toBe(2);
    expect(last(h).detail).toBe('composeDir is not set');
  });

  it('an explicit --config that is missing is an error', () => {
    const { sys } = fakeHost();
    expect(loadConfig(sys, { path: 'C:/nope.json' }).errors[0]).toContain("can't be read");
  });
});

describe('reading the target commit', () => {
  it('parses the journal and the snapshot test as main has them', async () => {
    const { readFileSync } = await import('node:fs');
    const snap = readFileSync(join(ROOT, 'server/tests/contract/snapshot.test.ts'), 'utf8');
    const journal = readFileSync(join(ROOT, 'server/src/db/migrations/meta/_journal.json'), 'utf8');
    expect(toolsFrom(snap)).toBeGreaterThan(50);
    expect(migrationsFrom(journal)).toBeGreaterThan(20);
  });
});

describe('Linux host', () => {
  it('reads free RAM from /proc/meminfo and ps for processes', async () => {
    const { h, sys } = fakeHost();
    h.platform = 'linux';
    h.files['/proc/meminfo'] = 'MemTotal: 8000000 kB\nMemAvailable:    1000000 kB\n';
    const config = loadConfig(sys, {});
    const code = await runDeploy(sys, { ...config.values, heavyProcesses: ['dotnet'] }, {});
    expect(code).toBe(2);
    expect(lines(h).find((l) => l.result === 'hold')!.detail).toContain('free RAM 0.95 GiB');
    expect(h.calls.some((c) => c.startsWith('ps -eo'))).toBe(true);
  });
});

describe('watch', () => {
  it('samples health for the window and reports samples, failures, p50 and max', async () => {
    const { h, sys } = fakeHost({
      health: (n: number) => (n === 3 ? 'throw' : n === 5 ? 503 : 200),
    });
    const code = await main(['watch', '--seconds', '10'], sys);
    const report = JSON.parse(h.out.at(-1)!);
    expect(code).toBe(1);
    expect(report).toMatchObject({
      stage: 'watch',
      result: 'fail',
      health: { failures: 2, p50_ms: 4, max_ms: 4 },
    });
    expect(report.health.samples).toBeGreaterThan(10);
    expect(report.endpoints.map((e: { path: string }) => e.path)).toEqual([
      '/',
      '/api/bootstrap',
      '/api/workspaces',
    ]);
  });

  it('defaults to 3 minutes and passes when healthy', async () => {
    const { h, sys } = fakeHost();
    const code = await main(['watch'], sys);
    expect(code).toBe(0);
    const report = JSON.parse(h.out.at(-1)!);
    expect(report.health.samples).toBeGreaterThan(300);
    expect(h.clock - START).toBeGreaterThanOrEqual(180_000);
  });
});

describe('the command line', () => {
  it('parses options and refuses a malformed --own-run', () => {
    expect(parseArgs(['deploy', '--sha', 'abc', '--own-run', OWN])).toEqual({
      command: 'deploy',
      opts: { sha: 'abc', ownRun: OWN },
    });
    expect(parseArgs(['deploy', '--own-run', 'me']).error).toBe('bad --own-run');
    expect(parseArgs(['deploy', '--force']).error).toContain('--force');
    expect(parseArgs(['stage', '--sha', SHA])).toEqual({ command: 'stage', opts: { sha: SHA } });
    expect(parseArgs(['stage', '--leave-boxes'])).toEqual({
      command: 'stage',
      opts: { leaveBoxes: true },
    });
    // deploy, the owner's Update, never holds for dev's boxes: it needs no flag.
    expect(parseArgs(['deploy', '--leave-boxes']).error).toContain('--leave-boxes');
  });

  it('routes stage to the dev-copy flow and never swaps production', async () => {
    const { h, sys } = fakeHost();
    expect(await main(['stage', '--sha', SHA], sys)).toBe(0);
    expect(last(h).result).toBe('staged');
    expect(h.calls.some((c: string) => c.includes(' up -d'))).toBe(false);
    expect(h.swapped).toBe(false);
  });

  it('config exits 2 on an invalid file; deploy passes --own-run through', async () => {
    const bad = fakeHost({ files: { [CONFIG]: '{nope' } });
    expect(await main(['config'], bad.sys)).toBe(2);
    const { h, sys } = fakeHost();
    expect(await main(['check', '--own-run', OWN], sys)).toBe(2);
    expect(JSON.parse(h.out.at(-1)!).detail).toContain(`own run ${OWN} not found`);
  });
});

describe('DKT-816 exact image catalogs', () => {
  const split = '4e5c98c8c050d69129a0d529ee84eed20d64c053';
  const parent = '25c388383915799eaeb91731e37d15cf1332e7f6';
  const discard = 'record_question_relay_discard';
  // Post-split delta: the fake fetch at 4e5c98c8 predates these tools.
  // Append new tool names here to preserve that commit's exact catalog.
  const postSplitTools = new Set(['save_worker_machine', 'list_worker_machines']);
  const currentRelay: string[] = JSON.parse(
    readFileSync(join(ROOT, 'server/tests/contract/__snapshots__/tools-list.json'), 'utf8'),
  ).map((t: { name: string }) => t.name);
  const relay = currentRelay.filter((name) => !postSplitTools.has(name));
  const ordinary = relay.filter((n) => n !== discard);
  const legacy = { commit: split, migrations: 31, tools: 60 };
  const views = { ordinary_tools: ordinary, relay_tools: relay };
  const target = {
    head: split,
    imageManifest: legacy,
    catalog: relay,
    devTools: ordinary,
    afterTools: ordinary,
    relay,
    previousManifest: { ...legacy, commit: parent },
    previousTools: relay,
    previousRelay: relay,
  };
  const skip = {
    [CONFIG]: JSON.stringify({ composeDir: COMPOSE_DIR, devStage: 'skip' }),
    [`${COMPOSE_DIR}/compose.override.yaml`]: 'x',
  };
  it.each([true, false])(
    'checks merged split image in distinct sessions (stage only %s)',
    async (stageOnly) => {
      const { h, code } = await deploy(stageOnly ? target : { ...target, files: skip }, {
        stageOnly,
      });
      expect(code, JSON.stringify(last(h))).toBe(0);
      expect([...h.sessions.values()]).toEqual(
        stageOnly
          ? ['docket-deploy', 'docket-relay']
          : ['docket-deploy', 'docket-relay', 'docket-deploy', 'docket-relay'],
      );
      expect(h.calls.some((c) => c.includes('tools-list.json?ref=' + split))).toBe(true);
    },
  );
  it('distinguishes the equal-view parent with the same snapshot', async () => {
    const equal = { ...target, head: parent, imageManifest: { ...legacy, commit: parent } };
    expect((await deploy({ ...equal, devTools: relay }, { stageOnly: true })).code).toBe(0);
    expect((await deploy(equal, { stageOnly: true })).code).not.toBe(0);
    expect((await deploy({ ...target, devTools: relay }, { stageOnly: true })).code).not.toBe(0);
  });
  it('uses new image names without a source lookup', async () => {
    const { code, h } = await deploy(
      { ...target, head: SHA, imageManifest: { ...legacy, ...views, commit: SHA } },
      { stageOnly: true },
    );
    expect(code).toBe(0);
    expect(h.calls.some((c) => c.includes('tools-list.json'))).toBe(false);
  });
  it.each([
    { ordinary_tools: null },
    { relay_tools: undefined },
    { ordinary_tools: relay },
    { tools: 59 },
    { relay_tools: [...ordinary, ordinary[0]] },
  ])('holds malformed image views %j', async (bad) => {
    const { h, code } = await deploy(
      { ...target, imageManifest: { ...legacy, ...views, ...bad } },
      { stageOnly: true },
    );
    expect(code).not.toBe(0);
    if ('tools' in bad) {
      expect(lines(h).find((line) => line.stage === 'result')?.detail).toBe(
        'catalog disagrees with tool count',
      );
    }
    expect(h.sessions.size).toBe(0);
  });
  it.each(
    [
      [...TOOLS.slice(0, -1), 'wrong'],
      TOOLS.slice(1),
      [...TOOLS, 'extra'],
      [TOOLS[0], ...TOOLS.slice(0, -1)],
    ].map((names) => ({ names })),
  )('rejects altered names during smoke and readback', async ({ names }) => {
    expect((await deploy({ devTools: names }, { stageOnly: true })).code).not.toBe(0);
    expect((await deploy({ afterTools: names })).code).not.toBe(0);
    expect((await deploy({ relay: names }, { stageOnly: true })).code).not.toBe(0);
  });
  it.each([{ sameSession: true }, { failRelay: true }])(
    'rejects unavailable separate listing %j',
    async (bad) => {
      expect((await deploy(bad, { stageOnly: true })).code).not.toBe(0);
    },
  );
  it.each([false, true])(
    'captures both split predecessor views and verifies forced rollback (corrupt %s)',
    async (corrupt) => {
      const { h } = await deploy(
        {
          ...target,
          previousManifest: legacy,
          previousTools: ordinary,
          afterTools: [],
          restoredRelay: corrupt ? ['wrong', ...relay.slice(1)] : relay,
        },
        { reportStages: true },
      );
      expect(lines(h).find((l) => l.stage === 'recovery')?.data).toMatchObject({
        previous_tools: 60,
        previous_ordinary_tools: ordinary,
        previous_relay_tools: relay,
      });
      expect(last(h).result === 'rolled_back').toBe(!corrupt);
    },
  );
  it('holds when the previous image lacks commit evidence', async () => {
    const { h, code } = await deploy({ previousManifest: { tools: 58, migrations: 31 } });
    expect(code).not.toBe(0);
    expect(swapped(h)).toBe(false);
  });
  it('holds before swap on an unexpected previous view', async () => {
    const { h } = await deploy({ previousRelay: ['wrong', ...TOOLS.slice(1)] });
    expect(swapped(h)).toBe(false);
  });
  it('keeps the deploy title and full snapshot count in agreement', () => {
    expect(
      toolsFrom(readFileSync(join(ROOT, 'server/tests/contract/snapshot.test.ts'), 'utf8')),
    ).toBe(currentRelay.length);
  });
});
