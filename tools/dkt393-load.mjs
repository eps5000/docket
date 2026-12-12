#!/usr/bin/env node
/** Repeatable DKT-393 burst on an isolated native Docker volume copied from a backup.
 * Optional --work-path and --roadmap-path sample those reads once per second;
 * omitting either keeps the original burst and output unchanged.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const args = Object.fromEntries(
  process.argv.slice(2).map((arg) => {
    const match = /^--([^=]+)=(.*)$/.exec(arg);
    if (!match) throw new Error(`Expected --key=value: ${arg}`);
    return [match[1], match[2]];
  }),
);
const image = args.image ?? 'dkt393-baseline';
const archive = resolve(args.archive ?? join(tmpdir(), 'dkt393-backup.tar.gz'));
const seconds = Number(args.seconds ?? 300);
const port = Number(args.port ?? 17493);
const label = args.label ?? 'baseline';
const workPath = args['work-path'] ?? '/api/work?scope=GF&layout=board';
const sampleWork = args['work-path'] !== undefined;
const roadmapPath = args['roadmap-path'] ?? '/api/roadmap?project=GF';
const sampleRoadmap = args['roadmap-path'] !== undefined;
if (!/^[a-z0-9-]+$/.test(label) || !Number.isInteger(seconds) || seconds < 60 || seconds > 600)
  throw new Error('Use a simple label and 60-600 seconds');
if ((workPath !== '/api/work' && !workPath.startsWith('/api/work?')) || workPath.includes('#'))
  throw new Error('work-path must be an /api/work query');
if (
  (roadmapPath !== '/api/roadmap' && !roadmapPath.startsWith('/api/roadmap?')) ||
  roadmapPath.includes('#')
)
  throw new Error('roadmap-path must be an /api/roadmap query');
if (!existsSync(archive)) throw new Error(`Backup archive is missing: ${archive}`);
const volume = `dkt393-${label}`;
const seed = `dkt393-seed-${label}`;
const server = `dkt393-server-${label}`;
const extract = `dkt393-extract-${label}`;
const temp = mkdtempSync(join(tmpdir(), `dkt393-${label}-`));
const docker = (...argv) =>
  execFileSync('docker', argv, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const percentile = (numbers, p) => {
  if (!numbers.length) return null;
  const sorted = [...numbers].sort((a, b) => a - b);
  return sorted[Math.ceil((sorted.length - 1) * p)];
};
const timedFetch = async (path, options = {}, timeout = 20000) => {
  const start = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      ...options,
      signal: controller.signal,
    });
    await response.arrayBuffer();
    return { ok: response.ok, ms: performance.now() - start, status: response.status };
  } catch {
    return { ok: false, ms: performance.now() - start, status: 0 };
  } finally {
    clearTimeout(timer);
  }
};
let session = null;
let rpcId = 0;
async function getContext(id) {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  };
  if (session) headers['mcp-session-id'] = session;
  const method = session ? 'tools/call' : 'initialize';
  const params = session
    ? { name: 'get_context', arguments: { id, budget: 'small' } }
    : {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'dkt393-load', version: '1' },
      };
  const begin = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
      signal: controller.signal,
    });
    session = response.headers.get('mcp-session-id') ?? session;
    const body = await response.text();
    if (!session || !response.ok || body.includes('"error"'))
      return { ok: false, ms: performance.now() - begin };
    if (method === 'initialize') return getContext(id);
    return { ok: true, ms: performance.now() - begin };
  } catch {
    return { ok: false, ms: performance.now() - begin };
  } finally {
    clearTimeout(timer);
  }
}
const syncRecords = Array.from({ length: 151 }, (_, n) => ({
  key: `eps5000/docket#${90000 + n}`,
  kind: 'pr',
  repo: 'eps5000/docket',
  number: 90000 + n,
  title: `DKT-393 load record ${n}`,
  head_branch: `perf/dkt-393-${n}`,
  state: 'open',
  draft: false,
  head_sha: 'a'.repeat(40),
  merged_at: null,
  ci: 'passed',
  opened_at: '2026-12-01T00:00:00.000Z',
  remote_updated_at: '2026-12-01T00:00:00.000Z',
  related_keys: [],
}));
async function burst() {
  const start = performance.now();
  const requests = [
    ...Array.from({ length: 8 }, () => timedFetch(workPath)),
    timedFetch('/api/overview?scope=GF'),
    timedFetch('/api/overview?scope=GF'),
    timedFetch('/api/needs-you?scope=GF'),
    timedFetch('/api/needs-you?scope=GF'),
    timedFetch('/api/bootstrap'),
    getContext('GF-1'),
    getContext('DKT-60'),
    getContext('GF-1'),
    timedFetch('/api/sync/github', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ records: syncRecords, run: { ok: true, interval_ms: 90000 } }),
    }),
  ];
  const results = await Promise.all(requests);
  const paths = [
    ...Array(8).fill('work'),
    'overview',
    'overview',
    'needs-you',
    'needs-you',
    'bootstrap',
    'get_context',
    'get_context',
    'get_context',
    'sync',
  ];
  const path_max_ms = Object.fromEntries(
    [...new Set(paths)].map((path) => [
      path,
      Math.max(...results.filter((_, n) => paths[n] === path).map((r) => r.ms)),
    ]),
  );
  const needs_you_requests = results.filter((_, n) => paths[n] === 'needs-you');
  return {
    ms: performance.now() - start,
    failures: results.filter((r) => !r.ok).length,
    slowest_ms: Math.max(...results.map((r) => r.ms)),
    sync_status: results.at(-1).status,
    path_max_ms,
    needs_you_requests,
  };
}
let madeVolume = false;
let startedServer = false;
try {
  if (docker('volume', 'ls', '--format', '{{.Name}}').split('\n').includes(volume))
    throw new Error(`Refusing existing volume ${volume}`);
  docker('volume', 'create', volume);
  madeVolume = true;
  docker(
    'run',
    '-d',
    '--name',
    seed,
    '--user',
    '0',
    '-v',
    `${volume}:/data`,
    '--entrypoint',
    'sleep',
    image,
    'infinity',
  );
  docker('cp', archive, `${seed}:/data/backup.tar.gz`);
  docker(
    'exec',
    seed,
    'sh',
    '-c',
    'tar -xzf /data/backup.tar.gz -C /data && rm /data/backup.tar.gz && chown -R 10001:10001 /data',
  );
  docker('cp', resolve('tools/dkt393-event-loop-lag.cjs'), `${seed}:/data/dkt393-lag.cjs`);
  docker('exec', seed, 'chown', '10001:10001', '/data/dkt393-lag.cjs');
  docker('rm', '-f', seed);
  const startedAt = performance.now();
  docker(
    'run',
    '-d',
    '--name',
    server,
    '-p',
    `127.0.0.1:${port}:7420`,
    '-v',
    `${volume}:/data`,
    '-e',
    'DOCKET_ALLOWED_HOSTS=127.0.0.1:7420,127.0.0.1:' + port,
    '-e',
    'DOCKET_DRIFT_CHECK_INTERVAL=off',
    '-e',
    'NODE_OPTIONS=--require=/data/dkt393-lag.cjs',
    image,
  );
  startedServer = true;
  const startup = [];
  while (performance.now() - startedAt < 120000) {
    const probe = await timedFetch('/healthz', {}, 1000);
    startup.push(probe);
    if (probe.ok) break;
    await pause(200);
  }
  if (!startup.at(-1)?.ok) throw new Error('Server did not become healthy in 120 seconds');
  const startupMs = performance.now() - startedAt;
  const health = [];
  let probing = true;
  const probeStarted = performance.now();
  const probeLoop = (async () => {
    while (probing) {
      const at = performance.now();
      health.push({
        ...(await timedFetch('/healthz', {}, 1000)),
        at_s: (at - probeStarted) / 1000,
      });
      await pause(200);
    }
  })();
  const bursts = [];
  const needsYouRequests = [];
  const workRequests = [];
  const roadmapRequests = [];
  const loadStart = performance.now();
  let samplingNeedsYou = true;
  let samplingWork = sampleWork;
  let samplingRoadmap = sampleRoadmap;
  const workLoop = (async () => {
    while (samplingWork) {
      const at = performance.now();
      workRequests.push(await timedFetch(workPath));
      await pause(Math.max(0, 1000 - (performance.now() - at)));
    }
  })();
  const roadmapLoop = (async () => {
    while (samplingRoadmap) {
      const at = performance.now();
      roadmapRequests.push(await timedFetch(roadmapPath));
      await pause(Math.max(0, 1000 - (performance.now() - at)));
    }
  })();
  const needsYouLoop = (async () => {
    while (samplingNeedsYou) {
      const at = performance.now();
      needsYouRequests.push(await timedFetch('/api/needs-you?scope=GF'));
      await pause(Math.max(0, 2000 - (performance.now() - at)));
    }
  })();
  for (let scheduled = 0; scheduled < seconds * 1000; scheduled += 90_000) {
    await pause(Math.max(0, scheduled - (performance.now() - loadStart)));
    const result = await burst();
    needsYouRequests.push(...result.needs_you_requests);
    delete result.needs_you_requests;
    bursts.push(result);
  }
  await pause(Math.max(0, seconds * 1000 - (performance.now() - loadStart)));
  samplingNeedsYou = false;
  await needsYouLoop;
  samplingWork = false;
  await workLoop;
  samplingRoadmap = false;
  await roadmapLoop;
  probing = false;
  await probeLoop;
  docker('stop', '-t', '10', server);
  docker('rm', server);
  startedServer = false;
  const lagPath = join(temp, 'lag.jsonl');
  docker(
    'run',
    '-d',
    '--name',
    extract,
    '--user',
    '0',
    '-v',
    `${volume}:/data`,
    '--entrypoint',
    'sleep',
    image,
    'infinity',
  );
  docker('cp', `${extract}:/data/dkt393-lag.jsonl`, lagPath);
  docker('rm', '-f', extract);
  const samples = readFileSync(lagPath, 'utf8')
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s));
  console.log(
    JSON.stringify(
      {
        label,
        image,
        archive: archive.split(/[\\/]/).at(-1),
        duration_s: seconds,
        startup_ms: startupMs,
        startup_probe_failures: startup.filter((p) => !p.ok).length,
        bursts,
        ...(sampleWork
          ? {
              work_path: workPath,
              work_requests: {
                count: workRequests.length,
                failures: workRequests.filter((r) => !r.ok).length,
                median_ms: percentile(
                  workRequests.map((r) => r.ms),
                  0.5,
                ),
                p95_ms: percentile(
                  workRequests.map((r) => r.ms),
                  0.95,
                ),
                samples_ms: workRequests.map((r) => Math.round(r.ms * 10) / 10),
              },
            }
          : {}),
        ...(sampleRoadmap
          ? {
              roadmap_path: roadmapPath,
              roadmap_requests: {
                count: roadmapRequests.length,
                failures: roadmapRequests.filter((r) => !r.ok).length,
                median_ms: percentile(
                  roadmapRequests.map((r) => r.ms),
                  0.5,
                ),
                p95_ms: percentile(
                  roadmapRequests.map((r) => r.ms),
                  0.95,
                ),
                samples_ms: roadmapRequests.map((r) => Math.round(r.ms * 10) / 10),
              },
            }
          : {}),
        needs_you_requests: {
          count: needsYouRequests.length,
          failures: needsYouRequests.filter((r) => !r.ok).length,
          median_ms: percentile(
            needsYouRequests.map((r) => r.ms),
            0.5,
          ),
          p95_ms: percentile(
            needsYouRequests.map((r) => r.ms),
            0.95,
          ),
          max_ms: Math.max(...needsYouRequests.map((r) => r.ms)),
          samples_ms: needsYouRequests.map((r) => Math.round(r.ms * 10) / 10),
        },
        health_probes: health.length,
        health_failures: health.filter((p) => !p.ok).length,
        health_failures_at_s: health.filter((p) => !p.ok).map((p) => Math.round(p.at_s)),
        health_max_ms: Math.max(...health.map((p) => p.ms)),
        lag_max_ms: Math.max(...samples.map((s) => s.max_ms)),
        lag_p95_ms:
          samples.at(-1).full_p95_ms ??
          percentile(
            samples.map((s) => s.p95_ms),
            0.95,
          ),
        lag_interval_p95_ms: percentile(
          samples.map((s) => s.p95_ms),
          0.95,
        ),
        cpu_avg_pct: samples.reduce((n, s) => n + s.cpu_pct, 0) / samples.length,
        cpu_max_pct: Math.max(...samples.map((s) => s.cpu_pct)),
        samples: samples.length,
      },
      null,
      2,
    ),
  );
} finally {
  if (startedServer) {
    try {
      docker('rm', '-f', server);
    } catch {}
  }
  try {
    docker('rm', '-f', seed);
  } catch {}
  try {
    docker('rm', '-f', extract);
  } catch {}
  if (madeVolume) {
    try {
      docker('volume', 'rm', volume);
    } catch {}
  }
  rmSync(temp, { recursive: true, force: true });
}
