#!/usr/bin/env node
/** DKT-461: tools/dkt393-load.mjs's replay without Docker, so many builds can share one box.
 * Same burst, probe loops, schedule and sampler. Lag samples are split into boot and load.
 * Usage: node replay.mjs --build=<built-checkout> --data=<seed-dir> --label=x [--seconds=300] [--port=17493] [--cpu=2,3] [--prof=<dir>]
 */
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const args = Object.fromEntries(
  process.argv.slice(2).map((arg) => {
    const m = /^--([^=]+)=(.*)$/.exec(arg);
    if (!m) throw new Error(`Expected --key=value: ${arg}`);
    return [m[1], m[2]];
  }),
);
const build = resolve(args.build);
const seconds = Number(args.seconds ?? 300);
const port = Number(args.port ?? 17493);
const work = mkdtempSync(join(args.tmp ?? tmpdir(), `dkt461-${args.label}-`));
const data = join(work, 'data');
cpSync(resolve(args.data), data, { recursive: true });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (list, p) => {
  if (!list.length) return null;
  const s = [...list].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)];
};

// The server's data directory is fixed at /data; the bench build reads it from the environment.
const entry = join(build, 'server/dist/index.js');
const original = readFileSync(entry, 'utf8');
const patched = original.replace("dataDir: '/data'", 'dataDir: process.env.DKT461_DATA');
if (patched === original) throw new Error('dataDir not found in index.js');
const benchEntry = join(build, 'server/dist/index.dkt461.js');
writeFileSync(benchEntry, patched);
const lagFile = join(work, 'lag.jsonl');
const preload = join(work, 'lag.cjs');
writeFileSync(
  preload,
  `const { appendFileSync } = require('node:fs');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const net = require('node:net'); const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (...a) { this.once('listening', () => appendFileSync(${JSON.stringify(lagFile + '.listen')}, String(Date.now()))); return listen.apply(this, a); };
const w = monitorEventLoopDelay({ resolution: 10 }); w.enable();
const l = monitorEventLoopDelay({ resolution: 10 }); l.enable();
process.on('SIGUSR2', () => l.reset());
let prior = process.cpuUsage(), at = process.hrtime.bigint();
setInterval(() => {
  const now = process.hrtime.bigint(), cpu = process.cpuUsage(prior);
  appendFileSync(${JSON.stringify(lagFile)}, JSON.stringify({ at: Date.now(), max_ms: w.max / 1e6,
    load_p99_ms: l.percentile(99) / 1e6, load_p999_ms: l.percentile(99.9) / 1e6, load_p95_ms: l.percentile(95) / 1e6,
    cpu_pct: (cpu.user + cpu.system) / (Number(now - at) / 1000) * 100 }) + '\\n');
  w.reset(); prior = process.cpuUsage(); at = now;
}, ${args.boot || args.overlap ? 100 : 1000}).unref();
`,
);
async function timed(path, options = {}, timeout = 20000) {
  const t0 = performance.now();
  try {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, {
      ...options,
      signal: AbortSignal.timeout(timeout),
    });
    await r.arrayBuffer();
    return { ok: r.ok, ms: performance.now() - t0, status: r.status };
  } catch {
    return { ok: false, ms: performance.now() - t0, status: 0 };
  }
}
let session = null;
let rpcId = 0;
const token = () => readFileSync(join(data, 'secrets/agent-token'), 'utf8').trim();
async function getContext(id) {
  return callTool('get_context', { id, budget: 'small' });
}
async function callTool(name, toolArgs) {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    authorization: `Bearer ${token()}`,
  };
  if (session) headers['mcp-session-id'] = session;
  const method = session ? 'tools/call' : 'initialize';
  const params = session
    ? { name, arguments: toolArgs }
    : {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'dkt461-load', version: '1' },
      };
  const t0 = performance.now();
  try {
    const r = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
      signal: AbortSignal.timeout(20000),
    });
    session = r.headers.get('mcp-session-id') ?? session;
    const body = await r.text();
    if (!session || !r.ok || /"error"|"isError":true/.test(body))
      return { ok: false, ms: performance.now() - t0 };
    if (method === 'initialize') return callTool(name, toolArgs);
    return { ok: true, ms: performance.now() - t0 };
  } catch {
    return { ok: false, ms: performance.now() - t0 };
  }
}
const records = Array.from({ length: 151 }, (_, n) => ({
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
  const names = [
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
  const t0 = performance.now();
  const at = Date.now();
  const results = await Promise.all([
    ...Array.from({ length: 8 }, () => timed('/api/work?scope=GF&layout=board')),
    timed('/api/overview?scope=GF'),
    timed('/api/overview?scope=GF'),
    timed('/api/needs-you?scope=GF'),
    timed('/api/needs-you?scope=GF'),
    timed('/api/bootstrap'),
    getContext('GF-1'),
    getContext('DKT-60'),
    getContext('GF-1'),
    timed('/api/sync/github', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ records, run: { ok: true, interval_ms: 90000 } }),
    }),
  ]);
  const path = {};
  results.forEach((r, i) => (path[names[i]] = Math.max(path[names[i]] ?? 0, Math.round(r.ms))));
  return {
    at,
    ms: Math.round(performance.now() - t0),
    path,
    failed: results.flatMap((r, i) => (r.ok ? [] : [`${names[i]}:${r.status ?? ''}`])),
  };
}

/** Sequential timings of each call in the burst, plus a write, so one endpoint's cost shows without queueing. */
async function micro(reps) {
  const sync = () =>
    timed('/api/sync/github', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ records, run: { ok: true, interval_ms: 90000 } }),
    });
  let k = 0;
  const calls = {
    needs: () => timed('/api/needs-you?scope=GF'),
    needs_all: () => timed('/api/needs-you?scope=all'),
    work: () => timed('/api/work?scope=GF&layout=board'),
    overview: () => timed('/api/overview?scope=GF'),
    bootstrap: () => timed('/api/bootstrap'),
    context: () => getContext('GF-1'),
    sync,
    note: () => callTool('add_note', { id: 'DKT-60', text: `Synthetic note ${++k}` }),
  };
  const out = {};
  for (let r = -3; r < reps; r++)
    for (const [name, call] of Object.entries(calls)) {
      const res = await call();
      if (!res.ok) (out[`${name}_fail`] ??= []).push(1);
      if (r >= 0) (out[name] ??= []).push(res.ms);
      await pause(5);
    }
  const r1 = (v) => Math.round(v * 10) / 10;
  return Object.fromEntries(
    Object.entries(out).map(([n, v]) => [
      n,
      n.endsWith('_fail') ? v.length : [r1(pct(v, 0.5)), r1(pct(v, 0.95))],
    ]),
  );
}

const nodeArgs = [`--require=${preload}`];
if (args.prof) {
  mkdirSync(args.prof, { recursive: true });
  nodeArgs.push('--cpu-prof', `--cpu-prof-dir=${resolve(args.prof)}`, '--cpu-prof-interval=500');
}
const command = args.cpu ? ['taskset', '-c', args.cpu, process.execPath] : [process.execPath];
const startedAt = Date.now();
const server = spawn(command[0], [...command.slice(1), ...nodeArgs, benchEntry], {
  cwd: build,
  env: {
    ...process.env,
    NODE_ENV: 'production',
    DKT461_DATA: data,
    DOCKET_PORT: String(port),
    DOCKET_ALLOWED_HOSTS: `127.0.0.1:7420,127.0.0.1:${port}`,
    DOCKET_DRIFT_CHECK_INTERVAL: 'off',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
server.stdout.on('data', (d) => (log += d));
server.stderr.on('data', (d) => (log += d));
try {
  while (!(await timed('/healthz', {}, 1000)).ok) {
    if (Date.now() - startedAt > 120000 || server.exitCode !== null)
      throw new Error(`not healthy\n${log.slice(-3000)}`);
    await pause(200);
  }
  const healthyAt = Date.now();
  if (args.boot) {
    // Boot only: the longest block before the server listens (nobody is waiting) and in the 3 s after.
    await pause(3000);
    const listened = Number(readFileSync(`${lagFile}.listen`, 'utf8'));
    const ticks = readFileSync(lagFile, 'utf8')
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s));
    const top = (list) => Math.round(Math.max(0, ...list.map((s) => s.max_ms)) * 10) / 10;
    console.log(
      JSON.stringify({
        label: args.label,
        boot: true,
        listen_ms: listened - startedAt,
        pre: top(ticks.filter((s) => s.at <= listened + 100)),
        post: top(ticks.filter((s) => s.at > listened + 100)),
      }),
    );
  } else if (args.overlap) {
    // Does a read already in progress when the burst arrives turn it into one event-loop turn?
    await pause(3000);
    await burst();
    const lag = { alone: [], overlapped: [] };
    for (let k = 0; k < Number(args.overlap) * 2; k++) {
      await pause(2500);
      const mode = k % 2 ? 'overlapped' : 'alone';
      const from = Date.now();
      const poll = mode === 'overlapped' ? timed('/api/needs-you?scope=all') : null;
      if (poll) await pause(10);
      await burst();
      await poll;
      await pause(300);
      const ticks = readFileSync(lagFile, 'utf8')
        .trim()
        .split('\n')
        .map((s) => JSON.parse(s))
        .filter((s) => s.at >= from);
      lag[mode].push(Math.round(Math.max(...ticks.map((s) => s.max_ms))));
    }
    console.log(JSON.stringify({ label: args.label, ...lag }));
  } else if (args.micro) {
    await pause(3000);
    console.log(JSON.stringify({ label: args.label, ...(await micro(Number(args.micro))) }));
    if (args.eventtail) {
      const require = createRequire(join(build, 'server/package.json'));
      const Database = require('better-sqlite3');
      const sqlite = new Database(join(data, 'docket.db'), { readonly: true, fileMustExist: true });
      console.log(
        JSON.stringify({
          label: args.label,
          event_tail: sqlite
            .prepare('SELECT seq, type, project_key FROM events ORDER BY seq DESC LIMIT 24')
            .all(),
        }),
      );
      sqlite.close();
    }
  } else {
    if (process.platform !== 'win32') server.kill('SIGUSR2');
    let on = true;
    const health = [];
    const needs = [];
    const loops = [
      (async () => {
        while (on) {
          health.push(await timed('/healthz', {}, 1000));
          await pause(200);
        }
      })(),
      (async () => {
        while (on) {
          const t = performance.now();
          needs.push(await timed('/api/needs-you?scope=GF'));
          await pause(Math.max(0, 2000 - (performance.now() - t)));
        }
      })(),
    ];
    const t0 = performance.now();
    const bursts = [];
    for (let s = 0; s < seconds * 1000; s += Number(args.every ?? 90) * 1000) {
      await pause(Math.max(0, s - (performance.now() - t0)));
      bursts.push(await burst());
    }
    await pause(Math.max(0, seconds * 1000 - (performance.now() - t0)));
    on = false;
    await Promise.all(loops);
    const samples = readFileSync(lagFile, 'utf8')
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s));
    const boot = samples.filter((s) => s.at <= healthyAt + 1000);
    const load = samples.filter((s) => s.at > healthyAt + 1000);
    const r1 = (v) => (v === null || v === undefined ? null : Math.round(v * 10) / 10);
    console.log(
      JSON.stringify({
        label: args.label,
        seconds,
        boot_ms: healthyAt - startedAt,
        max_all: r1(Math.max(...samples.map((s) => s.max_ms))),
        max_boot: boot.length ? r1(Math.max(...boot.map((s) => s.max_ms))) : null,
        max_load: r1(Math.max(...load.map((s) => s.max_ms))),
        p99_load: r1(samples.at(-1).load_p99_ms),
        p999_load: r1(samples.at(-1).load_p999_ms),
        p95_load: r1(samples.at(-1).load_p95_ms),
        interval_p99: r1(
          pct(
            load.map((s) => s.max_ms),
            0.99,
          ),
        ),
        interval_p50: r1(
          pct(
            load.map((s) => s.max_ms),
            0.5,
          ),
        ),
        top: load
          .map((s) => [Math.round((s.at - healthyAt) / 1000), Math.round(s.max_ms)])
          .sort((x, y) => y[1] - x[1])
          .slice(0, 8),
        cpu_avg: r1(load.reduce((x, s) => x + s.cpu_pct, 0) / load.length),
        needs_p50: r1(
          pct(
            needs.map((n) => n.ms),
            0.5,
          ),
        ),
        needs_p95: r1(
          pct(
            needs.map((n) => n.ms),
            0.95,
          ),
        ),
        needs_fail: needs.filter((n) => !n.ok).length,
        health_max: r1(Math.max(...health.map((h) => h.ms))),
        health_fail: health.filter((h) => !h.ok).length,
        ...(args.every
          ? {
              burst_max: bursts.map((b) =>
                Math.round(
                  Math.max(
                    ...load
                      .filter((s) => s.at >= b.at && s.at <= b.at + b.ms + 1000)
                      .map((s) => s.max_ms),
                    0,
                  ),
                ),
              ),
            }
          : {}),
        bursts: args.every
          ? undefined
          : bursts.map((b) => ({
              s: Math.round((b.at - healthyAt) / 1000),
              ms: b.ms,
              path: b.path,
              failed: b.failed,
            })),
      }),
    );
  }
} finally {
  server.kill('SIGTERM');
  await Promise.race([new Promise((r) => server.once('exit', r)), pause(15000)]);
  if (args.keepdata) cpSync(data, resolve(args.keepdata), { recursive: true });
  if (args.keeplog) writeFileSync(args.keeplog, log);
  rmSync(work, { recursive: true, force: true });
  void execFileSync;
}
